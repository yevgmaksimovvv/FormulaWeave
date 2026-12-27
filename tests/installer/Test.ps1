#requires -Version 7.4
[CmdletBinding()]
param(
    [string] $CacheDir = (Join-Path $PSScriptRoot '..\..\word\.cache'),
    [switch] $Offline
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess) { throw 'Run this synthetic suite with pwsh x64 on Windows.' }
$installer = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\installer'))
$CacheDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($CacheDir)
. (Join-Path $installer 'Packaging.ps1')

function Assert-Rejection([scriptblock] $Action, [string] $Expected) {
    try { & $Action | Out-Null }
    catch {
        if (!$_.Exception.Message.Contains($Expected)) { throw }
        return
    }
    throw "Expected refusal containing $Expected."
}

function Test-ProcessExit([string] $Executable, [string] $Argument, [int] $Code) {
    if ($Argument -cnotin '--verify', '--invalid') { throw 'Unexpected test command.' }
    $process = Start-Process -FilePath $Executable -ArgumentList $Argument -PassThru -Wait -WindowStyle Hidden
    if ($process.ExitCode -ne $Code) { throw "Received code $($process.ExitCode) for $Argument, expected $Code." }
}

function Test-MetadataRefusals([hashtable] $Options) {
    $folder = $Options.Folder
    $bundle = Get-Content -LiteralPath (Join-Path $folder 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable
    $name = 'FormulaWeave-0.1.0-Setup-x64.exe'
    $zip = 'FormulaWeave-Portable-0.1.0.zip'
    $markers = @{
        FileVersion = '0.1.0.0'
        InformationalVersion = "0.1.0+$($Options.Revision)"
        Catalog = $bundle.catalogSHA256
    }
    foreach ($key in $markers.Keys) {
        $image = [IO.File]::ReadAllBytes((Join-Path $folder $name))
        $text = [Text.Encoding]::ASCII.GetString($image)
        $offset = $text.IndexOf($markers[$key], [StringComparison]::Ordinal)
        if ($offset -lt 0 -or $offset -ne $text.LastIndexOf($markers[$key], [StringComparison]::Ordinal)) {
            throw "Expected a unique $key in the synthetic installer."
        }
        $image[$offset] = if ($image[$offset] -eq [byte][char]'0') { [byte][char]'1' } else { [byte][char]'0' }

        # Refresh outer checksums so both readers must detect the metadata mismatch.
        $probe = $Options.Clone()
        $probe.Folder = "$folder-$key"
        [void] (New-Item -ItemType Directory -Path $probe.Folder)
        $exe = Join-Path $probe.Folder $name
        [IO.File]::WriteAllBytes($exe, $image)
        Copy-Item -LiteralPath (Join-Path $folder $zip) -Destination $probe.Folder
        $bundle.artifacts[$name] = Get-BytesHash $image
        $bundle | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $probe.Folder 'manifest.json')
        $sums = foreach ($file in $name, $zip, 'manifest.json') {
            "$((Get-FileHash -LiteralPath (Join-Path $probe.Folder $file)).Hash)  $file"
        }
        $sums | Set-Content -LiteralPath (Join-Path $probe.Folder 'SHA256SUMS.txt')
        Test-ProcessExit $exe '--verify' 3
        $reason = if ($key -eq 'Catalog') { 'Контрольная сумма встроенной описи' } else { 'Неверная версия, ревизия' }
        Assert-Rejection { & $verifier @probe } $reason
    }
}

