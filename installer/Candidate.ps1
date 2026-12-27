# Helpers for the packager and the read-only handoff check.
function Assert-CandidateTools($Tools, $Package) {
    $keys = 'node', 'npm', 'powershell', 'msbuild', 'roslyn', 'framework', 'webview2'
    if ($Tools -isnot [Collections.IDictionary] -or $Tools.psbase.Count -ne $keys.Count) {
        throw 'Проверьте версии инструментов в описи.'
    }
    foreach ($key in $keys) {
        if ($Tools[$key] -isnot [string]) { throw "Проверьте версии инструментов в описи ($key)." }
    }
    if (!$Tools.node.Equals($Package.volta.node) -or !$Tools.npm.Equals($Package.volta.npm) -or
        $Tools.powershell -cnotmatch '\A7\.(6|7)\.[0-9]+\z' -or
        $Tools.msbuild -cnotmatch '\A17\.14\.[0-9]+\.[0-9]+\z' -or
        !$Tools.roslyn.Equals('4.14.0') -or !$Tools.framework.Equals('net48-x64') -or
        !$Tools.webview2.Equals('1.0.3650.58')) {
        throw "Проверьте версии инструментов. Для кандидата нужны Node.js $($Package.volta.node), npm $($Package.volta.npm), PowerShell 7.6/7.7 x64 и MSBuild 17.14."
    }
}

# PowerShell comparisons may filter arrays or coerce a string to a boolean.
# Validate the JSON types before any comparison or typed parameter binding.
function Read-BundleManifest([string] $Folder) {
    $manifest = Get-Content -LiteralPath (Join-Path $Folder 'manifest.json') -Raw | ConvertFrom-Json -AsHashtable -NoEnumerate
    if ($manifest -isnot [Collections.IDictionary] -or $manifest['product'] -isnot [string] -or
        $manifest['version'] -isnot [string] -or $manifest['revision'] -isnot [string] -or
        $manifest['signed'] -isnot [bool] -or $manifest['components'] -isnot [Collections.IDictionary] -or
        $manifest['catalogSHA256'] -isnot [string] -or $manifest.catalogSHA256 -cnotmatch '\A[0-9A-F]{64}\z') {
        throw 'Неверный формат манифеста.'
    }
    foreach ($item in $manifest.components.GetEnumerator()) {
        if ($item.Value -isnot [string]) { throw "Неверная версия компонента $($item.Key)." }
    }
    foreach ($key in 'artifacts', 'files', 'portableFiles') {
        if ($manifest[$key] -isnot [Collections.IDictionary]) { throw "Неверный список файлов $key." }
        foreach ($item in $manifest[$key].GetEnumerator()) {
            if ($item.Value -isnot [string] -or $item.Value -cnotmatch '\A[0-9A-F]{64}\z') {
                throw "Неверный SHA-256 файла $($item.Key)."
            }
        }
    }
    $manifest
}

function Get-CandidateInventory([string] $Folder, [string] $Version, [switch] $WithReceipt) {
    Assert-PlainPath $Folder
    $names = @("FormulaWeave-$Version-Setup-x64.exe", "FormulaWeave-Portable-$Version.zip", 'manifest.json', 'SHA256SUMS.txt')
    $expected = $names
    if ($WithReceipt) { $expected += 'verified.json' }
    $items = @(Get-ChildItem -LiteralPath $Folder -Force)
    if ($items.Count -ne $expected.Count) { throw 'Изменился состав комплекта.' }
    foreach ($item in $items) {
        if ($item.Name -cnotin $expected -or $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Недопустимый файл комплекта $($item.Name)."
        }
    }
    $files = [ordered] @{}
    foreach ($name in $names) {
        $files[$name] = (Get-FileHash -LiteralPath (Join-Path $Folder $name) -Algorithm SHA256).Hash
    }
    $files
}

function Assert-CandidateInventory($Expected, $Actual) {
    if ($Expected -isnot [Collections.IDictionary] -or $Actual -isnot [Collections.IDictionary] -or
        $Expected.psbase.Count -ne $Actual.psbase.Count) { throw 'Изменился состав комплекта.' }
    foreach ($name in $Actual.Keys) {
        if ($Expected[$name] -isnot [string] -or !$Expected[$name].Equals($Actual[$name])) {
            throw "С описью не совпал файл $name."
        }
    }
}
