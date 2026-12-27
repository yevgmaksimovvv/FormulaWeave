#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Folder,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-f]{40}\z')] [string] $Revision,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-f]{64}\z')] [string] $WordSha256,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-f]{64}\z')] [string] $EditorSha256,
    [ValidatePattern('\A[0-9a-f]{64}\z')] [string] $ExchangeSha256,
    [switch] $RequireNet48,
    [switch] $ReturnPayload
)

# Independent reader. No loading of assemblies as code, file extraction,
# command-line dispatch to the installer, Office or Windows registry access.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($ExchangeSha256) { . (Join-Path $PSScriptRoot '..\..\installer\Packaging.ps1') }
$root = (Get-Item -LiteralPath $Folder).FullName
. (Join-Path $PSScriptRoot '..\..\installer\Candidate.ps1')
$manifest = Read-BundleManifest $root
if ($manifest.version -cnotmatch '\A[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}\z' -or
    !$manifest.product.Equals('FormulaWeave') -or !$manifest.revision.Equals($Revision, [StringComparison]::OrdinalIgnoreCase) -or
    $manifest.files['FormulaWeave.Word.dll'] -ne $WordSha256 -or $manifest.files['web/app.js'] -ne $EditorSha256 -or
    !$manifest.files.Contains('Uninstall.exe') -or !$manifest.files.Contains('web/licenses/fflate.txt') -or $manifest.components.fflate -ne '0.8.4') {
    throw 'Ревизия, состав или контрольные суммы расходятся с проверенной сборкой.'
}

$exe = "FormulaWeave-$($manifest.version)-Setup-x64.exe"
$portable = "FormulaWeave-Portable-$($manifest.version).zip"
$sums = @(Get-Content -LiteralPath (Join-Path $root 'SHA256SUMS.txt'))
if ($sums.Count -ne 3 -or $manifest.artifacts.psbase.Count -ne 2) { throw 'Проверьте список артефактов.' }
foreach ($name in $exe, $portable, 'manifest.json') {
    $digest = (Get-FileHash -LiteralPath (Join-Path $root $name)).Hash
    if ("$digest  $name" -cnotin $sums -or ($name -ne 'manifest.json' -and $manifest.artifacts[$name] -cne $digest)) {
        throw "Контрольная сумма $name не совпала."
    }
}

function Read-SetupResources([IO.Stream] $Stream, [string] $FileName) {
    $reader = [Reflection.PortableExecutable.PEReader]::new($Stream)
    try {
        $metadata = [Reflection.Metadata.PEReaderExtensions]::GetMetadataReader($reader)
        $assembly = $metadata.GetAssemblyDefinition()
        $version = "$($manifest.version).0"
        if ($reader.PEHeaders.CoffHeader.Machine.ToString() -cne 'Amd64' -or
            $reader.PEHeaders.PEHeader.Subsystem.ToString() -cne 'WindowsGui' -or
            $metadata.GetString($assembly.Name) + '.exe' -cne $FileName -or $assembly.Version.ToString() -cne $version) {
            throw "Неверная версия или архитектура $FileName."
        }

        $attributes = @{}
        foreach ($handle in $assembly.GetCustomAttributes()) {
            $attribute = $metadata.GetCustomAttribute($handle)
            if ($attribute.Constructor.Kind -ne 'MemberReference') { continue }
            $ctor = $metadata.GetMemberReference([Reflection.Metadata.MemberReferenceHandle] $attribute.Constructor)
            if ($ctor.Parent.Kind -ne 'TypeReference') { continue }
            $type = $metadata.GetTypeReference([Reflection.Metadata.TypeReferenceHandle] $ctor.Parent)
            $key = $metadata.GetString($type.Namespace) + '.' + $metadata.GetString($type.Name)
            if ($key -cnotin 'System.Reflection.AssemblyFileVersionAttribute', 'System.Reflection.AssemblyMetadataAttribute',
                'System.Reflection.AssemblyInformationalVersionAttribute', 'System.Runtime.Versioning.TargetFrameworkAttribute') { continue }
            $blob = $metadata.GetBlobReader($attribute.Value)
            if ($blob.ReadUInt16() -ne 1) { throw "Повреждены атрибуты $FileName." }
            if ($key -ceq 'System.Reflection.AssemblyMetadataAttribute') {
                if ($blob.ReadSerializedString() -cne 'Catalog') { continue }
                $key = 'Catalog'
            }
            $attributes.Add($key, $blob.ReadSerializedString())
        }
        if ($attributes['System.Reflection.AssemblyFileVersionAttribute'] -cne $version -or
            $attributes['System.Reflection.AssemblyInformationalVersionAttribute'] -cne "$($manifest.version)+$($manifest.revision)" -or
            ($RequireNet48 -and $attributes['System.Runtime.Versioning.TargetFrameworkAttribute'] -cne '.NETFramework,Version=v4.8')) {
            throw "Неверная версия, ревизия или целевая платформа $FileName."
        }

        $resources = $reader.PEHeaders.CorHeader.ResourcesDirectory
        $section = $reader.GetSectionData($resources.RelativeVirtualAddress)
        $embedded = @{}
        $expected = @('Setup.xaml')
        if ($FileName -ceq $exe) { $expected += 'FormulaWeave.files', 'Payload.zip' }
        foreach ($handle in $metadata.ManifestResources) {
            $resource = $metadata.GetManifestResource($handle)
            $name = $metadata.GetString($resource.Name)
            if ($name -cnotin $expected -or !$resource.Implementation.IsNil) { throw "Неожиданный ресурс $name." }
            $entry = $section.GetReader($resource.Offset, $resources.Size - $resource.Offset)
            $length = $entry.ReadInt32()
            if ($length -lt 1 -or $length -gt 48MB) { throw 'Недопустимый размер ресурса.' }
            $embedded.Add($name, $entry.ReadBytes($length))
        }
        if ($embedded.Count -ne $expected.Count) { throw "Неполный набор ресурсов $FileName." }
        if ($FileName -ceq $exe) {
            $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($embedded['FormulaWeave.files']))
            if ($hash -cne $manifest.catalogSHA256 -or $hash -cne $attributes['Catalog']) {
                throw 'Контрольная сумма встроенной описи не совпала.'
            }
        }
        $embedded
    }
    finally { $reader.Dispose() }
}

