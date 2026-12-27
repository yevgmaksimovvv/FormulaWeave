[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory, Position = 0)][ValidateSet('Install','Status','Uninstall')][string] $Action)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (![Environment]::Is64BitProcess) { throw 'Requires Windows PowerShell x64.' }

$prog = 'FormulaWeave.PaneProof'
$dll = Join-Path $PSScriptRoot "$prog.dll"
$uri = ([Uri]::new($dll)).AbsoluteUri
$assembly = "$prog, Version=1.0.0.0, Culture=neutral, PublicKeyToken=null"
$marker = 'FormulaWeavePaneProofPackage'
$keys = [ordered]@{}
function Add-ProofClass([string] $Name, [string] $Class, [string] $Id) {
    $cls = "Software\Classes\CLSID\$Id"
    $key = "Software\Classes\$Name"
    $server = "$cls\InprocServer32"
    $managed = [ordered]@{
        Class = "FormulaWeave.Word.$Class"
        Assembly = $assembly
        RuntimeVersion = 'v4.0.30319'
        CodeBase = $uri
    }
    $keys[$key] = [ordered]@{ $marker = $uri; '' = $Name }
    $keys["$key\CLSID"] = [ordered]@{ '' = $Id }
    $keys[$cls] = [ordered]@{ $marker = $uri; '' = $Name }
    $keys["$cls\ProgID"] = [ordered]@{ '' = $Name }
    $keys[$server] = [ordered]@{ '' = 'mscoree.dll'; ThreadingModel = 'Both' } + $managed
    $keys["$server\1.0.0.0"] = $managed
    if ($Class -eq 'PaneControl') { $keys["$cls\Control"] = [ordered]@{} }
}

Add-ProofClass 'FormulaWeave.PaneControl' 'PaneControl' '{589A5C7A-2C78-4BA8-84C6-90B072C193A5}'
Add-ProofClass $prog 'PaneAddIn' '{76762AEA-FC92-4A0B-827D-9C53C36E32BE}'
$addin = "Software\Microsoft\Office\Word\Addins\$prog"
$keys[$addin] = [ordered]@{ $marker = $uri; FriendlyName = 'FormulaWeave #135'; LoadBehavior = 3 }

function Remove-ProofKeys([string[]] $Paths) {
    for ($i = $Paths.Length - 1; $i -ge 0; $i--) { $base.DeleteSubKey($Paths[$i], $false) }
}

$base = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
    [Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryView]::Registry64)
try {
    $found = @()
    foreach ($path in $keys.Keys) {
        $key = $base.OpenSubKey($path, $false)
        if (!$key) { continue }
        try {
            $expected = $keys[$path]
            if ($expected.Contains($marker) -and $key.GetValue($marker) -ne $uri) { throw "Foreign key HKCU\$path" }
            foreach ($child in $key.GetSubKeyNames()) {
                if (!$keys.Contains("$path\$child")) { throw "Unknown child of HKCU\$path" }
            }
            foreach ($value in $key.GetValueNames()) {
                if (!$expected.Contains($value) -or ($value -ne 'LoadBehavior' -and
                    $key.GetValue($value) -ne $expected[$value])) { throw "Unexpected value in HKCU\$path" }
            }
            if ($path -eq $addin) { Write-Host "LoadBehavior = $($key.GetValue('LoadBehavior'))" }
            $found += $path
        } finally { $key.Dispose() }
    }
    if ($Action -eq 'Status') { Write-Host "$prog HKCU keys $($found.Count)/$($keys.Count)"; return }
    if (Get-Process -Name WINWORD -ErrorAction SilentlyContinue) { throw 'Close Word first.' }
    if ($Action -eq 'Install') {
        if ($found.Count) { throw 'Existing registration. Check Status.' }
        foreach ($file in "$prog.dll",'WebView2Loader.dll','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll') {
            if (!(Test-Path -LiteralPath (Join-Path $PSScriptRoot $file) -PathType Leaf)) { throw "Missing $file" }
        }
        if ([Reflection.AssemblyName]::GetAssemblyName($dll).FullName -ne $assembly) { throw 'Unexpected assembly' }
    }
    if (!$PSCmdlet.ShouldProcess("HKCU $prog and FormulaWeave.PaneControl", $Action)) { return }
    if ($Action -eq 'Uninstall') { Remove-ProofKeys $found; return }
    $created = @()
    try {
        foreach ($entry in $keys.GetEnumerator()) {
            $key = $base.CreateSubKey($entry.Key)
            $created += $entry.Key
            try {
                foreach ($pair in $entry.Value.GetEnumerator()) { $key.SetValue($pair.Key, $pair.Value) }
            } finally { $key.Dispose() }
        }
    } catch { Remove-ProofKeys $created; throw }
} finally { $base.Dispose() }
