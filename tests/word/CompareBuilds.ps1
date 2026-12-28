#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Package,
    [switch] $PassThru,
    [string] $CacheDir = (Join-Path $PSScriptRoot '..\..\word\.cache')
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$word = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..\..\word')).FullName
$build = Join-Path $word 'Build.ps1'
$CacheDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($CacheDir)
$Package = (Get-Item -LiteralPath $Package).FullName
$legacy = & $build -CacheDir $CacheDir -Offline -LegacyCompiler
$diagnostic = & $build -CacheDir $CacheDir -Offline -NativeOnly -Diagnostics
$dll = 'FormulaWeave.Word.dll'

function Get-PackageFiles([string] $Path) {
    $expected = @($dll, 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll',
        'WebView2Loader.dll', 'WebView2-LICENSE.txt', 'WebView2-NOTICE.txt', 'Setup.ps1', 'web')
    $names = @(Get-ChildItem -LiteralPath $Path -Force | ForEach-Object Name)
    if (Compare-Object $expected $names -CaseSensitive) { throw "Неверный комплект $Path." }
    foreach ($item in Get-ChildItem -LiteralPath $Path -Recurse -File -Force | Sort-Object FullName) {
        $relative = [IO.Path]::GetRelativePath($Path, $item.FullName)
        if ($relative -cne $dll) { "$relative $((Get-FileHash -LiteralPath $item.FullName).Hash)" }
    }
}

function Get-Contract([string] $Path, [string] $Configuration) {
    $file = Join-Path $Path $dll
    $pe = [Reflection.PortableExecutable.PEReader]::new([IO.File]::OpenRead($file))
    try {
        if ($pe.PEHeaders.CoffHeader.Machine -ne 'Amd64') { throw "Ожидалась DLL x64 в $Path." }
    } finally { $pe.Dispose() }
    $asm = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($file))
    if ($asm.FullName -cne 'FormulaWeave.Word, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null' -or
        $asm.ImageRuntimeVersion -cne 'v4.0.30319' -or
        $asm.GetCustomAttributes([Reflection.AssemblyConfigurationAttribute], $false)[0].Configuration -cne $Configuration -or
        $asm.GetCustomAttributes([Runtime.InteropServices.ComVisibleAttribute], $false)[0].Value) {
        throw "Нарушена идентичность или конфигурация DLL в $Path."
    }
    if ($Path -ne $legacy -and
        $asm.GetCustomAttributes([Runtime.Versioning.TargetFrameworkAttribute], $false)[0].FrameworkName -cne '.NETFramework,Version=v4.8') {
        throw 'Ожидался net48.'
    }

    $allowed = @('mscorlib', 'System', 'System.Core', 'System.Drawing', 'System.Runtime.Serialization',
        'System.Web.Extensions', 'System.Windows.Forms', 'System.Xml', 'System.Xml.Linq', 'Microsoft.CSharp',
        'Microsoft.Web.WebView2.Core', 'Microsoft.Web.WebView2.WinForms')
    $refs = $asm.GetReferencedAssemblies()
    if (Compare-Object $allowed $refs.Name -CaseSensitive) { throw "Изменились зависимости $file." }
    $refs.FullName | Sort-Object
    $resources = $asm.GetManifestResourceNames()
    if ($Configuration -eq 'Diagnostics') {
        if ($resources.Count -or (Test-Path -LiteralPath (Join-Path $Path 'Setup.ps1'))) { throw 'Нарушен режим NativeOnly.' }
        return
    }
    if ($resources.Count -ne 1 -or $resources[0] -cne 'FormulaWeave.Word.Exchange.js') { throw "Проверьте ресурсы $file." }
    $stream = $asm.GetManifestResourceStream($resources[0])
    try { (Get-FileHash -InputStream $stream).Hash } finally { $stream.Dispose() }

    $types = $asm.GetExportedTypes()
    if ($types.Count -ne 7 -or
        $asm.GetType('FormulaWeave.Word.EditorPaneControl').GUID -ne [guid]'00ACF476-49C7-482B-8CB2-5B971C928A48' -or
        $asm.GetType('FormulaWeave.Word.EditorPaneControl').GetCustomAttributes([Runtime.InteropServices.ProgIdAttribute], $false)[0].Value -cne 'FormulaWeave.EditorPane' -or
        $asm.GetType('FormulaWeave.Word.ICustomTaskPaneConsumer').GUID -ne [guid]'000C033E-0000-0000-C000-000000000046' -or
        $asm.GetType('FormulaWeave.Word.ICTPFactory').GUID -ne [guid]'000C033D-0000-0000-C000-000000000046' -or $asm.GetType('FormulaWeave.Word.AddIn').GUID -ne [guid]'055B0F36-1EF3-4158-810B-11EBECE63B25' -or
        $asm.GetType('FormulaWeave.Word.AddIn').GetCustomAttributes([Runtime.InteropServices.ProgIdAttribute], $false)[0].Value -cne 'FormulaWeave.WordAddin') {
        throw "Изменилась регистрация COM в $file."
    }
    foreach ($type in $types | Sort-Object FullName) {
        # Roslyn adds BeforeFieldInit to interfaces with no static initializer.
        $flags = $type.Attributes
        if ($type.IsInterface -and !$type.TypeInitializer) {
            $flags = $flags -band (-bnot [Reflection.TypeAttributes]::BeforeFieldInit)
        }
        "$($type.FullName) $flags"
        $type.GetInterfaces() | ForEach-Object FullName
        $type.GetCustomAttributesData() | ForEach-Object ToString | Sort-Object
        # The method order matters for dual interfaces. Preserve parameter positions,
        # including the return value, and compare DispId and marshaling attributes.
        foreach ($method in $type.GetMethods('Public,Instance,Static,DeclaredOnly')) {
            "$method $($method.Attributes)"
            $method.GetCustomAttributesData() | ForEach-Object ToString | Sort-Object
            foreach ($param in @($method.ReturnParameter) + $method.GetParameters()) {
                "$($param.Position) $($param.Attributes)"
                $param.GetCustomAttributesData() | ForEach-Object ToString | Sort-Object
            }
        }
    }
}

