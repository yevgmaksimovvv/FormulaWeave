[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory, Position = 0)]
    [ValidateSet('Install', 'Uninstall', 'Status')]
    [string] $Action
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (![Environment]::Is64BitOperatingSystem -or ![Environment]::Is64BitProcess) {
    throw 'Откройте 64-разрядный PowerShell в Windows.'
}
$id = '{055B0F36-1EF3-4158-810B-11EBECE63B25}'
$progId = 'FormulaWeave.WordAddin'
$prog = "Software\Classes\$progId"
$cls = "Software\Classes\CLSID\$id"
$addin = "Software\Microsoft\Office\Word\Addins\$progId"
$server = "$cls\InprocServer32"
$dll = Join-Path $PSScriptRoot 'FormulaWeave.Word.dll'
$uri = ([Uri]::new($dll)).AbsoluteUri
$name = 'FormulaWeave'
$identity = [ordered]@{
    'Class' = 'FormulaWeave.Word.AddIn'
    'Assembly' = 'FormulaWeave.Word, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null'
    'RuntimeVersion' = 'v4.0.30319'
    'CodeBase' = $uri
}
$marker = 'FormulaWeavePackage'
$paneId = '{00ACF476-49C7-482B-8CB2-5B971C928A48}'
$paneProgId = 'FormulaWeave.EditorPane'
$paneProg = "Software\Classes\$paneProgId"
$paneCls = "Software\Classes\CLSID\$paneId"
$paneServer = "$paneCls\InprocServer32"
$paneIdentity = [ordered]@{} + $identity
$paneIdentity['Class'] = 'FormulaWeave.Word.EditorPaneControl'
$keys = [ordered]@{
    $prog = [ordered]@{ $marker = $uri; FormulaWeavePane = $paneId; '' = $name }
    "$prog\CLSID" = [ordered]@{ '' = $id }
    $cls = [ordered]@{ $marker = $uri; '' = $name }
    "$cls\ProgID" = [ordered]@{ '' = $progId }
    $server = ([ordered]@{ '' = 'mscoree.dll'; 'ThreadingModel' = 'Both' } + $identity)
    "$server\1.0.0.0" = $identity
    $paneProg = [ordered]@{ $marker = $uri; '' = $paneProgId }
    "$paneProg\CLSID" = [ordered]@{ '' = $paneId }
    $paneCls = [ordered]@{ $marker = $uri; '' = $paneProgId }
    "$paneCls\ProgID" = [ordered]@{ '' = $paneProgId }
    $paneServer = ([ordered]@{ '' = 'mscoree.dll'; ThreadingModel = 'Both' } + $paneIdentity)
    "$paneServer\1.0.0.0" = $paneIdentity
    "$paneCls\Control" = [ordered]@{}
    $addin = [ordered]@{
        $marker = $uri
        'FriendlyName' = $name
        'Description' = 'Редактор формул FormulaWeave'
        'LoadBehavior' = 3
    }
}

# Check every existing product key before making any change. Never delete
# recursively and never rewrite Office policy, trust or resiliency settings.
function Test-PackageKey([string] $Path) {
    $key = $base.OpenSubKey($Path, $false)
    if ($null -eq $key) { return $false }
    try {
        $values = $keys[$Path]
        if ($key.ValueCount -ne $values.Count) {
            throw "Неполная или старая регистрация HKCU\$Path. Удалите её исходной сборкой."
        }
        if ($values.Contains($marker) -and $key.GetValue($marker) -ne $uri) {
            throw "В HKCU\$Path уже есть другая регистрация. Изменения не внесены."
        }
        foreach ($child in $key.GetSubKeyNames()) {
            if (!$keys.Contains("$Path\$child")) { throw "Незнакомый подраздел HKCU\$Path\$child." }
        }
        foreach ($entry in $key.GetValueNames()) {
            if (!$values.Contains($entry)) { throw "Незнакомое значение в HKCU\$Path." }
            $kind = if ($entry -eq 'LoadBehavior') { 'DWord' } else { 'String' }
            if ($key.GetValueKind($entry).ToString() -cne $kind -or
                ($entry -ne 'LoadBehavior' -and $key.GetValue($entry) -cne $values[$entry])) {
                throw "Значение в HKCU\$Path отличается от этой сборки."
            }
        }
        if ($Path -eq $addin) { Write-Host "Word LoadBehavior = $($key.GetValue('LoadBehavior'))" }
        return $true
    } finally { $key.Dispose() }
}

