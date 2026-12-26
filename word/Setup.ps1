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
$keys = [ordered]@{
    $prog = [ordered]@{ $marker = $uri; '' = $name }
    "$prog\CLSID" = [ordered]@{ '' = $id }
    $cls = [ordered]@{ $marker = $uri; '' = $name }
    "$cls\ProgID" = [ordered]@{ '' = $progId }
    $server = ([ordered]@{ '' = 'mscoree.dll'; 'ThreadingModel' = 'Both' } + $identity)
    "$server\1.0.0.0" = $identity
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
        if ($values.Contains($marker) -and $key.GetValue($marker) -ne $uri) {
            throw "В HKCU\$Path уже есть другая регистрация. Изменения не внесены."
        }
        foreach ($child in $key.GetSubKeyNames()) {
            if (!$keys.Contains("$Path\$child")) { throw "Незнакомый подраздел HKCU\$Path\$child." }
        }
        foreach ($entry in $key.GetValueNames()) {
            if (!$values.Contains($entry)) { throw "Незнакомое значение в HKCU\$Path." }
            if ($entry -ne 'LoadBehavior' -and $key.GetValue($entry) -ne $values[$entry]) {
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
    if ($Action -eq 'Install') {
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
        Remove-PackageKeys $found
        Write-Host 'Регистрация FormulaWeave удалена. Файлы сборки и профиль редактора сохранены.'
        return
    }
    $created = @()
    try {
        foreach ($entry in $keys.GetEnumerator()) {
            $key = $base.CreateSubKey($entry.Key)
            $created += $entry.Key
            try {
                foreach ($pair in $entry.Value.GetEnumerator()) {
                    $key.SetValue($pair.Key, $pair.Value)
                }
            } finally { $key.Dispose() }
        }
    } catch {
        Remove-PackageKeys $created
        throw
    }
    Write-Host 'FormulaWeave зарегистрирована для текущего пользователя. Откройте документ в Word.'
} finally { $base.Dispose() }
