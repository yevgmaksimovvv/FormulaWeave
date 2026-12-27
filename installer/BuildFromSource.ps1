#requires -Version 7.4
[CmdletBinding()]
param(
    [switch] $Offline,
    [string] $CacheDir = (Join-Path $PSScriptRoot '..\word\.cache'),
    [string] $OutDir,
    [ValidatePattern('\A[0-9a-f]{40}\z')] [string] $ExpectedRevision,
    [switch] $LegacyCompiler,
    [switch] $Candidate
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64') {
    throw 'Нужен PowerShell 7.4 или новее для Windows x64.'
}
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$git = (Get-Command git.exe -CommandType Application -ErrorAction Stop -TotalCount 1).Source
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop -TotalCount 1).Source
$npm = (Get-Command npm.cmd -CommandType Application -ErrorAction Stop -TotalCount 1).Source

function Invoke-SourceGit([string[]] $Arguments, [string] $Directory = $root) {
    $result = & $git --no-optional-locks --no-replace-objects -C $Directory -c core.quotepath=false @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось прочитать исходники из Git. Используйте полный клон проекта.' }
    $result
}

function Assert-SourceRevision([string] $Expected) {
    if ((Invoke-SourceGit @('rev-parse', '--verify', 'HEAD^{commit}')) -ne $Expected) {
        throw 'Текущий коммит отличается от ожидаемой ревизии.'
    }
    $status = Invoke-SourceGit @('status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none')
    if ($status) { throw 'Есть локальные изменения или новые файлы. Для сборки нужен чистый клон.' }
}

function Assert-Export([string] $Directory, [object[]] $Entries) {
    # Verify the bytes of the exported input files against the pinned Git tree,
    # including package-lock.json and every script used by the build.
    $actual = @(Invoke-SourceGit (@('hash-object', '--no-filters', '--') + $Entries.Path) $Directory)
    if ($actual.Count -ne $Entries.Count) { throw 'Неполный экспорт исходников.' }
    for ($i = 0; $i -lt $Entries.Count; ++$i) {
        if ($actual[$i] -cne $Entries[$i].Digest) { throw "Изменился исходный файл $($Entries[$i].Path)." }
    }
    # The Word compiler collects all C# files in this directory.
    foreach ($item in Get-ChildItem -LiteralPath (Join-Path $Directory 'word') -Filter '*.cs' -File -Force) {
        if (('word/' + $item.Name) -cnotin $Entries.Path) { throw 'Обнаружен лишний файл надстройки.' }
    }
}

if ([IO.Path]::GetFullPath((Invoke-SourceGit @('rev-parse', '--show-toplevel'))) -ne $root) {
    throw 'Запустите сценарий из клона FormulaWeave.'
}
$revision = Invoke-SourceGit @('rev-parse', '--verify', 'HEAD^{commit}')
if ($revision -cnotmatch '\A[0-9a-f]{40}\z') { throw 'Нужен полный SHA коммита Git.' }
if ($ExpectedRevision -and $revision -ne $ExpectedRevision) { throw 'Текущий коммит отличается от ожидаемой ревизии.' }
Assert-SourceRevision $revision
if ($Candidate -and (!$ExpectedRevision -or $LegacyCompiler)) {
    throw 'Для кандидата укажите -ExpectedRevision и используйте штатную сборку MSBuild.'
}
. (Join-Path $PSScriptRoot 'Packaging.ps1')
. (Join-Path $PSScriptRoot 'Candidate.ps1')
$package = Invoke-SourceGit @('show', ($revision + ':package.json')) | ConvertFrom-Json -AsHashtable
$version = $package.version
if ($package.name -cne 'formulaweave' -or $version -cnotmatch '\A[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}\z') {
    throw 'Проверьте имя и версию проекта в package.json.'
}
if (!$OutDir) { $OutDir = Join-Path $PSScriptRoot "dist\$version-$($revision.Substring(0,12))" }
$OutDir = [IO.Path]::TrimEndingDirectorySeparator($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutDir))
$CacheDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($CacheDir)
Assert-PlainPath $root
Assert-PlainPath $OutDir
Assert-PlainPath $CacheDir
if ($CacheDir -eq $OutDir -or $CacheDir.StartsWith($OutDir + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Используйте разные каталоги для результата и кэша NuGet.'
}
if (Test-Path -LiteralPath $CacheDir) {
    foreach ($sdk in Get-ChildItem -LiteralPath $CacheDir -Filter '*.nupkg' -Force) { Assert-PlainPath $sdk.FullName }
}
if (Test-Path -LiteralPath $OutDir) { throw 'Выходной каталог уже существует. Задайте новый путь в -OutDir.' }
$nodeVersion = & $node --version
if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v(\d+)\.' -or [int] $Matches[1] -lt 22) {
    throw 'Для сборки нужен Node.js 22 или новее.'
}

