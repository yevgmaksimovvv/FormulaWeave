#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Package,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-fA-F]{64}\z')] [string] $ExchangeSha256
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if (!$IsWindows -or ![Environment]::Is64BitProcess -or
    $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted') {
    throw 'Требуется GitHub-hosted Windows x64.'
}

$Package = (Get-Item -LiteralPath $Package).FullName
$word = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..\word')).FullName
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$work = Join-Path $PSScriptRoot ".local\model-$([guid]::NewGuid().ToString('N'))"
[void](New-Item -ItemType Directory -Path $work)
foreach ($name in 'FormulaWeave.Word.dll', 'Microsoft.Web.WebView2.Core.dll',
    'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll') {
    $src = Join-Path $Package $name
    $dst = Join-Path $work $name
    Copy-Item -LiteralPath $src -Destination $dst
    if ((Get-FileHash -LiteralPath $src).Hash -ne (Get-FileHash -LiteralPath $dst).Hash) {
        throw "Изменилась копия $name."
    }
}

$dll = Join-Path $work 'FormulaWeave.Word.dll'
$assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($dll))
$embedded = Join-Path $work 'word-exchange.js'
$stream = $assembly.GetManifestResourceStream('FormulaWeave.Word.Exchange.js')
if (!$stream) { throw 'В DLL отсутствует модуль обмена.' }
try {
    $file = [IO.File]::Open($embedded, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $stream.CopyTo($file) } finally { $file.Dispose() }
} finally { $stream.Dispose() }
if ((Get-FileHash -LiteralPath $embedded -Algorithm SHA256).Hash -ne $ExchangeSha256) {
    throw 'Не совпадает SHA-256 встроенного модуля обмена.'
}

$tests = Join-Path $work 'FormulaWeave.Word.Tests.exe'
$sources = @(Get-ChildItem -LiteralPath $word -File -Filter '*.cs' | ForEach-Object { $_.FullName })
& $compiler /nologo /target:exe /platform:x64 /warnaserror+ /codepage:65001 /langversion:5 /define:RELEASE_CANDIDATE "/out:$tests" "/r:$dll" /r:System.Xml.Linq.dll /r:System.Web.Extensions.dll @sources
if ($LASTEXITCODE -ne 0) { throw 'Ошибка сборки автономных тестов.' }
& $tests
if ($LASTEXITCODE -ne 0) { throw 'Ошибка модели Word.' }
& node (Join-Path $word 'core-interop.js') $tests
if ($LASTEXITCODE -ne 0) { throw 'Ошибка обмена ядра с DLL.' }
& node (Join-Path $word 'docs-interop.js') $tests $embedded
if ($LASTEXITCODE -ne 0) { throw 'Ошибка обмена со встроенным скриптом.' }
& node (Join-Path $word 'browser.mjs') (Join-Path $Package 'web')
if ($LASTEXITCODE -ne 0) { throw 'Ошибка проверки редактора в Chromium.' }
