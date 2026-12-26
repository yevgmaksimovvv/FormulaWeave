import {encodeLibrary} from './catalog.js';
import {element} from './components.js';

const types = [{description:'Библиотека FormulaWeave', accept:{'application/json':['.json']}}];
const inHost = () => location.origin === 'https://formulaweave.invalid' || !!window.chrome?.webview;

export async function chooseBackup(input, read) {
  if (!inHost() || !window.showOpenFilePicker) return input.click();
  let handle;
  try {
    [handle] = await window.showOpenFilePicker({types, excludeAcceptAllOption:true, multiple:false});
  } catch (error) {
    if (error.name === 'AbortError') return;
    throw new Error('Не удалось открыть окно выбора файла. Проверьте разрешение на чтение.');
  }
  if (!handle || !/\.json$/i.test(handle.name)) throw new Error('Выберите файл библиотеки с расширением .json.');
  let file;
  try { file = await handle.getFile(); }
  catch { throw new Error('Не удалось прочитать выбранный файл. Проверьте доступ к нему.'); }
  await read(file);
}

function manualSave(dialog, text) {
  const description = element('p', '', 'Окно не разрешило запись файла. Скопируйте выделенный текст и сохраните его в новом файле с расширением .json в кодировке UTF-8.');
  const field = element('textarea');
  field.rows = 7;
  field.readOnly = true;
  field.spellcheck = false;
  field.value = text;
  field.setAttribute('aria-label', 'Резервная копия библиотеки в JSON');
  dialog.show({label:'Сохранить JSON вручную', content:[description, field], focus:field});
  field.select();
}

export async function exportBackup(items, dialog, notify) {
  const name = 'FormulaWeave-library-' + new Date().toISOString().slice(0, 10) + '.json';
  const text = await encodeLibrary(items);
  if (inHost()) {
    if (!window.showSaveFilePicker) return manualSave(dialog, text);
    let selected = false;
    try {
      const file = await window.showSaveFilePicker({
        suggestedName:name, excludeAcceptAllOption:true, types,
      });
      selected = true;
      if (!/\.json$/i.test(file.name) || (await file.getFile()).size !== 0) {
        throw new Error('Для резервной копии выберите новый файл .json.');
      }
      const stream = await file.createWritable();
      try {
        await stream.write(text);
        await stream.close();
      } catch (error) {
        await stream.abort().catch(() => {});
        throw error;
      }
      if (await (await file.getFile()).text() !== text) throw new Error('Не удалось проверить сохранённый файл.');
      notify('Резервная копия сохранена.', 'success');
    } catch (error) {
      if (error.name === 'AbortError' && !selected) return;
      if (error instanceof DOMException || error instanceof TypeError) return manualSave(dialog, text);
      throw error;
    }
    return;
  }
  const link = element('a');
  link.href = URL.createObjectURL(new Blob([text], {type:'application/json'}));
  link.download = name;
  document.body.append(link);
  try { link.click(); }
  finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
  notify('Проверьте файл JSON в загрузках браузера.');
}