if ($Candidate) {
    $npmVersion = & $npm --version
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось определить версию npm.' }
    $tools = [ordered] @{
        node = $nodeVersion.Substring(1)
        npm = $npmVersion
        powershell = $PSVersionTable.PSVersion.ToString()
        msbuild = (Get-Item -LiteralPath (Get-WindowsMSBuild)).VersionInfo.FileVersion
        roslyn = '4.14.0'
        framework = 'net48-x64'
        webview2 = '1.0.3650.58'
    }
    Assert-CandidateTools $tools $package
}

# npm ci removes existing dependencies. Run it only in a fresh export, never
# in the user's working directory or a reused build folder.
$token = [Guid]::NewGuid().ToString('N')
$work = Join-Path $PSScriptRoot ".local\source-$token"
Assert-PlainPath $work
[void] (New-Item -ItemType Directory -Path $work)
$source = Join-Path $work 'src'
$archive = Join-Path $work 'source.zip'
$staged = Join-Path $work 'ready'
if ([IO.Path]::GetPathRoot($work) -ne [IO.Path]::GetPathRoot($OutDir)) {
    $staged = Join-Path ([IO.Path]::GetDirectoryName($OutDir)) ".FormulaWeave-$token"
}
Write-Host "FormulaWeave $version · $revision"
Write-Host "1/4  Проверяем исходники. Рабочая папка $work"
$inputs = @('package.json', 'package-lock.json', 'tsconfig.typecheck.json', 'scripts', 'src', 'word', 'installer', 'tests/installer/CheckBundle.ps1')
$tree = Invoke-SourceGit (@('ls-tree', '-r', $revision, '--') + $inputs)
$entries = foreach ($line in $tree) {
    if ($line -cnotmatch '\A100(?:644|755) blob ([0-9a-f]{40})\t(.+)\z') { throw 'В исходниках допускаются только обычные файлы.' }
    [pscustomobject] @{ Path = $Matches[2]; Digest = $Matches[1] }
}
if ('installer/BuildFromSource.ps1' -cnotin $entries.Path) { throw 'Сценарий сборки отсутствует в этом коммите.' }
Invoke-SourceGit (@('-c', 'core.autocrlf=false', 'archive', '--format=zip', "--output=$archive", $revision, '--') + $inputs)
[IO.Compression.ZipFile]::ExtractToDirectory($archive, $source, $false)
Assert-Export $source $entries

Write-Host '2/4  Устанавливаем зависимости по package-lock.json и собираем редактор.'
$flags = @('--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier')
if ($Offline) { $flags += '--offline' }
Push-Location -LiteralPath $source
try {
    & $npm ci --include=dev --include=optional @flags | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось установить зависимости из npm. Проверьте кэш и package-lock.json.' }
    & $npm run build @flags | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать редактор.' }
}
finally { Pop-Location }

