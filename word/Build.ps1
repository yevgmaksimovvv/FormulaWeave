[CmdletBinding()]
param(
    [string] $WebRoot = (Join-Path $PSScriptRoot '..\dist'),
    [string] $CacheDir = (Join-Path $PSScriptRoot '.cache'),
    [ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$')]
    [string] $Name = (Get-Date -Format 'yyyyMMdd-HHmmssfff'),
    [switch] $NativeOnly,
    [switch] $Diagnostics,
    [switch] $Offline,
    [string] $ExchangeScript = (Join-Path $PSScriptRoot '.cache\build\word-exchange.js')
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$WebRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($WebRoot)
$CacheDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($CacheDir)
$ExchangeScript = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ExchangeScript)
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) { throw 'Нужен .NET Framework 4.8 x64.' }
function Assert-WebBuild {
    $hint = 'Выполните npm run build из корня проекта и повторите сборку Word.'
    $folder = Split-Path -Parent $ExchangeScript
    $stamp = Join-Path $folder 'word-exchange.build.json'
    $app = Join-Path $WebRoot 'app.js'
    foreach ($path in @($ExchangeScript, $stamp, $app, (Join-Path $WebRoot 'index.html'))) {
        if (!(Test-Path -LiteralPath $path -PathType Leaf)) { throw "Неполная сборка редактора и модуля обмена. $hint" }
        $file = Get-Item -LiteralPath $path
        if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -le 0 -or $file.Length -gt 4MB) {
            throw "Проверьте размер и расположение файлов редактора. $hint"
        }
    }
    foreach ($path in @($folder, $WebRoot)) {
        if ((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw 'Веб-сборка не должна находиться в каталоге-ссылке.'
        }
    }
    try {
        $stampData = Get-Content -LiteralPath $stamp -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($stampData.version -ne 1 -or $stampData.exchange -isnot [string] -or $stampData.app -isnot [string] -or
            $stampData.exchange -ne (Get-FileHash -LiteralPath $ExchangeScript -Algorithm SHA256).Hash -or
            $stampData.app -ne (Get-FileHash -LiteralPath $app -Algorithm SHA256).Hash) {
            throw 'Сборка не завершена или файлы не совпадают.'
        }
        # Имена берём из текущего проекта, не читаем пути из файла кэша.
        $root = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..')).FullName
        $names = @('package.json', 'package-lock.json', 'tsconfig.typecheck.json', 'scripts/build.mjs', 'scripts/font-credits.mjs')
        $names += @(Get-ChildItem -LiteralPath (Join-Path $root 'src') -File -Recurse -Force |
            Where-Object { $_.Extension -cmatch '^\.(?:[cm]?[jt]s|[jt]sx|json|html|css)$' } |
            ForEach-Object { $_.FullName.Substring($root.Length + 1).Replace('\', '/') })
        if (@($stampData.sources.PSObject.Properties).Count -ne $names.Count) { throw 'Изменился состав исходников.' }
        foreach ($name in $names) {
            $field = $stampData.sources.PSObject.Properties[$name]
            if (!$field -or $field.Name -cne $name -or $field.Value -isnot [string] -or
                $field.Value -ne (Get-FileHash -LiteralPath (Join-Path $root $name) -Algorithm SHA256).Hash) {
                throw 'Сборка устарела.'
            }
        }
        return $stampData
    } catch { throw "Соберите редактор и модуль обмена из тех же исходников. $hint" }
}
if (!$NativeOnly) { $webBuild = Assert-WebBuild }
$version = '1.0.3650.58'
$sha256 = '911A472128C82AC8BAA0C486C23342CC9DD6E7DC50D754E676726642CA065C60'
$archiveName = "microsoft.web.webview2.$version.nupkg"
$cache = [IO.Directory]::CreateDirectory($CacheDir).FullName
$archive = Join-Path $cache $archiveName
if (!(Test-Path -LiteralPath $archive -PathType Leaf)) {
    if ($Offline) { throw "Нет проверенного пакета $archiveName в кэше." }
    $uri = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/$archiveName"
    Invoke-WebRequest -UseBasicParsing -Uri $uri -OutFile $archive
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $sha256) {
    throw 'SHA-256 пакета Microsoft.Web.WebView2 не совпадает. Сборка остановлена.'
}

$root = Join-Path $PSScriptRoot 'dist'
$output = Join-Path $root $Name
if (Test-Path -LiteralPath $output) { throw 'Укажите новое имя сборки в -Name.' }
[void][IO.Directory]::CreateDirectory($output)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$files = [ordered]@{
    'lib/net462/Microsoft.Web.WebView2.Core.dll' = 'Microsoft.Web.WebView2.Core.dll'
    'lib/net462/Microsoft.Web.WebView2.WinForms.dll' = 'Microsoft.Web.WebView2.WinForms.dll'
    'runtimes/win-x64/native/WebView2Loader.dll' = 'WebView2Loader.dll'
    'LICENSE.txt' = 'WebView2-LICENSE.txt'
    'NOTICE.txt' = 'WebView2-NOTICE.txt'
}
$zip = [IO.Compression.ZipFile]::OpenRead($archive)
try {
    foreach ($item in $files.GetEnumerator()) {
        [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry($item.Key), (Join-Path $output $item.Value))
    }
}
finally { $zip.Dispose() }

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
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Setup.ps1') -Destination $output
    # Проверяем фактические байты после компиляции и копирования.
    $assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes((Join-Path $output 'FormulaWeave.Word.dll')))
    foreach ($component in 'EditorBridge','WordTools','EquationStructure','WordRecord') {
        if (!$assembly.GetType("FormulaWeave.Word.$component", $false)) {
            throw 'В комплекте отсутствует модуль работы с открытым документом Word.'
        }
    }
    $resource = $assembly.GetManifestResourceStream('FormulaWeave.Word.Exchange.js')
    if (!$resource) { throw 'Модуль обмена не попал в сборку Word.' }
    try {
        if ((Get-FileHash -InputStream $resource -Algorithm SHA256).Hash -ne $webBuild.exchange -or
            (Get-FileHash -LiteralPath (Join-Path $output 'web\app.js') -Algorithm SHA256).Hash -ne $webBuild.app) {
            throw 'Сборка изменилась во время копирования. Выполните npm run build и повторите сборку Word.'
        }
    } finally { $resource.Dispose() }
}
$output
