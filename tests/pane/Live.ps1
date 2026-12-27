[CmdletBinding()]
param([Parameter(Mandatory)][string] $Package, [switch] $ModelsOnly)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (![Environment]::Is64BitProcess) { throw 'Use x64 PowerShell.' }
$root = (Resolve-Path -LiteralPath $Package).Path
$dll = Join-Path $root 'FormulaWeave.PaneProof.dll'
$tests = Join-Path $root 'FormulaWeave.Word.Tests.exe'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:exe /platform:x64 /warnaserror+ /codepage:65001 /langversion:5 "/out:$tests" "/r:$dll" /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll (Join-Path $PSScriptRoot 'Models.cs') (Join-Path $PSScriptRoot 'Live.cs')
if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
if ($ModelsOnly) { & $tests }
else { & $tests --live }
if ($LASTEXITCODE -ne 0) { throw 'Pane proof failed.' }
