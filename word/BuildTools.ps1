function Assert-WordPath([string] $Path) {
    for ($dir = [IO.Path]::GetFullPath($Path); $dir; $dir = [IO.Path]::GetDirectoryName($dir)) {
        try { $attributes = [IO.File]::GetAttributes($dir) }
        catch [IO.DirectoryNotFoundException], [IO.FileNotFoundException] { continue }
        if ($attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Ссылка в пути сборки Word. $dir" }
    }
}

# Read the exact stream whose SHA-256 was checked. Never reuse unpacked tools.
function Open-BuildPackage([string] $Id, [string] $Version, [string] $Sha256) {
    $package = $Id.ToLowerInvariant()
    $name = "$package.$Version.nupkg"
    $archive = Join-Path $CacheDir $name
    Assert-WordPath $archive
    if (!(Test-Path -LiteralPath $archive -PathType Leaf)) {
        if ($Offline) { throw "Нет проверенного пакета $name в кэше." }
        $uri = "https://api.nuget.org/v3-flatcontainer/$package/$Version/$name"
        $download = "$archive.$([Guid]::NewGuid().ToString('N')).tmp"
        try {
            Invoke-WebRequest -UseBasicParsing -Uri $uri -OutFile $download
            if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -cne $Sha256) {
                throw "SHA-256 пакета $Id не совпадает. Сборка остановлена."
            }
            [IO.File]::Move($download, $archive)
        } finally { [IO.File]::Delete($download) }
    }
    $stream = [IO.File]::OpenRead($archive)
    try {
        if ((Get-FileHash -InputStream $stream -Algorithm SHA256).Hash -cne $Sha256) {
            throw "SHA-256 пакета $Id не совпадает. Сборка остановлена."
        }
        $stream.Position = 0
        return [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Read)
    } catch { $stream.Dispose(); throw }
}

function Expand-BuildTools([string] $Work) {
    $archives = @(
        @('Microsoft.NETFramework.ReferenceAssemblies.net48', '1.0.3', '8A7E348538E7EB91351696911689F49E3D4F63F8BAB517432BBE159B8B1104A2'),
        @('Microsoft.Net.Compilers.Toolset', '4.14.0', '941A9CF3EA618D88D01A3DD6B1A45A06BCF07716A9F81CE4031CAA3EDD24A845')
    )
    foreach ($spec in $archives) {
        $zip = Open-BuildPackage @spec
        try {
            foreach ($entry in $zip.Entries) {
                if ($entry.FullName -cnotmatch '^build/\.NETFramework/v4\.8/([^/]+\.dll|RedistList/FrameworkList\.xml)$' -and
                    $entry.FullName -cne 'build/Microsoft.Net.Compilers.Toolset.props' -and
                    $entry.FullName -cnotmatch '^tasks/net472/([^/]+\.(dll|targets)|csc\.exe(\.config)?)$') { continue }
                $path = Join-Path $Work $entry.FullName
                [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $path)
            }
        } finally { $zip.Dispose() }
    }
}

function New-WordOutput {
    $files = [ordered]@{
        'lib/net462/Microsoft.Web.WebView2.Core.dll' = 'Microsoft.Web.WebView2.Core.dll'
        'lib/net462/Microsoft.Web.WebView2.WinForms.dll' = 'Microsoft.Web.WebView2.WinForms.dll'
        'runtimes/win-x64/native/WebView2Loader.dll' = 'WebView2Loader.dll'
        'LICENSE.txt' = 'WebView2-LICENSE.txt'
        'NOTICE.txt' = 'WebView2-NOTICE.txt'
    }
    $zip = Open-BuildPackage 'Microsoft.Web.WebView2' '1.0.3650.58' '911A472128C82AC8BAA0C486C23342CC9DD6E7DC50D754E676726642CA065C60'
    try {
        Assert-WordPath $output
        [void](New-Item -ItemType Directory -Path $output)
        foreach ($item in $files.GetEnumerator()) {
            [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry($item.Key), (Join-Path $output $item.Value))
        }
    }
    finally { $zip.Dispose() }
}

function Get-WindowsMSBuild {
    $finder = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft Visual Studio\Installer\vswhere.exe'
    $hint = 'Для сборки нужен MSBuild 17.14 из Visual Studio 2022 или Build Tools 2022.'
    if (!(Test-Path -LiteralPath $finder -PathType Leaf)) { throw $hint }
    $msbuild = & $finder -latest -products '*' -version '[17.14,18.0)' -find 'MSBuild\Current\Bin\MSBuild.exe'
    if ($LASTEXITCODE -ne 0 -or !$msbuild) { throw $hint }
    $version = & $msbuild -nologo -version
    if ($LASTEXITCODE -ne 0 -or $version -notmatch '^17\.14\.') { throw $hint }
    Write-Host "MSBuild $version · Microsoft.Net.Compilers.Toolset 4.14.0 · net48 x64"
    $msbuild
}

function New-WindowsBuildDirectory([string] $Root) {
    $id = [Guid]::NewGuid().ToString('N').Substring(0, 12)
    $work = Join-Path $Root $id
    Assert-WordPath $work
    [void](New-Item -ItemType Directory -Path $work)
    $work
}

function Remove-WindowsBuildDirectory([string] $Root, [string] $Work) {
    $id = [IO.Path]::GetFileName($Work)
    Assert-WordPath $work
    $resolved = (Resolve-Path -LiteralPath $work).ProviderPath
    if ($resolved -ne (Join-Path $root $id) -or $id -cnotmatch '^[0-9a-f]{12}$' -or
        (Get-ChildItem -LiteralPath $resolved -Recurse -Force -Attributes ReparsePoint)) {
        throw "Не удалось подтвердить путь. Рабочий каталог сохранён. $work"
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}

function Invoke-WindowsProject([string] $MSBuild, [string] $Project, [string] $Work, [string[]] $Properties) {
    $id = [IO.Path]::GetFileName($Work)
    & $MSBuild $Project /nologo /noAutoResponse /nodeReuse:false /verbosity:minimal /target:Build `
        "/p:BuildId=$id" @Properties | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Не удалось собрать проект $Project." }
}

function Invoke-WordProject {
    $msbuild = Get-WindowsMSBuild
    $root = Join-Path $PSScriptRoot '.cache'
    $work = New-WindowsBuildDirectory $root
    try {
        Expand-BuildTools $work
        New-WordOutput
        if (!$NativeOnly) { [IO.File]::Copy($ExchangeScript, (Join-Path $work 'exchange.js')) }
        $configuration = if ($PaneProof) { 'PaneProof' } elseif ($Diagnostics) { 'Diagnostics' } else { 'Release' }
        $project = Join-Path $PSScriptRoot 'FormulaWeave.Word.csproj'
        Invoke-WindowsProject $msbuild $project $work @("/p:PackageName=$Name", "/p:Configuration=$configuration", "/p:NativeOnly=$NativeOnly")
        $dll = if ($PaneProof) { 'FormulaWeave.PaneProof.dll' } else { 'FormulaWeave.Word.dll' }
        [IO.File]::Copy((Join-Path $work "bin\$dll"), (Join-Path $output $dll))
    } finally { Remove-WindowsBuildDirectory $root $work }
}
