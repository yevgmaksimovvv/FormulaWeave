[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Package,
    [Parameter(Mandatory)] [string] $TestRoot,
    [Parameter(Mandatory)] [string] $CacheDir
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$project = (Get-Item -LiteralPath (Join-Path $PSScriptRoot '..\..')).FullName
$site = Join-Path $project 'word\.cache\build\web'
$word = Join-Path $project 'word'
$cache = Join-Path $word '.cache\build'
$Package = (Get-Item -LiteralPath $Package).FullName
$web = Join-Path $Package 'web'
$worker = Join-Path $cache 'word-exchange.js'
$manifest = Join-Path $cache 'word-exchange.build.json'
$testDir = Join-Path $TestRoot 'release-check'
[void](New-Item -ItemType Directory -Path $testDir)

function Assert-SameContent([string] $Left, [string] $Right) {
    if ((Get-FileHash -LiteralPath $Left -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $Right -Algorithm SHA256).Hash) {
        throw 'Содержимое комплекта отличается от веб-сборки.'
    }
}

# Сверяем полный комплект, не добавляя в него исполняемых файлов тестов.
$files = @(Get-ChildItem -LiteralPath $site -Recurse -File)
if ((Test-Path -LiteralPath (Join-Path $site 'word-exchange.js')) -or
    (Test-Path -LiteralPath (Join-Path $web 'word-exchange.js')) -or
    @(Get-ChildItem -LiteralPath $web -Recurse -File).Count -ne $files.Count) {
    throw 'Веб-каталоги должны содержать одинаковый редактор без скрипта для Word.'
}
foreach ($file in $files) {
    $relative = $file.FullName.Substring($site.Length + 1)
    Assert-SameContent $file.FullName (Join-Path $web $relative)
}
foreach ($name in 'FormulaWeave.Word.dll','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll') {
    Copy-Item -LiteralPath (Join-Path $Package $name) -Destination $testDir
}
$addIn = Join-Path $testDir 'FormulaWeave.Word.dll'
# Dynamic Word calls are compiled with the member name in the user-string
# heap. Check that grouping is present, and that neither late-bound calls
# nor direct references use the application's undo/redo commands.
$file = [IO.File]::OpenRead($addIn)
try {
    $pe = [System.Reflection.PortableExecutable.PEReader]::new($file)
    try {
        $reader = [System.Reflection.Metadata.PEReaderExtensions]::GetMetadataReader($pe)
        $members = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        $handle = [System.Reflection.Metadata.Ecma335.MetadataTokens]::UserStringHandle(0)
        while ($true) {
            $handle = [System.Reflection.Metadata.Ecma335.MetadataReaderExtensions]::GetNextHandle($reader, $handle)
            if ($handle.IsNil) { break }
            [void]$members.Add($reader.GetUserString($handle))
        }
        foreach ($ref in $reader.MemberReferences) {
            [void]$members.Add($reader.GetString($reader.GetMemberReference($ref).Name))
        }
        foreach ($required in 'StartCustomRecord','EndCustomRecord','CustomRecordLevel','CustomRecordName') {
            if (!$members.Contains($required)) { throw "В DLL не найдено обращение к $required." }
        }
        if ($members.Contains('Undo') -or $members.Contains('Redo')) {
            throw 'В DLL обнаружена команда отмены или повтора Word. Проверьте владельца операции.'
        }
    } finally { $pe.Dispose() }
} finally { $file.Dispose() }
Write-Output 'OK. В DLL есть группировка Word, прямых команд Undo и Redo нет.'
$assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($addIn))
$stream = $assembly.GetManifestResourceStream('FormulaWeave.Word.Exchange.js')
if (!$stream) { throw 'Нет встроенного модуля обмена.' }
$embedded = Join-Path $testDir 'word-exchange.js'
try {
    $file = [IO.File]::Open($embedded, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $stream.CopyTo($file) } finally { $file.Dispose() }
} finally { $stream.Dispose() }
Assert-SameContent $worker $embedded
$testName = 'FormulaWeave.Word.Tests.exe'
Copy-Item -LiteralPath (Join-Path $TestRoot $testName) -Destination $testDir
& node (Join-Path $PSScriptRoot 'docs-interop.js') (Join-Path $testDir $testName) $embedded
if ($LASTEXITCODE -ne 0) { throw 'Не прошла проверка обмена на встроенном модуле.' }

# Моделируем прерванную и устаревшую сборку только в собственном тестовом каталоге.
$probe = Join-Path $testDir 'probe'
[void](New-Item -ItemType Directory -Path $probe)
$probeScript = Join-Path $probe 'word-exchange.js'
$probeStamp = Join-Path $probe 'word-exchange.build.json'
$probeWeb = Join-Path $probe 'web'
$probeApp = Join-Path $probeWeb 'app.js'
Copy-Item -LiteralPath $site -Destination $probeWeb -Recurse
function Assert-ProbeBuild {
    & node (Join-Path $project 'scripts\check-build.mjs') $probeWeb $probeScript | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Проверка отклонила точную копию сборки.' }
}
function Assert-WebBuildRejected([string] $Case) {
    try {
        & (Join-Path $word 'Build.ps1') -WebRoot $probeWeb -ExchangeScript $probeScript -CacheDir $CacheDir -Offline | Out-Null
    } catch {
        if (!$_.Exception.Message.Contains('npm run build')) { throw }
        return
    }
    throw "Сборка ошибочно разрешена. Сценарий $Case."
}
Assert-WebBuildRejected 'модуль отсутствует'
Copy-Item -LiteralPath $manifest -Destination $probe
Set-Content -LiteralPath $probeScript -Value 'void 0;' -Encoding UTF8
Assert-WebBuildRejected 'подмена скрипта'
Copy-Item -LiteralPath $worker -Destination $probeScript -Force
Assert-ProbeBuild
Set-Content -LiteralPath $probeApp -Value 'void 0;' -Encoding UTF8
Assert-WebBuildRejected 'подмена редактора'
Copy-Item -LiteralPath (Join-Path $project 'dist\app.js') -Destination $probeApp -Force
Assert-WebBuildRejected 'подмена скриптом переносимой версии'
Copy-Item -LiteralPath (Join-Path $site 'app.js') -Destination $probeApp -Force
[IO.File]::Delete((Join-Path $probeWeb 'golos-cyrillic.woff2'))
Assert-WebBuildRejected 'нет шрифта'
Copy-Item -LiteralPath (Join-Path $site 'golos-cyrillic.woff2') -Destination $probeWeb
foreach ($source in 'src/app.js','src/contracts/tree.ts','tsconfig.typecheck.json') {
    $receipt = Get-Content -LiteralPath $manifest -Encoding UTF8 -Raw | ConvertFrom-Json
    $receipt.sources.$source = '0' * 64
    $receipt | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $probeStamp -Encoding UTF8
    Assert-WebBuildRejected "изменился файл $source"
}
Set-Content -LiteralPath $probeStamp -Value '{"version":0}' -Encoding UTF8
Assert-WebBuildRejected 'сборка не завершена'
# Повторно проверяем восстановленный комплект. CI возвращает код последнего вызова Node.
Copy-Item -LiteralPath $manifest -Destination $probeStamp -Force
Assert-ProbeBuild
Write-Output "OK. Файлов редактора проверено — $($files.Count). Пройдены 9 проверок отказа."