function Remove-PackageKeys([string[]] $Paths) {
    for ($i = $Paths.Length - 1; $i -ge 0; $i--) {
        $base.DeleteSubKey($Paths[$i], $false)
    }
}

$base = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
    [Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryView]::Registry64)
try {
    $found = @($keys.Keys | Where-Object { Test-PackageKey $_ })
    if ($Action -eq 'Status') {
        Write-Host "Разделов этой сборки в HKCU: $($found.Count) из $($keys.Count)."
        return
    }
    if ($Action -eq 'Uninstall' -and $found.Count -and $found.Count -ne $keys.Count) {
        throw 'Регистрация неполна. Удаление отменено.'
    }
    if ($Action -eq 'Install') {
        $machine = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
            [Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry64)
        try {
            foreach ($path in $prog,$cls,$paneProg,$paneCls,$addin) {
                $existing = $machine.OpenSubKey($path, $false)
                if ($null -ne $existing) {
                    $existing.Dispose()
                    throw "Занят раздел HKLM\$path."
                }
            }
        } finally { $machine.Dispose() }
        if ($found.Count -ne 0) { throw 'Эта сборка уже зарегистрирована полностью или частично. Проверьте Status.' }
        foreach ($required in 'FormulaWeave.Word.dll','WebView2Loader.dll','Microsoft.Web.WebView2.Core.dll',
                'Microsoft.Web.WebView2.WinForms.dll','web\index.html') {
            if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $required) -PathType Leaf)) {
                throw "В сборке отсутствует файл $required."
            }
        }
        if ([Reflection.AssemblyName]::GetAssemblyName($dll).FullName -ne $identity.Assembly) {
            throw 'Не совпадает версия сборки FormulaWeave.Word.'
        }
    }
    if ($Action -eq 'Uninstall' -and $found.Count -eq 0) {
        Write-Host 'Эта сборка не зарегистрирована.'
        return
    }
    if (Get-Process -Name WINWORD -ErrorAction SilentlyContinue) {
        throw 'Сохраните документы и полностью закройте Word перед изменением регистрации.'
    }
    if (!$PSCmdlet.ShouldProcess("HKCU, $progId", $Action)) { return }
    if ($Action -eq 'Uninstall') {
        foreach ($path in $found) {
            if (!(Test-PackageKey $path)) { throw "Изменилась регистрация $path." }
        }
        Remove-PackageKeys $found
        Write-Host 'Регистрация FormulaWeave удалена. Файлы сборки и профиль редактора сохранены.'
        return
    }
    if (!('FormulaWeave.SetupExclusiveKey' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
using System.Runtime.InteropServices;
namespace FormulaWeave {
    public static class SetupExclusiveKey {
        [DllImport("advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
        static extern int RegCreateKeyExW(SafeRegistryHandle parent, string path, uint reserved,
            IntPtr name, uint options, int access, IntPtr security, out SafeRegistryHandle key, out uint disposition);
        public static RegistryKey Create(RegistryKey parent, string path) {
            SafeRegistryHandle handle;
            uint disposition;
            int error = RegCreateKeyExW(parent.Handle, path, 0, IntPtr.Zero, 0, 0x2011f,
                IntPtr.Zero, out handle, out disposition);
            if (error != 0) throw new System.ComponentModel.Win32Exception(error);
            if (disposition != 1) {
                handle.Dispose();
                throw new InvalidOperationException("Occupied HKCU key " + path);
            }
            return RegistryKey.FromHandle(handle, RegistryView.Registry64);
        }
    }
}
'@
    }
    $created = @()
    try {
        foreach ($entry in $keys.GetEnumerator()) {
            $key = [FormulaWeave.SetupExclusiveKey]::Create($base, $entry.Key)
            $written = [ordered]@{}
            $created += $entry.Key
            try {
                foreach ($pair in $entry.Value.GetEnumerator()) {
                    $key.SetValue($pair.Key, $pair.Value)
                    $written[$pair.Key] = $pair.Value
                }
            } catch {
                $keys[$entry.Key] = $written
                throw
            } finally { $key.Dispose() }
        }
    } catch {
        foreach ($path in $created) {
            if (!(Test-PackageKey $path)) { throw "Изменился раздел $path. Откат прерван." }
        }
        Remove-PackageKeys $created
        throw
    }
    Write-Host 'FormulaWeave зарегистрирована для текущего пользователя. Откройте документ в Word.'
} finally { $base.Dispose() }
