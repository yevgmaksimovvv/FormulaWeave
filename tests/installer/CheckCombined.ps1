#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Folder,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-f]{40}\z')] [string] $Revision,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-f]{64}\z')] [string] $Pin,
    [Parameter(Mandatory)] [string] $Unpacked
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or [Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture -ne 'X64' -or
    $env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:RUNNER_OS -cne 'Windows' -or $env:GITHUB_SHA -cne $Revision) {
    throw 'Combined check requires a GitHub-hosted Windows x64 runner at the requested revision.'
}

$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$head = git.exe --no-optional-locks --no-replace-objects -C $root rev-parse --verify 'HEAD^{commit}'
if ($LASTEXITCODE -ne 0 -or $head -cne $Revision) { throw 'Unexpected checkout revision.' }
. (Join-Path $root 'installer\Packaging.ps1')
. (Join-Path $root 'installer\Candidate.ps1')
$Folder = (Get-Item -LiteralPath $Folder).FullName
$Unpacked = (Get-Item -LiteralPath $Unpacked).FullName
Assert-PlainPath $Folder
Assert-PlainPath $Unpacked
if ([IO.Path]::GetDirectoryName($Folder) -ne (Join-Path $PSScriptRoot '.local') -or
    $Unpacked -ne "$Folder browser") { throw 'Unexpected combined test directories.' }

$receipt = Join-Path $Folder 'verified.json'
Assert-PlainPath $receipt
& (Join-Path $root 'installer\CheckCandidate.ps1') -Folder $Folder -ExpectedRevision $Revision -ReceiptSha256 $Pin | Out-Host
$record = Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json -AsHashtable
$manifest = Read-BundleManifest $Folder
if ($manifest.files.psbase.Count -ne 38 -or !$manifest.files.Contains('Uninstall.exe') -or
    $manifest.files.Contains('Setup.ps1') -or $manifest.portableFiles.psbase.Count -ne 31) {
    throw 'Unexpected delivery contents.'
}
[void]$manifest.files.Remove('Uninstall.exe')

# Enumerate actual paths without constructing paths from manifest keys.
function Test-DeliveredTree([string] $Directory, [Collections.IDictionary] $Expected, [switch] $Word) {
    Assert-PlainPath $Directory
    $count = 0
    $hasSetup = $false
    foreach ($item in Get-ChildItem -LiteralPath $Directory -Force -Recurse) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Link in $Directory." }
        if ($item.PSIsContainer) { continue }
        $name = [IO.Path]::GetRelativePath($Directory, $item.FullName).Replace('\', '/')
        if ($Word -and $name -ceq 'Setup.ps1') {
            $hasSetup = $true
            continue
        }
        if ($name -cnotin $Expected.psbase.Keys -or
            (Get-FileHash -LiteralPath $item.FullName).Hash -cne $Expected[$name]) { return $false }
        $count++
    }
    return ($count -eq $Expected.psbase.Count -and (!$Word -or $hasSetup))
}

if (!(Test-DeliveredTree $Unpacked $manifest.portableFiles)) { throw 'Extracted ZIP differs from manifest.' }
$exports = Join-Path $root 'installer\.local'
Assert-PlainPath $exports
$found = @(
    foreach ($export in Get-ChildItem -LiteralPath $exports -Directory -Force -Filter 'source-*') {
        if ($export.Name -cnotmatch '\Asource-[0-9a-f]{32}\z') { continue }
        $path = Join-Path $export.FullName 'src\word\dist\candidate'
        Assert-PlainPath $path
        if ((Test-Path -LiteralPath $path -PathType Container) -and
            (Test-DeliveredTree $path $manifest.files -Word)) { $path }
    }
)
if ($found.Count -ne 1) { throw "Expected one matching Word export, found $($found.Count)." }
$word = $found[0]
$setup = Join-Path $word 'Setup.ps1'
$blob = git.exe --no-optional-locks --no-replace-objects -C $root rev-parse --verify ($Revision + ':word/Setup.ps1')
if ($LASTEXITCODE -ne 0 -or $blob -cnotmatch '\A[0-9a-f]{40}\z') { throw 'Missing Setup.ps1 source blob.' }
$actual = git.exe --no-optional-locks --no-replace-objects -C $root hash-object --no-filters -- $setup
if ($LASTEXITCODE -ne 0 -or $actual -cne $blob) { throw 'Exported Setup.ps1 differs from the commit.' }