# Freeze every web file before copying to Word. A mixed CSS, template,
# license or script must not pass even if the primary JS hash still matches.
$site = Join-Path $source 'word\.cache\build\web'
$portableSite = Join-Path $source 'dist'
$browser = @{}
foreach ($item in Get-ChildItem -LiteralPath $portableSite -Recurse -File -Force) {
    $relative = [IO.Path]::GetRelativePath($portableSite, $item.FullName).Replace('\', '/')
    $browser.Add($relative, (Get-FileHash -LiteralPath $item.FullName).Hash)
}
$web = @{}
foreach ($item in Get-ChildItem -LiteralPath $site -Recurse -File -Force) {
    $relative = [IO.Path]::GetRelativePath($site, $item.FullName).Replace('\', '/')
    $web.Add("web/$relative", (Get-FileHash -LiteralPath $item.FullName).Hash)
}

Write-Host '3/4  Собираем надстройку Word и сверяем встроенный модуль обмена.'
Assert-Export $source $entries
$word = & (Join-Path $source 'word\Build.ps1') -Name candidate -CacheDir $CacheDir -Offline:$Offline
$wordHash = (Get-FileHash -LiteralPath (Join-Path $word 'FormulaWeave.Word.dll')).Hash
$editorHash = $web['web/app.js']
$exchangeHash = (Get-FileHash -LiteralPath (Join-Path $source 'word\.cache\build\word-exchange.js')).Hash

Write-Host '4/4  Собираем EXE и ZIP. Проверяем архивы и контрольные суммы.'
$options = @{
    WordRoot = $word
    WordSha256 = $wordHash
    EditorSha256 = $editorHash
    Version = $version
    Revision = $revision
    OutDir = $staged
    CacheDir = $CacheDir
    Offline = $Offline
    LegacyCompiler = $LegacyCompiler
}
# The packager runs the new EXE only in --verify mode. The independent
# reader checks both delivered archives and their manifest without executing them.
$inventory = & (Join-Path $source 'installer\Build.ps1') @options -PassInventory
Assert-CandidateInventory $inventory (Get-CandidateInventory $staged $version)
$checks = [ordered] @{ setupVerify = 'passed' }
$check = @{
    Folder = $staged
    Revision = $revision
    WordSha256 = $wordHash
    EditorSha256 = $editorHash
    ExchangeSha256 = $exchangeHash
    RequireNet48 = !$LegacyCompiler
}
& (Join-Path $source 'tests\installer\CheckBundle.ps1') @check
$checks.archives = 'passed'
$checks.wordExchange = 'passed'
$manifest = Get-Content -LiteralPath (Join-Path $staged 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable
if (@($manifest.files.Keys | Where-Object { $_.StartsWith('web/') }).Count -ne $web.Count) {
    throw 'Состав веб-клиента изменился при упаковке.'
}
foreach ($item in $web.GetEnumerator()) {
    if ($manifest.files[$item.Key] -cne $item.Value) { throw "При упаковке изменился файл $($item.Key)." }
}
if ($manifest.portableFiles.Count -ne $browser.Count) { throw 'Изменился состав ZIP.' }
foreach ($item in $browser.GetEnumerator()) {
    if ($manifest.portableFiles[$item.Key] -cne $item.Value) { throw "При упаковке ZIP изменился файл $($item.Key)." }
}
foreach ($dependency in $package.dependencies.GetEnumerator()) {
    if ($manifest.components[$dependency.Key] -cne $dependency.Value) { throw "Проверьте версию $($dependency.Key) в манифесте." }
}
$checks.webFiles = 'passed'
Assert-Export $source $entries
Assert-SourceRevision $revision
if ($Candidate) {
    $record = [ordered] @{
        schema = 'FormulaWeave/verified/1'
        version = $version
        revision = $revision
        tools = $tools
        wordSha256 = $wordHash
        editorSha256 = $editorHash
        exchangeSha256 = $exchangeHash
        files = $inventory
        checks = $checks
    }
    $receipt = Join-Path $staged 'verified.json'
    $bytes = [Text.Encoding]::UTF8.GetBytes(($record | ConvertTo-Json -Depth 5))
    $receiptHash = Get-BytesHash $bytes
    [IO.File]::WriteAllBytes($receipt, $bytes)
    & (Join-Path $source 'installer\CheckCandidate.ps1') -Folder $staged -ExpectedRevision $revision -ReceiptSha256 $receiptHash
}
Assert-CandidateInventory $inventory (Get-CandidateInventory $staged $version -WithReceipt:$Candidate)
Assert-PlainPath $staged
Assert-PlainPath $OutDir
[void] [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($OutDir))
[IO.Directory]::Move($staged, $OutDir)
if ($Candidate) { Write-Host "$receiptHash  verified.json" }
Write-Host "Готово. Проверенные файлы находятся в $OutDir"
Get-Content -LiteralPath (Join-Path $OutDir 'SHA256SUMS.txt') | ForEach-Object { Write-Host $_ }
$OutDir