$embedded = Read-SetupResources ([IO.File]::OpenRead((Join-Path $root $exe))) $exe
$receipt = $embedded['FormulaWeave.files']
$lines = [Text.Encoding]::UTF8.GetString($receipt).Split([char] 10)
if ($lines.Length -ne $manifest.files.psbase.Count + 3 -or $lines[0] -cne 'FormulaWeave/1' -or
    $lines[1] -cne $manifest.version -or $lines[2] -cne $manifest.revision) { throw 'Неверная опись.' }
foreach ($item in $manifest.files.GetEnumerator()) {
    if (($item.Value + [char] 9 + $item.Key) -cnotin $lines) { throw "Нет записи $($item.Key)." }
}

function Test-Archive([IO.Stream] $Stream, [System.Collections.IDictionary] $Expected, [switch] $Installer) {
    $zip = [IO.Compression.ZipArchive]::new($Stream, [IO.Compression.ZipArchiveMode]::Read)
    try {
        $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        if ($zip.Entries.Count -ne $Expected.psbase.Count) { throw 'Неверное количество файлов архива.' }
        $remaining = 48MB
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName
            if (!$seen.Add($name) -or $name -cnotin $Expected.psbase.Keys -or
                $entry.Length -lt 1 -or $entry.Length -gt $remaining) { throw "Недопустимая запись $name." }
            $remaining -= $entry.Length
            $inputStream = $entry.Open()
            try {
                if ($Installer -and ($name -ceq 'Uninstall.exe' -or ($ExchangeSha256 -and $name -ceq 'FormulaWeave.Word.dll'))) {
                    $image = [byte[]]::new($entry.Length)
                    $inputStream.ReadExactly($image, 0, $image.Length)
                    if ($inputStream.ReadByte() -ne -1) { throw "Неверный размер $name." }
                    $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($image))
                    if ($name -ceq 'Uninstall.exe') {
                        $null = Read-SetupResources ([IO.MemoryStream]::new($image, $false)) $name
                    } else {
                        Assert-ReleaseHost $image $ExchangeSha256 -ManifestVersion $manifest.components['FormulaWeave.Word']
                    }
                } else {
                    $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($inputStream))
                }
            }
            finally { $inputStream.Dispose() }
            if ($digest -cne $Expected[$name]) { throw "Контрольная сумма $name не совпала." }
        }
    }
    finally { $zip.Dispose() }
}

$webCount = @($manifest.files.psbase.Keys | Where-Object { $_.StartsWith('web/') }).Count
if ($manifest.portableFiles.psbase.Count -ne $webCount -or
    $manifest.portableFiles['app.js'] -eq $manifest.files['web/app.js']) { throw 'Проверьте версию ZIP.' }
foreach ($item in $manifest.portableFiles.GetEnumerator()) {
    $path = 'web/' + $item.Key
    if ($path -cnotin $manifest.files.psbase.Keys -or
        ($item.Key -cnotin 'app.js','app.css' -and $item.Value -cne $manifest.files[$path])) {
        throw "Неверная запись ZIP $path."
    }
}
Test-Archive ([IO.MemoryStream]::new($embedded['Payload.zip'], $false)) $manifest.files -Installer
Test-Archive ([IO.File]::OpenRead((Join-Path $root $portable))) $manifest.portableFiles
Write-Host "EXE $($manifest.files.psbase.Count)/$($manifest.files.psbase.Count), ZIP $webCount/$webCount, $Revision"
if ($ReturnPayload) {
    @{ 'FormulaWeave.files' = $embedded['FormulaWeave.files']; 'Payload.zip' = $embedded['Payload.zip'] }
}
