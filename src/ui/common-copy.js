import { prepareCopy, unique } from './model.js';
import { checkString, limits } from '../core/tree.js';

// Представления одной записи строим по одному снимку. В HTML допускается
// только MathML собственного сериализатора, включая экранирование текста.
export function prepareCommon(item,provider) {
  const latex=prepareCopy(item,'latex');
  checkString(latex.text);
  const wrapped='\\('+latex.text.trim()+'\\)';
  const aligned=item.matrices?.some(matrix=>matrix.aligned);
  const notes=[];
  let plain=latex, html;
  if(aligned) {
    notes.push('Скопируйте блок как LaTeX. В MathML точки выравнивания могут исчезнуть.');
  } else if(wrapped.length<=limits.source && !/[\r\n\u0085\u2028\u2029]/.test(wrapped)) {
    const docs=prepareCopy(item,'docs',provider);
    if(!latex.warnings.length && !docs.warnings.length && docs.text===wrapped) plain=docs;
  }
  if(plain===latex && !aligned) {
    notes.push('Текст передаётся как LaTeX без обёртки Google Документов.');
  }
  const routes=[plain];
  if(!aligned) {
    const local=prepareCopy(item,'word');
    if(local.text.length<=limits.source && !local.warnings.length) {
      const word=provider?prepareCopy(item,'word',provider):local;
      if(word.text===local.text && !word.warnings.length) {
        checkString(local.text);
        html=local.text;
        routes.push(word);
      }
    }
    if(!html) notes.push('Доступна текстовая копия. Для Word проверьте отдельную запись в «Копировать как…».');
  }
  return {
    text:plain.text,...(html?{html}:{}),routes,
    warnings:unique(...routes.map(route=>route.warnings)),
    advisory:unique(notes,...routes.map(route=>route.advisory)).join('\n'),
  };
}

// Выбираем способ до записи. После отказа не повторяем попытку в фоне.
export async function writeCommon({text,html},clipboard,Item=globalThis.ClipboardItem) {
  checkString(text);
  if(html && typeof clipboard?.write==='function' && typeof Item==='function' &&
     Item.supports?.('text/html')!==false) {
    const entry=new Item({
      'text/plain':new Blob([text],{type:'text/plain'}),
      'text/html':new Blob([html],{type:'text/html'}),
    });
    await clipboard.write([entry]);
    return 'both';
  }
  await clipboard.writeText(text);
  return 'plain';
}

export function fillCopyEvent(event,{text,html}) {
  if(event?.type!=='copy' || !event.cancelable || event.defaultPrevented) return false;
  const data=event.clipboardData;
  if(!data || data.types.length) return false;
  checkString(text);
  data.setData('text/plain',text);
  if(!data.types.includes('text/plain')) throw Error('Запись текста не подтверждена.');
  event.preventDefault();
  if(html) {
    try {
      data.setData('text/html',html);
      if(data.types.includes('text/html')) return 'both';
    } catch { /* Текст уже передан в это событие. */ }
  }
  return 'plain';
}
