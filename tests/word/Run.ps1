[CmdletBinding()]
param(
    [string] $CacheDir = (Join-Path $PSScriptRoot '..\..\word\.cache'),
    [switch] $Offline,
    [switch] $Live,
    [switch] $MeasureExchange,
    [switch] $CompareBuilds,
    [string] $ReleasePackage
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$CacheDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($CacheDir)
$word = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..\word')).Path
$clipboardCases = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot '..\clipboard') -File -Filter '*.test.js' | ForEach-Object { $_.FullName })
if (!$clipboardCases.Count) { throw 'Не найдены тесты обмена формулами.' }
& node --test @clipboardCases
if ($LASTEXITCODE -ne 0) { throw 'Не прошла проверка обмена формулами в JavaScript.' }
foreach ($script in Get-ChildItem -LiteralPath $word -Filter '*.ps1') {
    $tokens = $null
    $errorsFound = $null
    [void][Management.Automation.Language.Parser]::ParseFile($script.FullName, [ref]$tokens, [ref]$errorsFound)
    if ($errorsFound.Count) { throw $errorsFound[0] }
}
if ($CompareBuilds) {
    if (!$ReleasePackage -or $Live) { throw 'Для сравнения нужна сборка Release и тесты без Word.' }
    # The successful retry after the cache rejection cases is already a fresh NativeOnly build.
    $output = & (Join-Path $PSScriptRoot 'CompareBuilds.ps1') -Package $ReleasePackage -CacheDir $CacheDir -PassThru
} else {
    $output = & (Join-Path $word 'Build.ps1') -CacheDir $CacheDir -NativeOnly -Offline:$Offline
}
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.cs' -File | ForEach-Object { $_.FullName })
$tests = Join-Path $output 'FormulaWeave.Word.Tests.exe'
& $compiler /nologo /target:exe /platform:x64 /warnaserror+ /codepage:65001 /langversion:5 "/out:$tests" "/r:$output\FormulaWeave.Word.dll" /r:System.Xml.Linq.dll /r:System.Web.Extensions.dll @source
if ($LASTEXITCODE -ne 0) { throw 'Ошибка сборки тестов.' }
if ($Live) {
    & $tests --live
} else {
    & $tests
}
if ($LASTEXITCODE -ne 0) { throw 'Проверка надстройки не прошла.' }
if ($MeasureExchange) {
    foreach ($mode in '--measure-exchange', '--measure-with-editor') {
        & $tests $mode
        if ($LASTEXITCODE -ne 0) { throw 'Ошибка измерения службы обмена.' }
    }
}
& node (Join-Path $PSScriptRoot 'core-interop.js') $tests
if ($LASTEXITCODE -ne 0) { throw 'Нарушена совместимость конвертера и надстройки.' }
& node (Join-Path $PSScriptRoot 'docs-interop.js') $tests
if ($LASTEXITCODE -ne 0) { throw 'Не прошла проверка обмена с Google Документами.' }
$clipboardTests = Join-Path $output 'ClipPayloadTests.exe'
& $compiler /nologo /target:exe /platform:x64 /checked+ /warnaserror+ /codepage:65001 /langversion:5 "/out:$clipboardTests" (Join-Path $word 'ClipPayload.cs') (Join-Path $PSScriptRoot '..\clipboard\ClipPayloadTests.cs')
if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать тесты чтения контейнеров.' }
& $clipboardTests
if ($LASTEXITCODE -ne 0) { throw 'Ошибка при чтении контейнера браузера.' }
if ($ReleasePackage) {
    & (Join-Path $PSScriptRoot 'CheckRelease.ps1') -Package $ReleasePackage -TestRoot $output -CacheDir $CacheDir
}