$work = Join-Path $PSScriptRoot ('.local\' + [Guid]::NewGuid().ToString('N').Substring(0, 12))
Assert-PlainPath $work
$source = Join-Path $work 'Сборка 1'
$destination = Join-Path $work 'Пакет 1'
[void] [IO.Directory]::CreateDirectory((Join-Path $source 'web\fonts'))
[void] [IO.Directory]::CreateDirectory((Join-Path $source 'web\licenses'))
$synthetic = Join-Path $work 'Synthetic.cs'
@"
using System.Diagnostics;
using System.Reflection;
[assembly: AssemblyVersion("1.0.0.0")]
#if TRACE_HOST && !RELEASE
[assembly: AssemblyConfiguration("Diagnostics")]
#elif RELEASE
[assembly: AssemblyConfiguration("Release")]
#endif
namespace FormulaWeave.Word {
    static class HostTrace {
        [Conditional("TRACE_HOST")] internal static void Record() { }
    }
    public static class Sample {
        public static void Diagnostic() { HostTrace.Record(); }
    }
}
"@ | Set-Content -LiteralPath $synthetic -Encoding utf8NoBOM

$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$word = Join-Path $source 'FormulaWeave.Word.dll'
$exchange = Join-Path $work 'exchange.js'
[IO.File]::WriteAllText($exchange, 'void 0;')
$exchangeHash = (Get-FileHash -LiteralPath $exchange).Hash
$embedded = "/resource:$exchange,FormulaWeave.Word.Exchange.js"
foreach ($mode in 'TRACE_HOST', 'TRACE_HOST,RELEASE', 'UNMARKED', 'RELEASE,NATIVE',
    'RELEASE,WRONG', 'RELEASE,EXTRA', 'RELEASE,LINKED', 'RELEASE') {
    $resources = @(switch ($mode) {
        'RELEASE,NATIVE' { }
        'RELEASE,WRONG' { "/resource:$exchange,Other.js" }
        'RELEASE,EXTRA' { $embedded; "/resource:$synthetic,Other.js" }
        'RELEASE,LINKED' { "/linkresource:$exchange,FormulaWeave.Word.Exchange.js" }
        default { $embedded }
    })
    & $compiler /nologo /target:library /platform:x64 /langversion:5 "/define:$mode" "/out:$word" @resources $synthetic
    if ($LASTEXITCODE -ne 0) { throw 'Failed to build synthetic host.' }
    $bytes = [IO.File]::ReadAllBytes($word)
    $checkHost = { Assert-ReleaseHost $bytes $exchangeHash }
    if ($mode.StartsWith('TRACE_HOST')) { Assert-Rejection $checkHost 'диагностическую' }
    elseif ($mode -eq 'UNMARKED') { Assert-Rejection $checkHost 'Release' }
    elseif ($mode -eq 'RELEASE') {
        & $checkHost
        $otherHash = Get-BytesHash ([Text.Encoding]::UTF8.GetBytes('void 1;'))
        Assert-Rejection { Assert-ReleaseHost $bytes $otherHash } 'не совпадает'
    }
    else { Assert-Rejection $checkHost 'FormulaWeave.Word.Exchange.js' }
}

$pins = [ordered] @{ 'FormulaWeave.Word.dll' = Get-BytesHash $bytes }
foreach ($name in 'WebView2Loader.dll', 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll',
    'WebView2-LICENSE.txt', 'WebView2-NOTICE.txt') {
    $data = [Text.Encoding]::UTF8.GetBytes("synthetic $name")
    [IO.File]::WriteAllBytes((Join-Path $source $name), $data)
    $pins[$name] = Get-BytesHash $data
}
foreach ($name in 'index.html', 'app.js', 'app.css', 'mathlive-fonts.css', 'golos-cyrillic.woff2',
    'golos-latin.woff2', 'licenses/MathLive.txt', 'licenses/Golos-OFL-1.1.txt', 'licenses/xmldom.txt', 'licenses/fflate.txt') {
    [IO.File]::WriteAllText((Join-Path $source "web\$name"), "synthetic $name")
}
$fonts = foreach ($i in 1..20) {
    $name = "KaTeX_Test$i.woff2"
    [IO.File]::WriteAllText((Join-Path $source "web\fonts\$name"), "synthetic $name")
    $name
}
Assert-Rejection { Get-PayloadFiles $source $pins } 'KaTeX.txt'
[IO.File]::WriteAllLines((Join-Path $source 'web\licenses\KaTeX.txt'), [string[]] $fonts)
[IO.File]::WriteAllText((Join-Path $source 'Setup.ps1'), 'synthetic developer file')
$extra = Join-Path $source 'web\private-data.txt'
[IO.File]::WriteAllText($extra, 'exclude this synthetic file')
Assert-Rejection { Get-PayloadFiles $source $pins } 'Неожиданный файл'
[IO.File]::Delete($extra)
$revision = 'b' * 40
$options = @{
    WordRoot = $source
    WordSha256 = $pins['FormulaWeave.Word.dll']
    EditorSha256 = (Get-FileHash -LiteralPath (Join-Path $source 'web\app.js')).Hash
    Version = '0.1.0'
    Revision = $revision
    OutDir = $destination
}
$build = Join-Path $installer 'Build.ps1'
Assert-Rejection { & $build @options } 'fflate.txt'
$license = Join-Path $source 'web\licenses\fflate.txt'
$bytes = [IO.File]::ReadAllBytes($license)
[IO.File]::Delete($license)
Assert-Rejection { & $build @options } 'fflate.txt'
Assert-Rejection { Get-PayloadFiles $source $pins } 'fflate.txt'
Assert-Rejection { New-FormulaBundle @{} $destination '0.1.0' $revision } 'fflate.txt'
if (Test-Path -LiteralPath $destination) { throw 'Output created for missing notice.' }
[IO.File]::WriteAllBytes($license, $bytes)
$options.EditorSha256 = '0' * 64
Assert-Rejection { & $build @options } 'web/app.js'
$options.WordSha256 = '0' * 64
Assert-Rejection { & $build @options } 'FormulaWeave.Word.dll'

$files = Get-PayloadFiles $source $pins
if ($files.Contains('Setup.ps1')) { throw 'Developer tool included in distribution.' }
$browser = @{}
foreach ($name in $files.Keys) {
    if ($name.StartsWith('web/')) { $browser[$name.Substring(4)] = $files[$name] }
}
Assert-Rejection { New-FormulaBundle $files $destination '0.1.0' $revision $browser } 'app.js'
$browser['app.js'] = [Text.Encoding]::UTF8.GetBytes('synthetic browser entry')
Assert-Rejection { New-FormulaBundle $files $destination '0.1.0' $revision $browser -CacheDir $destination -Offline } 'разные каталоги'
$emptyCache = Join-Path $work 'empty-cache'
Assert-Rejection { New-FormulaBundle $files $destination '0.1.0' $revision $browser -CacheDir $emptyCache -Offline } 'Нет проверенного пакета'
if (Test-Path -LiteralPath $destination) { throw 'Output created after failed restore.' }
New-FormulaBundle $files $destination '0.1.0' $revision $browser -CacheDir $CacheDir -Offline:$Offline | Out-Null
Assert-Rejection { New-FormulaBundle $files $destination '0.1.0' $revision } 'новый выходной каталог'
$manifest = Get-Content -LiteralPath (Join-Path $destination 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable
if ($manifest.revision -cne $revision -or $manifest.files.Count -ne $files.Count -or $manifest.signed -or
    $manifest.components.fflate -ne '0.8.4' -or $manifest.files['web/licenses/fflate.txt'] -ne (Get-BytesHash $bytes)) {
    throw 'Manifest mismatch.'
}
$check = @{
    Folder = $destination
    RequireNet48 = $true
    Revision = $revision
    WordSha256 = $pins['FormulaWeave.Word.dll']
    EditorSha256 = Get-BytesHash $files['web/app.js']
}
$verifier = Join-Path $PSScriptRoot 'CheckBundle.ps1'
& $verifier @check
Test-MetadataRefusals $check
$check.Revision = 'a' * 40
Assert-Rejection { & $verifier @check } 'Ревизия'

# Keep the previous compiler usable without downloading tools. The portable
# archive must not depend on which compiler generated the two Windows programs.
$legacy = Join-Path $work 'legacy'
$legacyFiles = Get-PayloadFiles $source $pins
New-FormulaBundle $legacyFiles $legacy '0.1.0' $revision $browser -CacheDir $emptyCache -Offline -LegacyCompiler | Out-Null
$check.Folder = $legacy
$check.Revision = $revision
Assert-Rejection { & $verifier @check } 'целевая платформа'
$check.RequireNet48 = $false
& $verifier @check
Test-MetadataRefusals $check
$zip = 'FormulaWeave-Portable-0.1.0.zip'
if ((Get-FileHash -LiteralPath (Join-Path $legacy $zip)).Hash -cne $manifest.artifacts[$zip]) {
    throw 'Changing the installer compiler changed the portable ZIP.'
}
Test-ProcessExit (Join-Path $legacy 'FormulaWeave-0.1.0-Setup-x64.exe') '--invalid' 64

$setup = Join-Path $destination 'FormulaWeave-0.1.0-Setup-x64.exe'
Test-ProcessExit $setup '--verify' 0
Test-ProcessExit $setup '--invalid' 64
$image = [IO.File]::ReadAllBytes($setup)
$marker = [Text.Encoding]::ASCII.GetString($image).IndexOf('FormulaWeave/1' + [char] 10, [StringComparison]::Ordinal)
if ($marker -lt 0) { throw 'No catalog in package.' }
$image[$marker] = 90
$corrupt = Join-Path $work 'corrupt.exe'
[IO.File]::WriteAllBytes($corrupt, $image)
Test-ProcessExit $corrupt '--verify' 3

$tests = Join-Path $work 'Tests.exe'
$testRoot = Join-Path $installer '.local'
$buildDir = New-WindowsBuildDirectory $testRoot
try {
    Expand-BuildTools $buildDir
    Invoke-WindowsProject (Get-WindowsMSBuild) (Join-Path $PSScriptRoot 'Scenarios.csproj') $buildDir @('/p:Configuration=Release')
    [IO.File]::Copy((Join-Path $buildDir 'bin\Tests.exe'), $tests)
}
finally { Remove-WindowsBuildDirectory $testRoot $buildDir }
$junction = Join-Path $work 'junction'
[void] (New-Item -ItemType Junction -Path $junction -Target $source)
try {
    Assert-Rejection { Get-PayloadFiles $junction $pins } 'Ссылки'
    & $tests $work
    if ($LASTEXITCODE -ne 0) { throw 'Installer scenarios failed.' }
}
finally { [IO.Directory]::Delete($junction, $false) }
Write-Host "Synthetic artifacts and previews in $work"