Write-Host "FormulaWeave $($manifest.version) $Revision ZIP 31/31 Word 37/37"
Write-Host "wordSha256=$($record.wordSha256) editorSha256=$($record.editorSha256)"
$exe = Join-Path $Folder "FormulaWeave-$($manifest.version)-Setup-x64.exe"
# Windows checks the actual candidate independently of its JSON.
$status = (Get-AuthenticodeSignature -LiteralPath $exe).Status.ToString()
if ($status -cne 'NotSigned' -or $manifest.signed) {
    throw "Reconcile signature, manifest and publisher notices before release. Authenticode=$status"
}
foreach ($page in 'README.md', 'docs/setup.md', 'installer/SetupView.cs') {
    $copy = Get-Content -LiteralPath (Join-Path $root $page) -Raw
    if ($copy -notmatch 'без подписи издателя' -or !$copy.Contains('index.html') -or
        ($page -eq 'docs/setup.md' -and !$copy.Contains('/releases'))) {
        throw "Missing publisher notice, source or portable instructions in $page."
    }
}
Write-Host "Candidate Authenticode=$status, manifest signed=false, README, setup guide and installer notices checked."
$check = Start-Process -FilePath $exe -ArgumentList '--verify' -WindowStyle Hidden -Wait -PassThru
if ($check.ExitCode -ne 0) { throw "Setup --verify failed with exit code $($check.ExitCode)." }
Write-Host 'Setup --verify passed.'

$prog = 'Software\Classes\FormulaWeave.WordAddin'
$cls = 'Software\Classes\CLSID\{055B0F36-1EF3-4158-810B-11EBECE63B25}'
$server = "$cls\InprocServer32"
$addin = 'Software\Microsoft\Office\Word\Addins\FormulaWeave.WordAddin'
$paneId = '{00ACF476-49C7-482B-8CB2-5B971C928A48}'
$paneProgId = 'FormulaWeave.EditorPane'
$paneProg = "Software\Classes\$paneProgId"
$paneCls = "Software\Classes\CLSID\$paneId"
$paneServer = "$paneCls\InprocServer32"
$keys = $prog, "$prog\CLSID", $cls, "$cls\ProgID", $server, "$server\1.0.0.0", $addin,
    $paneProg, "$paneProg\CLSID", $paneCls, "$paneCls\ProgID", $paneServer, "$paneServer\1.0.0.0", "$paneCls\Control"
$uri = ([Uri]::new((Join-Path $word 'FormulaWeave.Word.dll'))).AbsoluteUri

function Assert-Registration([int] $Expected) {
    & $setup Status | Out-Host
    $count = 0
    foreach ($path in $keys) {
        $key = $base.OpenSubKey($path, $false)
        if ($null -eq $key) { continue }
        try {
            $count++
            if ($Expected -eq 0) { throw "Occupied HKCU\$path." }
            if ($path -in $paneServer, "$paneServer\1.0.0.0") {
                if ($key.GetValue('Class') -cne 'FormulaWeave.Word.EditorPaneControl') { throw 'Wrong pane class.' }
            }
            if ($path -in $server, "$server\1.0.0.0", $paneServer, "$paneServer\1.0.0.0") {
                if ($key.GetValue('CodeBase') -cne $uri) { throw "Wrong CodeBase in HKCU\$path." }
            }
            if ($path -eq $addin -and $key.GetValue('LoadBehavior') -ne 3) { throw 'Wrong LoadBehavior.' }
        }
        finally { $key.Dispose() }
    }
    if ($count -ne $Expected) { throw "Expected $Expected/14 HKCU keys, found $count/14." }
    Write-Host "HKCU $count/14"
}