$old = Get-Contract $legacy Release
$new = Get-Contract $Package Release
Get-Contract $diagnostic Diagnostics | Out-Null
if (Compare-Object $old $new -SyncWindow 0 -CaseSensitive) { throw 'Интерфейсы, ссылки или ресурсы DLL различаются.' }
$files = Get-PackageFiles $Package
if (Compare-Object (Get-PackageFiles $legacy) $files -CaseSensitive) { throw 'Изменились файлы комплекта.' }
foreach ($path in $legacy, $Package) {
    $file = Get-Item -LiteralPath (Join-Path $path $dll)
    Write-Host "$($file.FullName) · $($file.Length) · SHA-256 $((Get-FileHash -LiteralPath $file.FullName).Hash)"
}
Write-Host "OK. COM, ссылки и модуль обмена совпадают. Остальные файлы проверены по SHA-256 ($($files.Count))."

# Feed progressively populated, isolated caches to the actual entry point.
# An offline build must reject a missing or altered archive before compiling.
$probe = Join-Path $PSScriptRoot ('.local\probe-' + [Guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $probe)
$retryName = Split-Path -Leaf $probe
$retryOutput = Join-Path $word "dist\$retryName"
function Assert-ArchiveRejected([string] $Reason) {
    try { & $build -NativeOnly -Offline -CacheDir $probe -Name $retryName | Out-Null }
    catch {
        if (!$_.Exception.Message.Contains($Reason)) { throw }
        if (Test-Path -LiteralPath $retryOutput) { throw "После отказа остался каталог $retryOutput." }
        return
    }
    throw "Сборка не отклонила кэш. $Reason"
}
$archives = @(
    'microsoft.netframework.referenceassemblies.net48.1.0.3.nupkg',
    'microsoft.net.compilers.toolset.4.14.0.nupkg',
    'microsoft.web.webview2.1.0.3650.58.nupkg'
)
foreach ($name in $archives) {
    Assert-ArchiveRejected "Нет проверенного пакета $name"
    $path = Join-Path $probe $name
    [IO.File]::WriteAllText($path, 'invalid')
    Assert-ArchiveRejected 'SHA-256'
    [IO.File]::Copy((Join-Path $CacheDir $name), $path, $true)
}
$retry = & $build -NativeOnly -Offline -CacheDir $probe -Name $retryName
if ($retry -ne $retryOutput -or !(Test-Path -LiteralPath (Join-Path $retryOutput $dll) -PathType Leaf)) {
    throw 'Не удалось повторить сборку с прежним именем после восстановления кэша.'
}
foreach ($name in $archives) { [IO.File]::Delete((Join-Path $probe $name)) }
[IO.Directory]::Delete($probe)
Write-Host 'OK. Шесть отказов без частичных результатов. После восстановления кэша сборка с тем же именем прошла.'
if ($PassThru) { $retry }
