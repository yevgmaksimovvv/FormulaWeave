#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Source,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-f]{40}\z')] [string] $Revision
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$reader = Join-Path $PSScriptRoot '..\..\installer\CheckCandidate.ps1'
$folder = Join-Path $PSScriptRoot ('.local\handoff-' + [Guid]::NewGuid().ToString('N'))
$sourceReceipt = Join-Path $Source 'verified.json'
$receipt = Join-Path $folder 'verified.json'
$original = (Get-FileHash -LiteralPath $sourceReceipt).Hash
Copy-Item -LiteralPath $Source -Destination $folder -Recurse
$options = @{ Folder = $folder; ExpectedRevision = $Revision; ReceiptSha256 = $original }
& $reader @options

function Assert-HandoffRefused([string] $Reason) {
    try { & $reader @options }
    catch {
        if (!$_.Exception.Message.Contains($Reason)) { throw }
        return
    }
    throw "Candidate unexpectedly accepted. Expected $Reason."
}

function Test-RecordChange([scriptblock] $Change, [string] $Reason) {
    $record = Get-Content -LiteralPath $sourceReceipt -Raw | ConvertFrom-Json -AsHashtable
    . $Change
    [IO.File]::WriteAllText($receipt, (ConvertTo-Json -InputObject $record -Depth 6))
    # Even a record with its own matching checksum must meet the verification rules.
    $options.ReceiptSha256 = (Get-FileHash -LiteralPath $receipt).Hash
    Assert-HandoffRefused $Reason
    $options.ReceiptSha256 = $original
    [IO.File]::Copy($sourceReceipt, $receipt, $true)
}

$options.ExpectedRevision = '0' * 40
Assert-HandoffRefused 'ревизия'
$options.ExpectedRevision = $Revision
$options.ReceiptSha256 = '0' * 64
Assert-HandoffRefused 'доверенный SHA-256'
$options.ReceiptSha256 = $original
Test-RecordChange { $record = @($record) } 'версия'
Test-RecordChange { $record.schema = $true } 'версия'
Test-RecordChange { $record.revision = @() } 'ревизия'
Test-RecordChange { $record.version = '999.0.0' } 'версия'
Test-RecordChange { $record.version = @($record.version) } 'версия'
Test-RecordChange { $record.tools = @($record.tools) } 'версии инструментов'
Test-RecordChange { $record.tools.node = @() } 'версии инструментов'
Test-RecordChange { $record.tools.msbuild = @($record.tools.msbuild) } 'версии инструментов'
Test-RecordChange { $record.tools.webview2 = $true } 'версии инструментов'
Test-RecordChange { $record.tools.node = '0.0.0' } 'версии инструментов'
Test-RecordChange { $record.tools.msbuild = '0.0.0.0' } 'версии инструментов'
Test-RecordChange { $record.checks = @($record.checks) } 'список проверок'
Test-RecordChange { $record.checks.archives = 'failed' } 'проверки archives'
Test-RecordChange { $record.checks.archives = @($false) } 'проверки archives'
Test-RecordChange { $record.checks.archives = @() } 'проверки archives'
Test-RecordChange { $record.checks.archives = $true } 'проверки archives'
Test-RecordChange { $record.checks.archives = @('passed') } 'проверки archives'
Test-RecordChange { $record.files = @($record.files) } 'состав комплекта'
Test-RecordChange { $record.files['manifest.json'] = $true } 'не совпал файл manifest.json'
Test-RecordChange { $record.wordSha256 = @($record.wordSha256) } 'SHA-256 в описи'
Test-RecordChange { $record.exchangeSha256 = $true } 'SHA-256 в описи'
Test-RecordChange { $record.checks.Remove('setupVerify') } 'список проверок'
Test-RecordChange { $record.exchangeSha256 = '0' * 64 } 'Ресурс FormulaWeave.Word.Exchange.js'

$manifestPath = Join-Path $folder 'manifest.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json -AsHashtable
$exe = "FormulaWeave-$($manifest.version)-Setup-x64.exe"
$zip = "FormulaWeave-Portable-$($manifest.version).zip"
[IO.File]::AppendAllText((Join-Path $folder $exe), 'x')
Assert-HandoffRefused $exe
[IO.File]::Copy((Join-Path $Source $exe), (Join-Path $folder $exe), $true)
$extra = Join-Path $folder 'extra.txt'
[IO.File]::WriteAllText($extra, 'x')
Assert-HandoffRefused 'состав комплекта'
[IO.File]::Delete($extra)
& $reader @options

# Recompute the manifest, sums and trusted receipt so that each refusal
# depends on the invalid metadata or missing resource inside the archives.
function Test-ManifestChange([scriptblock] $Change, [string] $Reason) {
    $manifest = Get-Content -LiteralPath (Join-Path $Source 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable
    & $Change
    [IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 6))
    $sums = foreach ($name in $exe, $zip, 'manifest.json') {
        "$((Get-FileHash -LiteralPath (Join-Path $folder $name)).Hash)  $name"
    }
    [IO.File]::WriteAllLines((Join-Path $folder 'SHA256SUMS.txt'), [string[]] $sums)
    Test-RecordChange {
        foreach ($name in $zip, 'manifest.json', 'SHA256SUMS.txt') {
            $record.files[$name] = (Get-FileHash -LiteralPath (Join-Path $folder $name)).Hash
        }
    } $Reason
}

Test-ManifestChange { $manifest.components['FormulaWeave.Word'] = '2.0.0.0' } 'не совпала с DLL'
Test-ManifestChange { $manifest.components['FormulaWeave.Word'] = @('1.0.0.0') } 'версия компонента'
Test-ManifestChange { $manifest.components.fflate = $true } 'версия компонента'
Test-ManifestChange { $manifest.components = @($manifest.components) } 'формат манифеста'
Test-ManifestChange { $manifest.version = @() } 'формат манифеста'
Test-ManifestChange { $manifest.signed = $true } 'версию и компоненты манифеста'
Test-ManifestChange { $manifest.signed = 'false' } 'формат манифеста'
Test-ManifestChange { $manifest.artifacts[$exe] = $true } 'SHA-256 файла'
Test-ManifestChange { $manifest.portableFiles = @($manifest.portableFiles) } 'список файлов'
Test-ManifestChange { $manifest.files['web/app.js'] = @() } 'SHA-256 файла'

$archive = [IO.Compression.ZipFile]::Open((Join-Path $folder $zip), [IO.Compression.ZipArchiveMode]::Update)
try { $archive.GetEntry('golos-cyrillic.woff2').Delete() }
finally { $archive.Dispose() }
Test-ManifestChange {
    $manifest.artifacts[$zip] = (Get-FileHash -LiteralPath (Join-Path $folder $zip)).Hash
} 'количество файлов архива'
& $reader -Folder $Source -ExpectedRevision $Revision -ReceiptSha256 $original
Write-Host 'OK. Refused wrong revision, receipt, versions, failed or missing checks, changed files and missing resource.'
