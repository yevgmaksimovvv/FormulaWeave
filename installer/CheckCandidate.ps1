#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Folder,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-f]{40}\z')] [string] $ExpectedRevision,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-f]{64}\z')] [string] $ReceiptSha256
)

# Use a trusted copy of this script and package.json from the accepted commit.
# No Git, Node, compiler or execution of the supplied binaries is required.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Packaging.ps1')
. (Join-Path $PSScriptRoot 'Candidate.ps1')
$package = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\package.json') -Raw | ConvertFrom-Json -AsHashtable
$Folder = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Folder)
$file = Join-Path $Folder 'verified.json'
Assert-PlainPath $file
$bytes = [IO.File]::ReadAllBytes($file)
if ((Get-BytesHash $bytes) -ne $ReceiptSha256) { throw 'Не совпал доверенный SHA-256 описи verified.json.' }
$record = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json -AsHashtable -NoEnumerate
if ($record -isnot [Collections.IDictionary] -or $record.psbase.Count -ne 9 -or
    $record['schema'] -isnot [string] -or !$record.schema.Equals('FormulaWeave/verified/1') -or
    $record['revision'] -isnot [string] -or !$record.revision.Equals($ExpectedRevision, [StringComparison]::OrdinalIgnoreCase) -or
    $record['version'] -isnot [string] -or !$record.version.Equals($package.version)) {
    throw 'Не совпали версия или ревизия кандидата.'
}
foreach ($key in 'wordSha256', 'editorSha256', 'exchangeSha256') {
    if ($record[$key] -isnot [string] -or $record[$key] -cnotmatch '\A[0-9a-fA-F]{64}\z') {
        throw "Неверный SHA-256 в описи ($key)."
    }
}
Assert-CandidateTools $record['tools'] $package
$required = 'setupVerify', 'archives', 'wordExchange', 'webFiles'
if ($record['checks'] -isnot [Collections.IDictionary] -or $record.checks.psbase.Count -ne $required.Count) {
    throw 'Неполный список проверок.'
}
foreach ($name in $required) {
    if ($record.checks[$name] -isnot [string] -or !$record.checks[$name].Equals('passed')) {
        throw "Нет успешной проверки $name."
    }
}

$files = Get-CandidateInventory $Folder $package.version -WithReceipt
Assert-CandidateInventory $record['files'] $files
$manifest = Read-BundleManifest $Folder
if (!$manifest.version.Equals($package.version) -or $manifest.signed -or
    $manifest.components.psbase.Count -ne ($package.dependencies.Count + 2) -or
    !$record.tools.webview2.Equals($manifest.components['Microsoft.Web.WebView2'])) { throw 'Проверьте версию и компоненты манифеста.' }
foreach ($item in $package.dependencies.GetEnumerator()) {
    if (!$item.Value.Equals($manifest.components[$item.Key])) { throw "Проверьте версию $($item.Key)." }
}
$check = @{
    Folder = $Folder
    Revision = $ExpectedRevision
    WordSha256 = $record.wordSha256
    EditorSha256 = $record.editorSha256
    ExchangeSha256 = $record.exchangeSha256
    RequireNet48 = $true
}
& (Join-Path $PSScriptRoot '..\tests\installer\CheckBundle.ps1') @check
Assert-CandidateInventory $files (Get-CandidateInventory $Folder $package.version -WithReceipt)
if ((Get-FileHash -LiteralPath $file).Hash -ne $ReceiptSha256) { throw 'Опись изменилась во время проверки.' }
Write-Host "Комплект совпадает с проверенным. FormulaWeave $($package.version) · $ExpectedRevision · $ReceiptSha256"
