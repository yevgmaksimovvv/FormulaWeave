import { sameBytes } from './archive.js';

const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function copyName(name) {
  const stem = name.replace(/\.docx$/i, '').replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu, '').trim();
  return (Array.from(stem).slice(0, 100).join('') || 'Документ') + ' — копия.docx';
}

export async function saveDocx(name, prepare, validate) {
  const inWord = window.chrome?.webview || location.origin === 'https://formulaweave.invalid';
  if (inWord) {
    if (!window.showSaveFilePicker) throw Error('В этой версии панели Word сохранение файла недоступно.');
    // Keep the original user gesture for the system picker, even for large archives.
    const handle = await window.showSaveFilePicker({
      suggestedName: name, types: [{description: 'Документ Word', accept: { [mime]: ['.docx'] }}],
      excludeAcceptAllOption: true,
    });
    // Отмена в диалоге и прерывание prepare остаются AbortError.
    // После выбора имени сбой файлового API требует явного сообщения.
    let writing = false;
    async function fileStep(run) {
      try { return await run(); }
      catch (error) {
        if (error?.name !== 'AbortError') throw error;
        throw Error(writing
          ? 'Сохранение не подтверждено. Проверьте файл перед повторной записью.'
          : 'Не удалось подготовить файл. Выберите другое имя или папку.');
      }
    }
    const target = await fileStep(() => handle.getFile());
    if (target.size || !/\.docx$/i.test(target.name)) throw Error('Выберите новое имя DOCX. Документы с содержимым не заменяются.');
    const bytes = await prepare();
    if ((await fileStep(() => handle.getFile())).size) throw Error('Выбранный файл изменился. Укажите новое имя.');
    validate?.();
    const stream = await fileStep(() => handle.createWritable());
    try {
      validate?.();
      writing = true;
      await fileStep(() => stream.write(bytes));
      if ((await fileStep(() => handle.getFile())).size) throw Error('Файл изменился во время записи. Укажите новое имя.');
      validate?.();
      await fileStep(() => stream.close());
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
    const saved = await fileStep(() => handle.getFile());
    if (saved.size !== bytes.length || !sameBytes(bytes, new Uint8Array(await fileStep(() => saved.arrayBuffer()))))
      throw Error('Не удалось подтвердить содержимое сохранённого файла.');
    return { verified: true, message: 'Копия сохранена.' };
  }
  const bytes = await prepare();
  validate?.();
  const file = new Blob([bytes], { type: mime });
  const address = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = address;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(address), 60_000);
  return { verified: false, message: 'Копия передана браузеру. Проверьте список загрузок.' };
}
