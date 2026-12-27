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
    & $Change
    [IO.File]::WriteAllText($receipt, ($record | ConvertTo-Json -Depth 6))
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
Test-RecordChange { $record.version = '999.0.0' } 'версия'
Test-RecordChange { $record.tools.node = '0.0.0' } 'версии инструментов'
Test-RecordChange { $record.tools.msbuild = '0.0.0.0' } 'версии инструментов'
Test-RecordChange { $record.checks.archives = 'failed' } 'проверки archives'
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

# Remove a required resource and refresh the outer hashes. The independent
# archive reader must still reject the missing entry.
$archive = [IO.Compression.ZipFile]::Open((Join-Path $folder $zip), [IO.Compression.ZipArchiveMode]::Update)
try { $archive.GetEntry('golos-cyrillic.woff2').Delete() }
finally { $archive.Dispose() }
$manifest.artifacts[$zip] = (Get-FileHash -LiteralPath (Join-Path $folder $zip)).Hash
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json -Depth 6))
$sums = foreach ($name in $exe, $zip, 'manifest.json') {
    "$((Get-FileHash -LiteralPath (Join-Path $folder $name)).Hash)  $name"
}
[IO.File]::WriteAllLines((Join-Path $folder 'SHA256SUMS.txt'), [string[]] $sums)
Test-RecordChange {
    foreach ($name in $zip, 'manifest.json', 'SHA256SUMS.txt') {
        $record.files[$name] = (Get-FileHash -LiteralPath (Join-Path $folder $name)).Hash
    }
} 'количество файлов архива'
& $reader -Folder $Source -ExpectedRevision $Revision -ReceiptSha256 $original
Write-Host 'OK. Refused wrong revision, receipt, versions, failed or missing checks, changed files and missing resource.'
