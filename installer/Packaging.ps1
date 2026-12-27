. (Join-Path $PSScriptRoot '..\word\BuildTools.ps1')
. (Join-Path $PSScriptRoot 'Icon.ps1')

function Get-BytesHash([byte[]] $Bytes) {
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($Bytes))
}

function Assert-PlainPath([string] $Path) {
    for ($parent = [IO.Path]::GetFullPath($Path); $parent; $parent = [IO.Path]::GetDirectoryName($parent)) {
        if ($parent.StartsWith('\\')) { throw 'Для сборки нужен локальный диск.' }
        try { $attributes = [IO.File]::GetAttributes($parent) }
        catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { continue }
        if ($attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Ссылки в путях сборки запрещены.' }
    }
}

function Assert-ReleaseHost([byte[]] $Bytes, [string] $ExchangeSha256, [string] $ManifestVersion) {
    # Inspect the PE and metadata without loading the input as executable code.
    $stream = [IO.MemoryStream]::new($Bytes, $false)
    $reader = [Reflection.PortableExecutable.PEReader]::new($stream)
    try {
        $meta = [Reflection.Metadata.PEReaderExtensions]::GetMetadataReader($reader)
        $assembly = $meta.GetAssemblyDefinition().GetAssemblyName()
        if ($PSBoundParameters.ContainsKey('ManifestVersion') -and !$assembly.Version.ToString().Equals($ManifestVersion)) {
            throw 'Версия FormulaWeave.Word в манифесте не совпала с DLL.'
        }
        $identity = $assembly.FullName
        if ($reader.PEHeaders.CoffHeader.Machine.ToString() -cne 'Amd64' -or
            $identity -cne 'FormulaWeave.Word, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null') {
            throw 'Нужна совместимая FormulaWeave.Word.dll x64.'
        }

        $configuration = foreach ($handle in $meta.GetAssemblyDefinition().GetCustomAttributes()) {
            $attribute = $meta.GetCustomAttribute($handle)
            if ($attribute.Constructor.Kind -ne 'MemberReference') { continue }
            $ctor = $meta.GetMemberReference([Reflection.Metadata.MemberReferenceHandle] $attribute.Constructor)
            if ($ctor.Parent.Kind -ne 'TypeReference') { continue }
            $type = $meta.GetTypeReference([Reflection.Metadata.TypeReferenceHandle] $ctor.Parent)
            if ($meta.GetString($type.Namespace) -cne 'System.Reflection' -or
                $meta.GetString($type.Name) -cne 'AssemblyConfigurationAttribute') { continue }
            $blob = $meta.GetBlobReader($attribute.Value)
            if ($blob.ReadUInt16() -ne 1) { throw 'Повреждена метка конфигурации сборки.' }
            $blob.ReadSerializedString()
        }
        if (@($configuration).Count -ne 1 -or $configuration -cne 'Release') {
            throw 'Нужна надстройка с меткой Release. Нельзя распространять диагностическую сборку.'
        }

        # In a release build the C# compiler omits all calls to HostTrace.Record.
        $record = $null
        foreach ($type in $meta.TypeDefinitions) {
            $definition = $meta.GetTypeDefinition($type)
            if ($meta.GetString($definition.Name) -cne 'HostTrace') { continue }
            foreach ($handle in $definition.GetMethods()) {
                if ($meta.GetString($meta.GetMethodDefinition($handle).Name) -cne 'Record') { continue }
                $token = [Reflection.Metadata.Ecma335.MetadataTokens]::GetToken([Reflection.Metadata.EntityHandle] $handle)
                $record = '28-' + [BitConverter]::ToString([BitConverter]::GetBytes($token))
            }
        }
        if (!$record) { throw 'Не удалось проверить режим сборки надстройки.' }
        foreach ($handle in $meta.MethodDefinitions) {
            $rva = $meta.GetMethodDefinition($handle).RelativeVirtualAddress
            if (!$rva) { continue }
            $body = [Reflection.Metadata.PEReaderExtensions]::GetMethodBody($reader, $rva)
            if ([BitConverter]::ToString($body.GetILBytes()).Contains($record)) {
                throw 'Нельзя распространять диагностическую сборку надстройки.'
            }
        }

        $name = 'FormulaWeave.Word.Exchange.js'
        if ($meta.ManifestResources.Count -ne 1) { throw "В DLL нужен единственный ресурс $name." }
        foreach ($handle in $meta.ManifestResources) {
            $resource = $meta.GetManifestResource($handle)
            if (!$resource.Implementation.IsNil -or !$meta.GetString($resource.Name).Equals($name)) {
                throw "В DLL нужен встроенный ресурс $name."
            }
            $directory = $reader.PEHeaders.CorHeader.ResourcesDirectory
            $section = $reader.GetSectionData($directory.RelativeVirtualAddress)
            $entry = $section.GetReader($resource.Offset, $directory.Size - $resource.Offset)
            $length = $entry.ReadInt32()
            if ($length -lt 1 -or $length -gt 4MB -or $length -gt $entry.RemainingBytes) {
                throw "Недопустимый размер ресурса $name."
            }
            if ((Get-BytesHash $entry.ReadBytes($length)) -ne $ExchangeSha256) {
                throw "Ресурс $name в DLL не совпадает с веб-сборкой. Пересоберите надстройку Word."
            }
        }
    }
    finally { $reader.Dispose(); $stream.Dispose() }
}

function Get-PayloadFiles([string] $Root, [System.Collections.IDictionary] $Pins) {
    Assert-PlainPath $Root
    $files = [ordered] @{}
    $remaining = 46MB
    $dirs = [Collections.Generic.Stack[IO.DirectoryInfo]]::new()
    $dirs.Push([IO.DirectoryInfo]::new($Root))
    while ($dirs.Count) {
        foreach ($entry in $dirs.Pop().EnumerateFileSystemInfos()) {
            if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Ссылки в сборке запрещены.' }
            $name = [IO.Path]::GetRelativePath($Root, $entry.FullName).Replace('\', '/')
            if ($entry -is [IO.DirectoryInfo]) {
                if ($name -cnotin 'web', 'web/fonts', 'web/licenses') { throw "Неожиданный каталог $name." }
                $dirs.Push($entry)
                continue
            }
            if ($name -ceq 'Setup.ps1') { continue } # developer-only registration tool
            if ($name -cnotin $Pins.Keys -and
                $name -cnotin 'web/index.html', 'web/app.css', 'web/app.js', 'web/mathlive-fonts.css',
                    'web/golos-cyrillic.woff2', 'web/golos-latin.woff2' -and
                $name -cnotmatch '^web/fonts/KaTeX_[A-Za-z0-9-]+\.woff2$' -and
                $name -cnotin 'web/licenses/Golos-OFL-1.1.txt', 'web/licenses/MathLive.txt',
                    'web/licenses/KaTeX.txt', 'web/licenses/xmldom.txt', 'web/licenses/fflate.txt') {
                throw "Неожиданный файл $name."
            }
            if ($entry.Length -lt 1 -or $entry.Length -gt $remaining -or $files.Count -ge 512) {
                throw 'Проверьте размер и состав сборки.'
            }
            $bytes = [IO.File]::ReadAllBytes($entry.FullName)
            $remaining -= $bytes.Length
            if ($remaining -lt 0 -or $bytes.Length -ne $entry.Length) { throw 'Изменился размер сборки.' }
            $files.Add($name, $bytes)
        }
    }
    foreach ($pin in $Pins.GetEnumerator()) {
        if (!$files.Contains($pin.Key) -or (Get-BytesHash $files[$pin.Key]) -ne $pin.Value) {
            throw "Нет проверенного файла $($pin.Key) с указанным SHA-256."
        }
    }
    foreach ($name in 'web/index.html', 'web/app.css', 'web/app.js', 'web/mathlive-fonts.css',
        'web/golos-cyrillic.woff2', 'web/golos-latin.woff2', 'web/licenses/Golos-OFL-1.1.txt',
        'web/licenses/MathLive.txt', 'web/licenses/KaTeX.txt', 'web/licenses/xmldom.txt', 'web/licenses/fflate.txt') {
        if (!$files.Contains($name)) { throw "Нет файла $name." }
    }
    $fonts = @($files.Keys | Where-Object { $_.StartsWith('web/fonts/') })
    if ($fonts.Count -ne 20) { throw 'Проверьте комплект шрифтов KaTeX.' }
    $credits = [Text.Encoding]::UTF8.GetString($files['web/licenses/KaTeX.txt'])
    foreach ($font in $fonts) {
        if (!$credits.Contains([IO.Path]::GetFileName($font))) { throw "Не указана лицензия на $font." }
    }
    $files
}

function Write-PackageZip([string] $Path, [System.Collections.IDictionary] $Files) {
    $archive = [IO.Compression.ZipFile]::Open($Path, [IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($name in ($Files.Keys | Sort-Object -CaseSensitive -Culture en-US)) {
            $item = $archive.CreateEntry($name, [IO.Compression.CompressionLevel]::Optimal)
            $item.LastWriteTime = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
            $stream = $item.Open()
            try { $stream.Write($Files[$name], 0, $Files[$name].Length) }
            finally { $stream.Dispose() }
        }
    }
    finally { $archive.Dispose() }
}

function Invoke-LegacySetupCompiler([string] $Output, [string[]] $Extra) {
    $framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
    $compiler = Join-Path $framework 'csc.exe'
    $refs = @('/r:System.Xaml.dll', '/r:System.IO.Compression.dll',
        "/r:$framework\WPF\PresentationFramework.dll", "/r:$framework\WPF\PresentationCore.dll",
        "/r:$framework\WPF\WindowsBase.dll", "/win32manifest:$PSScriptRoot\Setup.manifest",
        "/resource:$PSScriptRoot\Setup.xaml,Setup.xaml")
    $sources = 'Engine.cs', 'Package.cs', 'Program.cs', 'Registration.cs', 'SetupView.cs', 'WindowsPlatform.cs' |
        ForEach-Object { Join-Path $PSScriptRoot $_ }
    & $compiler /nologo /langversion:5 /codepage:65001 /optimize+ /debug- /platform:x64 /warnaserror+ "/out:$Output" @refs @Extra @sources | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось скомпилировать приложение FormulaWeave.' }
}

function New-FormulaBundle {
    param(
        [System.Collections.IDictionary] $Files,
        [string] $Output,
        [ValidatePattern('\A[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}\z')] [string] $Version,
        [ValidatePattern('\A[0-9a-f]{40}\z')] [string] $Revision,
        [System.Collections.IDictionary] $BrowserFiles,
        [string] $CacheDir = (Join-Path $PSScriptRoot '..\word\.cache'),
        [switch] $Offline,
        [switch] $LegacyCompiler,
        [switch] $PassInventory
    )

    $Output = [IO.Path]::TrimEndingDirectorySeparator($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output))
    Assert-PlainPath $Output
    if (Test-Path -LiteralPath $Output) { throw 'Выберите новый выходной каталог.' }
    if (!$Files.Contains('web/licenses/fflate.txt') -or !$Files['web/licenses/fflate.txt'].Length) {
        throw 'Нет обязательного уведомления web/licenses/fflate.txt.'
    }
    $webNames = @($Files.Keys | Where-Object { $_.StartsWith('web/') })
    if (!$BrowserFiles -or $webNames.Count -ne $BrowserFiles.Count) { throw 'Проверьте состав переносимой версии.' }
    $browserHashes = [ordered] @{}
    foreach ($name in $webNames) {
        $relative = $name.Substring(4)
        if ($relative -cnotin $BrowserFiles.Keys) { throw "Нет файла $relative." }
        $digest = Get-BytesHash $BrowserFiles[$relative]
        $same = $digest -ceq (Get-BytesHash $Files[$name])
        if (($relative -ceq 'app.js' -and $same) -or ($relative -cnotin 'app.js','app.css' -and !$same)) {
            throw "Проверьте версию $relative для ZIP."
        }
        $browserHashes.Add($relative, $digest)
    }
    if (!$LegacyCompiler) {
        $CacheDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($CacheDir)
        Assert-PlainPath $CacheDir
        if ($CacheDir -eq $Output -or $CacheDir.StartsWith($Output + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Используйте разные каталоги для результата и кэша NuGet.'
        }
        $msbuild = Get-WindowsMSBuild
        [void] [IO.Directory]::CreateDirectory($CacheDir)
    }
    $root = Join-Path $PSScriptRoot '.local'
    Assert-PlainPath $root
    $work = New-WindowsBuildDirectory $root
    $icon = Join-Path $work 'App.ico'
    $metadata = Join-Path $work 'Build.cs'
    $manager = Join-Path $work 'Uninstall.exe'
    $list = Join-Path $work 'FormulaWeave.files'
    $payload = Join-Path $work 'Payload.zip'
    $setup = Join-Path $work "FormulaWeave-$Version-Setup-x64.exe"
    $portable = Join-Path $work "FormulaWeave-Portable-$Version.zip"
    $manifest = Join-Path $work 'manifest.json'
    $checksum = Join-Path $work 'SHA256SUMS.txt'

    try {
        New-FormulaIcon $icon
        $code = @"
using System.Reflection;
[assembly: AssemblyVersion("$Version.0")]
[assembly: AssemblyFileVersion("$Version.0")]
[assembly: AssemblyInformationalVersion("$Version+$Revision")]
"@
        [IO.File]::WriteAllText($metadata, $code)
        if ($LegacyCompiler) {
            $parameters = @('/target:winexe', "/win32icon:$icon", $metadata)
            Invoke-LegacySetupCompiler $manager ($parameters + '/define:MANAGER')
        } else {
            Expand-BuildTools $work
            $properties = @('/p:Configuration=Release', "/p:PackageVersion=$Version")
            Invoke-WindowsProject $msbuild (Join-Path $PSScriptRoot 'FormulaWeave.Uninstall.csproj') $work $properties
            $manager = Join-Path $work 'bin\Uninstall.exe'
        }
        $Files.Add('Uninstall.exe', [IO.File]::ReadAllBytes($manager))

        $hashes = [ordered] @{}
        $lines = foreach ($name in ($Files.Keys | Sort-Object -CaseSensitive -Culture en-US)) {
            $hashes[$name] = Get-BytesHash $Files[$name]
            "$($hashes[$name])" + [char] 9 + $name
        }
        [IO.File]::WriteAllText($list, (@('FormulaWeave/1', $Version, $Revision) + $lines -join [char] 10))
        $catalogHash = (Get-FileHash -LiteralPath $list -Algorithm SHA256).Hash
        [IO.File]::AppendAllText($metadata, [Environment]::NewLine + '[assembly: AssemblyMetadata("Catalog","' + $catalogHash + '")]')

        Write-PackageZip $portable $BrowserFiles
        Write-PackageZip $payload $Files
        if ($LegacyCompiler) {
            Invoke-LegacySetupCompiler $setup ($parameters + @("/resource:$list,FormulaWeave.files", "/resource:$payload,Payload.zip"))
        } else {
            Invoke-WindowsProject $msbuild (Join-Path $PSScriptRoot 'FormulaWeave.Setup.csproj') $work $properties
            $setup = Join-Path $work "bin\FormulaWeave-$Version-Setup-x64.exe"
        }
        $tested = (Get-FileHash -LiteralPath $setup).Hash
        $check = Start-Process -FilePath $setup -ArgumentList '--verify' -WindowStyle Hidden -Wait -PassThru
        if ($check.ExitCode -ne 0) { throw "Ошибка проверки архива. Код $($check.ExitCode)." }

        $artifacts = [ordered] @{}
        foreach ($path in $setup, $portable) {
            $artifacts[[IO.Path]::GetFileName($path)] = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
        }
        if ($artifacts[[IO.Path]::GetFileName($setup)] -cne $tested) { throw 'EXE изменился при проверке.' }
        $release = [ordered] @{
            product = 'FormulaWeave'
            version = $Version
            revision = $Revision
            signed = $false
            requirements = @('Windows 11 x64', 'Word x64', '.NET Framework 4.8', 'Microsoft Edge WebView2 Runtime')
            portable = 'Распакуйте ZIP и откройте index.html в современном браузере.'
            portableFiles = $browserHashes
            limitations = @('Установка только для текущего пользователя.', 'Перед изменениями полностью закройте Word.',
                'Установщик без подписи издателя. Сверьте SHA-256 с доверенным источником.',
                'Профиль WebView2 и данные браузера сохраняются отдельно.')
            components = [ordered] @{
                'FormulaWeave.Word' = '1.0.0.0'
                'Microsoft.Web.WebView2' = '1.0.3650.58'
                'mathlive' = '0.111.4'
                '@fontsource-variable/golos-text' = '6.0.0'
                '@xmldom/xmldom' = '0.9.12'
                'fflate' = '0.8.4'
            }
            artifacts = $artifacts
            catalogSHA256 = $catalogHash
            files = $hashes
        }
        [IO.File]::WriteAllText($manifest, ($release | ConvertTo-Json -Depth 6))
        $artifacts['manifest.json'] = (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash
        $sums = foreach ($item in $artifacts.GetEnumerator()) { "$($item.Value)  $($item.Key)" }
        [IO.File]::WriteAllLines($checksum, [string[]] $sums)
        [void] [IO.Directory]::CreateDirectory($Output)
        foreach ($path in $setup, $portable, $manifest, $checksum) {
            [IO.File]::Copy($path, (Join-Path $Output ([IO.Path]::GetFileName($path))), $false)
        }
        if ($PassInventory) {
            $artifacts['SHA256SUMS.txt'] = (Get-FileHash -LiteralPath $checksum).Hash
            $artifacts
        } else { $Output }
    }
    finally { Remove-WindowsBuildDirectory $root $work }
}
