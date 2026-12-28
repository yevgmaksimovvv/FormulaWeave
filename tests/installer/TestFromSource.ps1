#requires -Version 7.4
[CmdletBinding()]
param(
    [switch] $Offline,
    [switch] $Candidate,
    [switch] $CheckPortable,
    [switch] $CheckCombined,
    [switch] $CompareEditors,
    [string] $CacheDir,
    [ValidatePattern('\A[0-9a-f]{40}\z')] [string] $ExpectedRevision
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($CompareEditors -and !$CheckCombined) { throw 'Comparison requires the full candidate check.' }
if ($CheckCombined -and (!$Candidate -or !$CheckPortable -or !$IsWindows -or
    $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_ACTIONS -cne 'true')) {
    throw 'Combined checks require the candidate and portable checks on GitHub-hosted Windows.'
}
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$build = Join-Path $root 'installer\BuildFromSource.ps1'
$head = git.exe --no-optional-locks --no-replace-objects -C $root rev-parse --verify 'HEAD^{commit}'
if ($LASTEXITCODE -ne 0 -or ($ExpectedRevision -and $ExpectedRevision -ne $head)) {
    throw 'Unexpected source revision.'
}
$token = [Guid]::NewGuid().ToString('N').Substring(0, 12)
$target = Join-Path $PSScriptRoot ".local\полный пакет $token"
$options = @{ ExpectedRevision = $head; OutDir = $target; Offline = $Offline; Candidate = $Candidate }
if ($CacheDir) { $options.CacheDir = $CacheDir }

function Assert-BuildRefused([string] $Expected) {
    try { & $build @options | Out-Null }
    catch {
        if (!$_.Exception.Message.Contains($Expected)) { throw }
        return
    }
    throw "Expected refusal containing $Expected."
}

# Keep the untracked fixture open with exclusive ownership. Windows removes
# only this new file when its handle closes, even if an assertion fails.
$probe = Join-Path $PSScriptRoot "untracked-$token.cs"
$stream = [IO.FileStream]::new($probe, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write,
    [IO.FileShare]::Read, 4096, [IO.FileOptions]::DeleteOnClose)
try { Assert-BuildRefused 'локальные изменения' }
finally { $stream.Dispose() }
$options.ExpectedRevision = '0' * 40
Assert-BuildRefused 'ожидаемой ревизии'
if (Test-Path -LiteralPath $target) { throw 'A rejected build created an output folder.' }

$options.ExpectedRevision = $head
$result = & $build @options
if ($result -cne $target) { throw 'Unexpected output path.' }
$manifest = Get-Content -LiteralPath (Join-Path $target 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable
if ($manifest.revision -cne $head -or $manifest.signed -or $manifest.artifacts.Count -ne 2) {
    throw 'Unexpected source bundle manifest.'
}
$before = @(Get-ChildItem -LiteralPath $target -File -Force | Get-FileHash | Sort-Object Path)
Assert-BuildRefused 'Выходной каталог уже существует'
$after = @(Get-ChildItem -LiteralPath $target -File -Force | Get-FileHash | Sort-Object Path)
$count = if ($Candidate) { 5 } else { 4 }
if ($before.Count -ne $count -or (Compare-Object $before $after -Property Path, Hash)) {
    throw 'A repeated build modified an existing output.'
}

if ($Candidate) {
    & (Join-Path $PSScriptRoot 'TestCandidate.ps1') -Source $target -Revision $head
}

$zip = "FormulaWeave-Portable-$($manifest.version).zip"
if ($CheckPortable) {
    # Use the verified first package, not the web build or the second export.
    $archive = Join-Path $target $zip
    if ((Get-FileHash -LiteralPath $archive).Hash -cne $manifest.artifacts[$zip]) {
        throw 'Portable ZIP changed after verification.'
    }
    $unpacked = "$target browser"
    if (Test-Path -LiteralPath $unpacked) { throw 'Browser test directory already exists.' }
    [IO.Compression.ZipFile]::ExtractToDirectory($archive, $unpacked)
    if ($CheckCombined) {
        # The browser scenario gets only the extracted ZIP, with no Windows setup tools.
        if (!(Test-Path -LiteralPath (Join-Path $unpacked 'index.html') -PathType Leaf) -or
            (Get-ChildItem -LiteralPath $unpacked -File -Force -Recurse |
                Where-Object { $_.Extension -in '.exe', '.dll', '.ps1', '.msi' })) {
            throw 'Expected a standalone browser editor without installer binaries.'
        }
    }
    & node (Join-Path $PSScriptRoot 'portable.mjs') $unpacked
    if ($LASTEXITCODE -ne 0) { throw 'Failed to run the extracted portable ZIP.' }
}

if ($CheckCombined) {
    $record = Join-Path $target 'verified.json'
    $pin = @($before | Where-Object { $_.Path -eq $record })
    if ($pin.Count -ne 1) { throw 'Missing independent receipt hash.' }
    $package = & (Join-Path $PSScriptRoot 'CheckCombined.ps1') -Folder $target -Revision $head -Pin $pin[0].Hash -Unpacked $unpacked
    $verified = Get-Content -LiteralPath $record -Raw | ConvertFrom-Json -AsHashtable
    & (Join-Path $PSScriptRoot 'ModelCandidate.ps1') -Package $package -ExchangeSha256 $verified.exchangeSha256
    & node (Join-Path $PSScriptRoot 'offline.mjs') $unpacked
    if ($LASTEXITCODE -ne 0) { throw 'Combined offline check failed.' }
    & node (Join-Path $PSScriptRoot 'entry.mjs') $unpacked
    if ($LASTEXITCODE -ne 0) { throw 'Portable first entry and copy failed.' }
    if ($CompareEditors) {
        $measure = Join-Path $env:RUNNER_TEMP "paired-web-$token.json"
        & node (Join-Path $root 'bench\paired-web.mjs') $unpacked $measure
        if ($LASTEXITCODE -ne 0) { throw 'Check the failed paired editor trials.' }
    }
    & (Join-Path $root 'installer\CheckCandidate.ps1') -Folder $target -ExpectedRevision $head -ReceiptSha256 $pin[0].Hash
}

# Repeat offline from a second export without reusing any intermediate output.
# Compare the portable ZIP. Each EXE is verified against its own checksums.
$options.Offline = $true
$options.Candidate = $false
$options.OutDir = "$target offline"
$second = & $build @options
if ((Get-FileHash -LiteralPath (Join-Path $second $zip)).Hash -cne $manifest.artifacts[$zip]) {
    throw 'The portable package changed between builds of the same revision.'
}
Write-Host 'OK. Identical portable ZIP offline. Rejected dirty sources, a different commit and an occupied destination.'

if ($CheckCombined) {
    & (Join-Path $PSScriptRoot 'TestPreview.ps1') -Folder $target -Revision $head -Pin $pin[0].Hash
}
