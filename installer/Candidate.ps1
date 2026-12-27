# Helpers for the packager and the read-only handoff check.
function Assert-CandidateTools($Tools, $Package) {
    if ($Tools.node -cne $Package.volta.node -or $Tools.npm -cne $Package.volta.npm -or
        $Tools.powershell -cnotmatch '\A7\.(6|7)\.\d+\z' -or
        $Tools.msbuild -cnotmatch '\A17\.14\.\d+\.\d+\z' -or
        $Tools.roslyn -cne '4.14.0' -or $Tools.framework -cne 'net48-x64' -or
        $Tools.webview2 -cne '1.0.3650.58') {
        throw "Проверьте версии инструментов. Для кандидата нужны Node.js $($Package.volta.node), npm $($Package.volta.npm), PowerShell 7.6/7.7 x64 и MSBuild 17.14."
    }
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
    if ($Expected.Count -ne $Actual.Count) { throw 'Изменился состав комплекта.' }
    foreach ($name in $Actual.Keys) {
        if ($Expected[$name] -cne $Actual[$name]) { throw "С описью не совпал файл $name." }
    }
}
