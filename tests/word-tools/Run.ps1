[CmdletBinding()]
param([switch] $Live)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($Live -and (Get-Process -Name WINWORD -ErrorAction SilentlyContinue)) {
    throw 'В Word уже идёт работа. Тест не запустит второй экземпляр.'
}
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$output = Join-Path $root ('.local\word-tools\' + [Guid]::NewGuid().ToString('N'))
[void][System.IO.Directory]::CreateDirectory($output)
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$program = Join-Path $output 'WordTools.Tests.exe'
$sources = @(Get-ChildItem -LiteralPath (Join-Path $root 'word') -File |
    Where-Object { $_.Name -match '^(Batch|Number|Equation).*\.cs$' -or
        $_.Name -in 'EditorBridge.cs','WordSession.cs','WordRecord.cs' } | ForEach-Object { $_.FullName })
$sources += @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.cs' -File | ForEach-Object { $_.FullName })
& $compiler /nologo /target:exe /platform:x64 /optimize+ /warnaserror+ /codepage:65001 /langversion:5 /define:TOOL_TESTS /r:Microsoft.CSharp.dll /r:System.Core.dll /r:System.Xml.Linq.dll /r:System.Web.Extensions.dll /r:System.IO.Compression.dll "/out:$program" @sources
if ($LASTEXITCODE -ne 0) { throw 'Ошибка сборки проверок Word.' }
& $program
if ($LASTEXITCODE -ne 0) { throw 'Ошибка изолированных проверок Word.' }
& node (Join-Path $PSScriptRoot 'native.mjs') $program
if ($LASTEXITCODE -ne 0) { throw 'Не прошла сверка сообщений Word и поиска DOCX.' }
if ($Live) {
    & $program '--live'
    if ($LASTEXITCODE -ne 0) { throw 'Ошибка проверки живого Word.' }
}
Write-Output $output
