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
$record = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json -AsHashtable
if ($record.schema -cne 'FormulaWeave/verified/1' -or $record.revision -ne $ExpectedRevision -or
    $record.version -cne $package.version) { throw 'Не совпали версия или ревизия кандидата.' }
Assert-CandidateTools $record.tools $package
$required = 'setupVerify', 'archives', 'wordExchange', 'webFiles'
if ($record.checks.Count -ne $required.Count) { throw 'Неполный список проверок.' }
foreach ($name in $required) {
    if ($record.checks[$name] -cne 'passed') { throw "Нет успешной проверки $name." }
}

$files = Get-CandidateInventory $Folder $package.version -WithReceipt
Assert-CandidateInventory $record.files $files
$manifest = Get-Content -LiteralPath (Join-Path $Folder 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable
if ($manifest.version -cne $package.version -or $manifest.signed -isnot [bool] -or $manifest.signed -or
    $manifest.components['Microsoft.Web.WebView2'] -cne $record.tools.webview2) { throw 'Проверьте версию и компоненты манифеста.' }
foreach ($item in $package.dependencies.GetEnumerator()) {
    if ($manifest.components[$item.Key] -cne $item.Value) { throw "Проверьте версию $($item.Key)." }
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
