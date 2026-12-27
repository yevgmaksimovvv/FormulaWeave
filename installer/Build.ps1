#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $WordRoot,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-fA-F]{64}\z')] [string] $WordSha256,
    [Parameter(Mandatory)] [ValidatePattern('\A(?:0|[1-9][0-9]{0,3})(?:\.(?:0|[1-9][0-9]{0,3})){2}\z')] [string] $Version,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-f]{40}\z')] [string] $Revision,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-fA-F]{64}\z')] [string] $EditorSha256,
    [string] $OutDir,
    [string] $CacheDir = (Join-Path $PSScriptRoot '..\word\.cache'),
    [switch] $Offline,
    [switch] $LegacyCompiler,
    [switch] $PassInventory
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess) { throw 'Нужен PowerShell 7 x64 в Windows.' }
. (Join-Path $PSScriptRoot 'Packaging.ps1')

# Word host approved separately. WebView2 SDK 1.0.3650.58, editor notices
# produced by the pinned npm packages and the KaTeX WOFF2 name tables.
$pins = [ordered] @{
    'FormulaWeave.Word.dll' = $WordSha256
    'web/app.js' = $EditorSha256
    'web/licenses/fflate.txt' = '0A1DF3A083D0C010560AA342E87959C8C1070E6FD54545741F083F22D0C8B551'
    'Microsoft.Web.WebView2.Core.dll' = '2B999D1775004E98B32F281F4518F3952DF650970748527EF5B54FA9979D6C9C'
    'Microsoft.Web.WebView2.WinForms.dll' = 'BBC50575B6A191FD433DF854227921937F256E91A81B47C697D95EA8ED027FF6'
    'WebView2Loader.dll' = '8427B1FC58EC707813E5C0A51EB5D69397BB333250A7B891BE4D3B123F1E0F1C'
    'WebView2-LICENSE.txt' = '0AF8F1B807512AAE39C2AC1AA4D0CAE65CABECB6FD554B8439A5162A0D6ECA55'
    'WebView2-NOTICE.txt' = '106423785C5B7EBA0A8E61D1837F2132E9C828E20AD530F565D981C1DF60DD90'
    'web/licenses/Golos-OFL-1.1.txt' = 'FF532F9E8789F09A9FDFFC3C0954EEDFB0A48BE77B2E2EB90F5F82E4F347F50C'
    'web/licenses/MathLive.txt' = '3CAEBD18611959CA725AB976A004D408017EB1D7093D6C9B9B09C5A4790EAFF8'
    'web/licenses/xmldom.txt' = '4DA724FC305D81606B245B324D4D2586916B9D248B23D82183DF753ACE0FDF71'
    'web/licenses/KaTeX.txt' = '397F34497429888D3458FA8EA218B2D465CCC5C61DA78B3B8CCFAA5BE51BE05D'
}
$WordRoot = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($WordRoot)
if (!$OutDir) { $OutDir = Join-Path $PSScriptRoot "dist\$Version-$($Revision.Substring(0, 10))" }
$OutDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutDir)
$files = Get-PayloadFiles $WordRoot $pins
$fonts = foreach ($name in ($files.Keys | Where-Object { $_.EndsWith('.woff2') } |
        Sort-Object -Property { [IO.Path]::GetFileName($_) } -Culture en-US -CaseSensitive)) {
    [IO.Path]::GetFileName($name) + ' ' + (Get-BytesHash $files[$name])
}
$digest = Get-BytesHash ([Text.Encoding]::UTF8.GetBytes(($fonts -join [char] 10)))
if ($digest -cne 'C014431D2030C416E8FACEDE074A463C2609A9AE845BA7FB4C10CC12E0C90835') {
    throw 'Изменился проверенный набор шрифтов Golos и KaTeX.'
}
# Freeze both variants against the same source receipt. Only take names
# already checked by the payload allowlist. Never follow paths from JSON.
$root = Split-Path -Parent $PSScriptRoot
$site = Join-Path $root 'dist'
Assert-PlainPath $site
$json = & node (Join-Path $root 'scripts\check-build.mjs') (Join-Path $WordRoot 'web') 2>&1
if ($LASTEXITCODE -ne 0) { throw "Соберите обе версии редактора командой npm run build. $json" }
$receipt = $json | ConvertFrom-Json -AsHashtable
Assert-ReleaseHost $files['FormulaWeave.Word.dll'] $receipt.exchange
$web = $receipt.files
$browserFiles = [ordered] @{}
foreach ($name in $files.Keys) {
    if (!$name.StartsWith('web/')) { continue }
    $relative = $name.Substring(4)
    $data = [IO.File]::ReadAllBytes((Join-Path $site $relative))
    if ((Get-BytesHash $data) -ne $web.browser[$relative] -or
        (Get-BytesHash $files[$name]) -ne $web.word[$relative]) {
        throw "Изменился файл редактора $relative."
    }
    $browserFiles.Add($relative, $data)
}
New-FormulaBundle $files $OutDir $Version $Revision.ToLowerInvariant() $browserFiles -CacheDir $CacheDir -Offline:$Offline -LegacyCompiler:$LegacyCompiler -PassInventory:$PassInventory
