import {encodeLibrary} from './catalog.js';
import {element} from './components.js';

const types = [{description:'Библиотека FormulaWeave', accept:{'application/json':['.json']}}];
export const wordProfile = () => location.origin === 'https://formulaweave.invalid';
const inHost = () => wordProfile() || !!window.chrome?.webview;

// Each browser picker owns its input, so an old change event cannot be
// delivered to a later selection after leaving and reopening the library.
async function browserFile(signal) {
  const input = element('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.hidden = true;
  input.setAttribute('aria-label', 'Открыть файл библиотеки');
  document.body.append(input);
  try {
    return await new Promise(resolve => {
      const cancel = () => resolve(null);
      signal.addEventListener('abort', cancel, {once:true});
      input.oncancel = cancel;
      input.onchange = () => resolve(input.files[0]);
      input.click();
    });
  } finally { input.remove(); }
}

export async function chooseBackup(signal) {
  if (!inHost() || !window.showOpenFilePicker) return browserFile(signal);
  let handle;
  try {
    [handle] = await window.showOpenFilePicker({types, excludeAcceptAllOption:true, multiple:false});
  } catch (error) {
    if (signal.aborted || error.name === 'AbortError') return;
    throw new Error('Не удалось открыть окно выбора файла. Проверьте разрешение на чтение.');
  }
  if (signal.aborted) return;
  if (!handle || !/\.json$/i.test(handle.name)) throw new Error('Выберите файл библиотеки с расширением .json.');
  try { return await handle.getFile(); }
  catch { throw new Error('Не удалось прочитать выбранный файл. Проверьте доступ к нему.'); }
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
