#requires -Version 7.4
[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess) { throw 'Run this synthetic suite with pwsh x64 on Windows.' }
$installer = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\installer'))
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
foreach ($mode in 'TRACE_HOST', 'RELEASE') {
    & $compiler /nologo /target:library /platform:x64 /langversion:5 "/define:$mode" "/out:$word" $synthetic
    if ($LASTEXITCODE -ne 0) { throw 'Failed to build synthetic host.' }
    $bytes = [IO.File]::ReadAllBytes($word)
    if ($mode -eq 'TRACE_HOST') { Assert-Rejection { Assert-ReleaseHost $bytes } 'диагностическую' }
    else { Assert-ReleaseHost $bytes }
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
Assert-Rejection {
    & (Join-Path $installer 'Build.ps1') -WordRoot $source -WordSha256 $pins['FormulaWeave.Word.dll'] -Version 0.1.0 -Revision $revision -OutDir $destination
} 'SHA-256'

$files = Get-PayloadFiles $source $pins
if ($files.Contains('Setup.ps1')) { throw 'Developer tool included in distribution.' }
New-FormulaBundle $files $destination '0.1.0' $revision | Out-Null
Assert-Rejection { New-FormulaBundle $files $destination '0.1.0' $revision } 'новый выходной каталог'
$manifest = Get-Content -LiteralPath (Join-Path $destination 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable
if ($manifest.revision -cne $revision -or $manifest.files.Count -ne $files.Count -or $manifest.signed -or
    $manifest.previewWithoutDocx -or $manifest.components.fflate -ne '0.8.4') {
    throw 'Manifest mismatch.'
}
foreach ($row in Get-Content -LiteralPath (Join-Path $destination 'SHA256SUMS.txt')) {
    $digest, $name = $row -split '  ', 2
    if ((Get-FileHash -LiteralPath (Join-Path $destination $name)).Hash -cne $digest) { throw "Wrong digest for $name." }
}
$zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $destination 'FormulaWeave-Portable-0.1.0.zip'))
try {
    if ($zip.Entries.Count -ne @($files.Keys | Where-Object { $_.StartsWith('web/') }).Count) { throw 'Portable file count.' }
    foreach ($entry in $zip.Entries) {
        $stream = $entry.Open()
        try {
            $hash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream))
            if ($hash -cne $manifest.files["web/$($entry.FullName)"]) { throw 'Portable file mismatch.' }
        }
        finally { $stream.Dispose() }
    }
}
finally { $zip.Dispose() }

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
Invoke-SetupCompiler $tests @('/target:exe', '/main:FormulaWeave.Setup.Scenarios', (Join-Path $PSScriptRoot 'Scenarios.cs'))
$junction = Join-Path $work 'junction'
[void] (New-Item -ItemType Junction -Path $junction -Target $source)
try {
    Assert-Rejection { Get-PayloadFiles $junction $pins } 'Ссылки'
    & $tests $work
    if ($LASTEXITCODE -ne 0) { throw 'Installer scenarios failed.' }
}
finally { [IO.Directory]::Delete($junction, $false) }
Write-Host "Synthetic artifacts and previews in $work"