$base = [Microsoft.Win32.RegistryKey]::OpenBaseKey(
    [Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryView]::Registry64)
try {
    Assert-Registration 0
    # Setup.ps1 rolls back its own partial writes if Install throws.
    & $setup Install -Confirm:$false | Out-Host
    try {
        Assert-Registration 14
    }
    finally {
        & $setup Uninstall -Confirm:$false | Out-Host
        Assert-Registration 0
    }
}
finally { $base.Dispose() }

# Compare a normal checkout against the archive export. Only the original
# candidate is tested below. The independent build never replaces any files.
Push-Location $root
try {
    & npm.cmd run build | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Could not build the comparison site.' }
    $control = & .\word\Build.ps1 -Name checkout-control -Offline
    if (!(Test-DeliveredTree $control $manifest.files -Word)) {
        throw 'Checkout and exported Word packages differ.'
    }
    Write-Host "Checkout matches exported Word package, 37/37. exchangeSha256=$($record.exchangeSha256)"
} finally { Pop-Location }

# Feed the already verified first EXE's resources to the real installation
# engine. Only the test process sees the synthetic profile and registry.
$setupHash = $manifest.artifacts[[IO.Path]::GetFileName($exe)]
if ((Get-FileHash -LiteralPath $exe).Hash -cne $setupHash) { throw 'Changed EXE.' }
$inputs = @{
    Folder = $Folder
    Revision = $Revision
    WordSha256 = $record.wordSha256
    EditorSha256 = $record.editorSha256
    ExchangeSha256 = $record.exchangeSha256
    RequireNet48 = $true
    ReturnPayload = $true
}
$parts = & (Join-Path $PSScriptRoot 'CheckBundle.ps1') @inputs
if ($parts -isnot [Collections.IDictionary] -or $parts.psbase.Count -ne 2 -or
    (Get-FileHash -LiteralPath $exe).Hash -cne $setupHash) { throw 'Invalid payload.' }
$CacheDir = Join-Path $root 'word\.cache'
$Offline = $true
$build = New-WindowsBuildDirectory $exports
Expand-BuildTools $build
Invoke-WindowsProject (Get-WindowsMSBuild) (Join-Path $PSScriptRoot 'Scenarios.csproj') $build @('/p:Configuration=Release')
$work = New-WindowsBuildDirectory (Join-Path $PSScriptRoot '.local')
foreach ($name in 'FormulaWeave.files', 'Payload.zip') {
    [IO.File]::WriteAllBytes((Join-Path $work $name), $parts[$name])
}
$test = Join-Path $work 'Tests.exe'
[IO.File]::Copy((Join-Path $build 'bin\Tests.exe'), $test)
& $test --combined $Revision $word | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Candidate installation scenario failed.' }

# Resolve an actual Shell Link, but keep the test in headless Chromium.
$linkPath = Join-Path $work 'entry.lnk'
Assert-PlainPath $linkPath
if (!(Test-Path -LiteralPath $linkPath -PathType Leaf)) { throw 'Missing test shortcut.' }
$shell = New-Object -ComObject WScript.Shell
try {
    $link = $shell.CreateShortcut($linkPath)
    try {
        $resolved = $link.TargetPath
        if ($resolved -ne (Join-Path $word 'web\index.html') -or
            $link.WorkingDirectory -ne (Join-Path $word 'web') -or $link.Arguments) {
            throw 'Unexpected target, working directory or arguments.'
        }
    } finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($link) }
} finally { [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($shell) }
Assert-PlainPath $resolved
& node (Join-Path $PSScriptRoot 'portable.mjs') ([IO.Path]::GetDirectoryName($resolved)) --shortcut | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Shortcut target failed offline.' }
Write-Host 'Shell Link OK. Installer .lnk resolved to verified web/index.html, target opened offline.'

Write-Output $word
