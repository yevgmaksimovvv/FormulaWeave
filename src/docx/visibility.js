import { attr, isWord, on, walk, wordChild } from './xml.js';

const hidden = 'Стиль Word может скрывать текст формулы.';
const uncertain = 'Не удалось однозначно определить видимость текста по стилям Word.';
const names = { paragraph: ['pPr', 'pStyle'], character: ['rPr', 'rStyle'], table: ['tblPr', 'tblStyle'] };
const linked = { paragraph: 'character', character: 'paragraph' };

export const hidesText = node => isWord(node) &&
  ['vanish', 'webHidden', 'specVanish'].includes(node.localName) && on(node);

function children(node, name) {
  return Array.from(node?.children ?? []).filter(child => isWord(child, name));
}

// Для записи нужно установить видимость всего выбранного участка. Возможные
// переопределения скрытого стиля и условные свойства таблиц трактуем осторожно.
export function visibilityPolicy(styles) {
  const records = new Map();
  const defaults = new Map();
  const cache = new Map();
  const defaultHidden = children(styles, 'docDefaults').some(el => Array.from(walk(el)).some(hidesText));
  for (const style of children(styles, 'style')) {
    const id = attr(style, 'styleId');
    const type = attr(style, 'type');
    const bases = children(style, 'basedOn');
    const links = children(style, 'link');
    const malformed = records.has(id) || bases.length > 1 || links.length > 1 ||
      (bases.length && !attr(bases[0])) || (links.length && !attr(links[0]));
    records.set(id, {
      type, malformed, base: attr(bases[0]), link: attr(links[0]),
      hidden: Array.from(walk(style)).some(hidesText),
    });
    if (['1', 'true', 'on'].includes(attr(style, 'default')))
      defaults.set(type, defaults.has(type) ? null : id);
  }

  function resolve(id, type) {
    if (!id || !type || !records.has(id)) return uncertain;
    const key = type + ':' + id;
    if (cache.has(key)) return cache.get(key);
    const path = new Set();
    let budget = 64;
    function inspect(name, expected, partner) {
      const current = records.get(name);
      if (!current || current.malformed || current.type !== expected || !expected ||
          path.has(name) || --budget < 0) return uncertain;
      if (current.hidden) return hidden;
      path.add(name);
      let result = current.base ? inspect(current.base, expected) : '';
      // Word обычно хранит взаимные ссылки между абзацным и знаковым стилями.
      if (!result && current.link && current.link !== partner)
        result = inspect(current.link, linked[expected], name);
      path.delete(name);
      return result;
    }
    const reason = inspect(id, type);
    cache.set(key, reason);
    return reason;
  }

  return (node, type) => {
    if (defaultHidden) return hidden;
    const [property, reference] = names[type];
    const props = children(node, property);
    const refs = children(props[0], reference);
    if (props.length > 1 || refs.length > 1) return uncertain;
    const run = type === 'character' ? props[0] : wordChild(props[0], 'rPr');
    if (Array.from(run?.children ?? []).some(hidesText)) return hidden;
    if (refs.length) return resolve(attr(refs[0]), type);
    return defaults.has(type) ? resolve(defaults.get(type), type) : '';
  };
}

export const standaloneVisibility = visibilityPolicy();
