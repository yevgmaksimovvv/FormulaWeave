[CmdletBinding()]
param(
    [string] $WebRoot = (Join-Path $PSScriptRoot '.cache\build\web'),
    [string] $CacheDir = (Join-Path $PSScriptRoot '.cache'),
    [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$')]
    [string] $Name = (Get-Date -Format 'yyyyMMdd-HHmmssfff'),
    [switch] $NativeOnly,
    [switch] $PaneProof,
    [switch] $Diagnostics,
    [switch] $LegacyCompiler,
    [switch] $Offline,
    [string] $ExchangeScript = (Join-Path $PSScriptRoot '.cache\build\word-exchange.js')
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$WebRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($WebRoot)
$CacheDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($CacheDir)
$ExchangeScript = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ExchangeScript)
. (Join-Path $PSScriptRoot 'BuildTools.ps1')
if ($PaneProof) {
    if ($NativeOnly -or $LegacyCompiler -or $Diagnostics) { throw 'PaneProof is a separate MSBuild configuration.' }
    $NativeOnly = $true
}
if (!$NativeOnly) {
    # Old command lines passed the project dist folder. That folder now serves
    # browsers only. Resolve the matching Word bundle from this same build.
    $project = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
    if ($WebRoot.TrimEnd('\') -eq (Join-Path $project 'dist')) {
        $WebRoot = Join-Path $PSScriptRoot '.cache\build\web'
    }
    Assert-WordPath $WebRoot
    Assert-WordPath $ExchangeScript
    $json = & node (Join-Path $project 'scripts\check-build.mjs') $WebRoot $ExchangeScript 2>&1
    if ($LASTEXITCODE -ne 0) { throw "Неполная или устаревшая веб-сборка. Выполните npm run build. $json" }
    $webBuild = $json | ConvertFrom-Json
}
Assert-WordPath $CacheDir
[void][IO.Directory]::CreateDirectory($CacheDir)
$root = Join-Path $PSScriptRoot 'dist'
$output = Join-Path $root $Name
Assert-WordPath $output
if (Test-Path -LiteralPath $output) { throw 'Укажите новое имя сборки в -Name.' }

Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
if ($LegacyCompiler) {
    $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Нужен .NET Framework 4.8 x64.' }
    New-WordOutput
    $references = @(
        '/r:System.dll', '/r:System.Core.dll', '/r:Microsoft.CSharp.dll',
        '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll',
        '/r:System.Xml.dll', '/r:System.Xml.Linq.dll', '/r:System.Runtime.Serialization.dll',
        "/r:$output\Microsoft.Web.WebView2.Core.dll", "/r:$output\Microsoft.Web.WebView2.WinForms.dll"
    )
    $source = @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.cs' -File | ForEach-Object { $_.FullName })
    if ($Diagnostics) { $references += '/define:TRACE_HOST' }
    if (!$NativeOnly) {
        $references += "/resource:$ExchangeScript,FormulaWeave.Word.Exchange.js"
    }
    & $compiler /nologo /target:library /platform:x64 /optimize+ /warnaserror+ /codepage:65001 /langversion:5 "/out:$output\FormulaWeave.Word.dll" @references @source | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать надстройку Word.' }
} else { Invoke-WordProject }

if ($PaneProof) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'pane\Setup.ps1') -Destination $output
}

function Copy-EditorFolder([IO.DirectoryInfo] $Folder, [string] $Destination, [int] $Level) {
    if ($Level -gt 8 -or ($Folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Ожидался каталог статической сборки без ссылок.'
    }
    [void][IO.Directory]::CreateDirectory($Destination)
    foreach ($item in $Folder.EnumerateFileSystemInfos()) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Ссылки в веб-сборке запрещены.' }
        $dest = Join-Path $Destination $item.Name
        if ($item -is [IO.DirectoryInfo]) {
            Copy-EditorFolder $item $dest ($Level + 1)
        } elseif ($Level -eq 0 -and $item.Name -ieq 'word-exchange.js') {
            continue
        } elseif ($item.Extension -cin '.js','.css','.woff2','.svg','.ico','.png','.txt' -or
                ($Level -eq 0 -and $item.Name -ceq 'index.html')) {
            [IO.File]::Copy($item.FullName, $dest)
        }
    }
}

if (!$NativeOnly) {
    $sourceDirectory = Get-Item -LiteralPath $WebRoot
    if ($output.StartsWith(($sourceDirectory.FullName + '\'), [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Каталог редактора не должен содержать выходную папку сборки.'
    }
    Copy-EditorFolder $sourceDirectory (Join-Path $output 'web') 0
    # Сверяем все скопированные файлы с описью, полученной перед компиляцией.
    $destination = Join-Path $output 'web'
    $copied = @(Get-ChildItem -LiteralPath $destination -File -Force -Recurse)
    $expected = $webBuild.files.word.PSObject.Properties
    if ($copied.Count -ne @($expected).Count) { throw 'Изменился состав редактора. Выполните npm run build.' }
    foreach ($item in $copied) {
        $relativeName = $item.FullName.Substring($destination.Length + 1).Replace('\', '/')
        $pin = $expected[$relativeName]
        if (!$pin -or $pin.Name -cne $relativeName -or $pin.Value -ne (Get-FileHash -LiteralPath $item.FullName).Hash) {
            throw "Изменился файл $relativeName. Выполните npm run build."
        }
    }
    $assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes((Join-Path $output 'FormulaWeave.Word.dll')))
    foreach ($component in 'EditorBridge','WordTools','EquationStructure','WordRecord') {
        if (!$assembly.GetType("FormulaWeave.Word.$component", $false)) {
            throw 'В комплекте отсутствует модуль работы с открытым документом Word.'
        }
    }
    $resource = $assembly.GetManifestResourceStream('FormulaWeave.Word.Exchange.js')
    if (!$resource) { throw 'Модуль обмена не попал в сборку Word.' }
    try {
        if ((Get-FileHash -InputStream $resource -Algorithm SHA256).Hash -ne $webBuild.exchange) {
            throw 'Сборка изменилась во время копирования. Выполните npm run build и повторите сборку Word.'
        }
    } finally { $resource.Dispose() }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Setup.ps1') -Destination $output
}
$output
