import {extensions, types} from './model.js';

const hosted = () => location.origin === 'https://formulaweave.invalid' || !!window.chrome?.webview;
const encoding = 'text/plain;charset=utf-8';
const occupied = 'Укажите новое имя файла. Файлы с содержимым не заменяются.';
const pickerTypes = suffixes => [{description:'Формула',accept:{'text/plain':suffixes}}];

// Only our own messages may cross the file picker boundary. Native failures
// can contain a user's path, and AbortError means cancellation only in a picker.
export class FileProblem extends Error {}

async function pick(show) {
  try { return await show(); }
  catch (error) {
    if (error?.name === 'AbortError') return null;
    throw new FileProblem('Не удалось выбрать файл. Проверьте разрешения окна или откройте редактор в браузере.');
  }
}

export async function chooseFormula(signal, check) {
  if (hosted() && window.showOpenFilePicker) {
    const files = await pick(() => window.showOpenFilePicker({
      types:pickerTypes(extensions), multiple:false, excludeAcceptAllOption:true,
    }));
    check();
    if (!files?.[0]) return null;
    return files[0].getFile();
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = extensions.join(',');
  input.hidden = true;
  input.setAttribute('aria-label','Выберите файл формулы');
  document.body.append(input);
  try {
    return await new Promise(resolve => {
      const cancel = () => resolve(null);
      signal.addEventListener('abort',cancel,{once:true});
      input.oncancel = cancel;
      input.onchange = () => resolve(input.files[0]);
      input.click();
    });
  } finally { input.remove(); }
}

function newTarget(file, suffix) {
  if (!file?.name?.toLowerCase().endsWith(suffix)) throw new FileProblem('Выберите новое имя с расширением ' + suffix + '.');
  if (file.size !== 0) throw new FileProblem(occupied);
}

export async function saveFormula(record, check, committing) {
  const {text,format} = record;
  const {suffix,name} = types[format];
  const normalized = value => value.normalize('NFC').toLowerCase();
  const reserved = new Set(record.copy ? [record.originalName, ...(record.reservedNames ?? [])].map(normalized) : []);
  let filename = record.copy ? 'FormulaWeave-copy.tex' : 'FormulaWeave-' + name + suffix;
  for (let n = 2; reserved.has(normalized(filename)); n++) filename = 'FormulaWeave-copy-' + n + '.tex';
  const bytes = new TextEncoder().encode(text);
  check();
  if (hosted()) {
    if (!window.showSaveFilePicker) throw new FileProblem('Сохранение недоступно в этой панели. Откройте редактор в браузере или скопируйте запись из окна.');
    const handle = await pick(() => window.showSaveFilePicker({
      suggestedName:filename, types:pickerTypes([suffix]), excludeAcceptAllOption:true,
    }));
    check();
    if (!handle) return null;
    const first = await handle.getFile();
    check();
    newTarget(first, suffix);
    if (reserved.has(normalized(first.name))) throw new FileProblem(occupied);
    if (handle.name && handle.name !== first.name) throw new FileProblem(occupied);
    const stream = await handle.createWritable();
    try {
      check();
      async function recheck() {
        const current = await handle.getFile();
        check();
        newTarget(current,suffix);
        if (current.name !== first.name || current.lastModified !== first.lastModified) throw new FileProblem(occupied);
      }
      await recheck();
      check();
      await stream.write(bytes);
      check();
      await recheck();
      check();
      committing();
      await stream.close();
    } catch (error) {
      try { await stream.abort(); } catch { /* The stream may already be closed. */ }
      throw error;
    }
    check();
    const saved = await handle.getFile();
    check();
    if (saved.name !== first.name || saved.size !== bytes.length) throw new FileProblem('Не удалось подтвердить размер сохранённого файла.');
    const stored = new Uint8Array(await saved.arrayBuffer());
    check();
    if (stored.length !== bytes.length || !bytes.every((byte,i) => stored[i] === byte)) throw new FileProblem('Не удалось подтвердить содержимое файла.');
    return 'Файл ' + suffix + ' сохранён и проверен.';
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([bytes], {type:encoding}));
  link.download = filename;
  document.body.append(link);
  try {
    check();
    committing();
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  }
  return 'Файл ' + suffix + ' передан браузеру. Проверьте загрузки.';
}
