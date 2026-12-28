#requires -Version 7.4
[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $Folder,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-f]{40}\z')] [string] $Revision,
    [Parameter(Mandatory)] [ValidatePattern('\A[0-9a-f]{64}\z')] [string] $Pin
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:GITHUB_ACTIONS -cne 'true' -or
    $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or $env:GITHUB_SHA -cne $Revision -or
    !$env:RUNNER_TEMP -or ![IO.Path]::IsPathFullyQualified($env:RUNNER_TEMP)) {
    throw 'Preview requires the requested revision on GitHub-hosted Windows.'
}

$installer = Join-Path $PSScriptRoot '..\..\installer'
. (Join-Path $installer 'Packaging.ps1')
. (Join-Path $installer 'Candidate.ps1')
# Recheck the first build after the independent offline comparison.
& (Join-Path $installer 'CheckCandidate.ps1') -Folder $Folder -ExpectedRevision $Revision -ReceiptSha256 $Pin
$bytes = [IO.File]::ReadAllBytes((Join-Path $Folder 'verified.json'))
if ((Get-BytesHash $bytes) -cne $Pin) { throw 'Receipt changed before staging.' }
$record = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json -AsHashtable
$version = $record.version
$exe = "FormulaWeave-$version-Setup-x64.exe"
$zip = "FormulaWeave-Portable-$version.zip"
$names = $exe, $zip, 'manifest.json', 'SHA256SUMS.txt'

Assert-PlainPath $env:RUNNER_TEMP
$preview = Join-Path $env:RUNNER_TEMP ('FormulaWeave-preview-' + [Guid]::NewGuid().ToString('N'))
$assets = Join-Path $preview 'assets'
[void](New-Item -ItemType Directory -Path $preview)
[void](New-Item -ItemType Directory -Path $assets)
foreach ($name in $names) {
    [IO.File]::Copy((Join-Path $Folder $name), (Join-Path $assets $name), $false)
}

$source = "https://github.com/yevgmaksimovvv/FormulaWeave/blob/$Revision/docs"
$notes = @"
# FormulaWeave $version · предварительная сборка

Коммит $Revision · [Сборка из исходников]($source/setup-dev.md)

В этой сборке редактор для браузера и надстройка Word поставляются отдельно. Есть редактирование строк и столбцов матриц, выравнивание многострочных выражений и просмотр изменений в копии DOCX. При переносе сложных формул сохраняйте исходную запись. [Проверенные пути обмена и ограничения]($source/transfer-matrix.md)

**Установщик без подписи издателя.** Открывайте файлы только из доверенного источника. Официальный раздел проекта — [GitHub Releases](https://github.com/yevgmaksimovvv/FormulaWeave/releases). Если Windows запрещает запуск, закройте предупреждение и оставьте защиту включённой. Используйте ZIP, если это разрешено в вашей организации.

## Без установки · $zip

Распакуйте весь ZIP в новую папку. Откройте index.html в современном браузере и введите x+1 в поле «Быстрый ввод». Интернет, права администратора и ручная проверка хеша для запуска не нужны. Этот вариант не добавляет вкладку в Word. Архив исходников GitHub для такого запуска не подходит.

## Для Word · $exe

Нужны Windows 11 x64, настольный Word x64, .NET Framework 4.8 или новее и Microsoft Edge WebView2 Runtime. Сохраните документы, полностью закройте Word, запустите EXE и нажмите «Установить». В новом документе выберите «FormulaWeave → Открыть редактор», введите x+1 и нажмите «Применить в Word».

Установка действует только для текущего пользователя. Библиотеки браузера и Word хранятся отдельно. Перед обновлением сохраните обе. [Первый запуск, резервные копии и удаление]($source/setup.md)

## Сведения о файлах

manifest.json содержит версию и состав пакетов. SHA256SUMS.txt помогает обнаружить повреждение при копировании. Контрольные суммы сами по себе не подтверждают издателя.

- $exe · SHA-256 $($record.files[$exe])
- $zip · SHA-256 $($record.files[$zip])
"@

$checklist = @"
# Приёмка FormulaWeave $version · $Revision

SHA-256 внутренней описи verified.json · $Pin

Проверка CI не разрешает публикацию. Запишите дату, версии Windows, Word, WebView2 и браузера, результат каждого шага и обнаруженные ошибки.

- [ ] Сверить принятый коммит main и все обязательные задания CI. Проверить исходный комплект по независимому журналу через CheckCandidate.ps1.
- [ ] На чистом профиле без средств разработки сверить версию и четыре файла с описью. Распаковать ZIP и открыть index.html без сети.
- [ ] Сверить предупреждение об отсутствии подписи. Установить EXE, вставить редактируемое уравнение в Word, удалить программу и проверить исчезновение вкладки и ярлыка.
- [ ] Только после отдельного решения о размещении проверить обе публичные ссылки в новой сессии, сравнить полученные файлы и повторить запуск. При расхождении остановить выдачу и применить [процедуру отзыва]($source/setup-dev.md#отзыв-и-возврат).
"@

[IO.File]::WriteAllText((Join-Path $preview 'notes.md'), $notes)
[IO.File]::WriteAllText((Join-Path $preview 'checklist.md'), $checklist)
$copy = Get-Content -LiteralPath (Join-Path $preview 'notes.md') -Raw
foreach ($required in $names + @($version, $Revision, $record.files[$exe], $record.files[$zip],
    'без подписи издателя', 'index.html', 'Word x64', 'WebView2 Runtime', '/releases')) {
    if (!$copy.Contains($required)) { throw "Missing preview detail $required." }
}
if (![IO.File]::ReadAllText((Join-Path $preview 'checklist.md')).Equals($checklist)) {
    throw 'Preview checklist changed.'
}
$steps = @($checklist -split '\r?\n' | Where-Object { $_.StartsWith('- [ ] ') })
if ($steps.Count -ne 4 -or !$steps[0].Contains('CheckCandidate.ps1') -or
    !$steps[1].Contains('без средств разработки') -or !$steps[1].Contains('index.html') -or
    !$steps[2].Contains('редактируемое уравнение') -or !$steps[2].Contains('удалить программу') -or
    !$steps[3].Contains('после отдельного решения') -or !$steps[3].Contains('процедуру отзыва')) {
    throw 'Missing independent acceptance step.'
}
Assert-CandidateInventory $record.files (Get-CandidateInventory $assets $version)
Write-Host "Local preview only. FormulaWeave $version $Revision · 4/4 files, notes and checklist verified."
