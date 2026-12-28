export const roles = {
  numerator: 'Числитель', denominator: 'Знаменатель', base: 'Основание', subscript: 'Нижний индекс',
  superscript: 'Верхний индекс', degree: 'Степень корня', radicand: 'Под корнем', lowerLimit: 'Нижний предел',
  upperLimit: 'Верхний предел', functionName: 'Имя функции', argument: 'Аргумент', inside: 'В скобках',
  cell: 'Ячейка матрицы', line: 'Строка системы', body: 'Выражение', formula: 'Верхний уровень',
};
export const shapes = {
  fraction: 'Дробь', root: 'Корень', script: 'Индекс или степень', limit: 'Предел', nary: 'Сумма или интеграл',
  function: 'Функция', matrix: 'Матрица', equations: 'Система', fence: 'Скобки', accent: 'Надстрочный знак',
  enclosure: 'Обрамление', phantom: 'Скрытый фрагмент',
};

export function groupNotation(hits, mode, choice = '') {
  const keys = new Map(), buckets = new Map(), visible = [];
  if (mode === 'repeats') {
    for (const {notation:{key}} of hits) keys.set(key, (keys.get(key) || 0) + 1);
  }
  for (const hit of hits) {
    const { key, label, face, alphabet } = hit.notation;
    if (mode === 'repeats' && keys.get(key) < 2) continue;
    const item = hit.item ?? hit;
    const path = hit.roles?.length ? hit.roles : [hit.role];
    const groupKey = JSON.stringify([key,hit.shape,path,hit.role,item.story,item.sectionId,face]);
    if (!buckets.has(groupKey)) {
      if (buckets.size >= 1000) throw Error('Больше 1000 групп. Уточните раздел, роль или обозначение.');
      const chapter = item.sectionId?.match(/(\d+)$/)?.[1];
      const section = item.section + (chapter ? ' · с абзаца ' + chapter : '');
      const position = path.map(role=>roles[role] ?? role).filter(Boolean).join(' → ');
      const caption = [label,alphabet,shapes[hit.shape],position,face,section].filter(Boolean).join(' · ');
      const count = mode === 'repeats' ? ' · всего повторов в выборке ' + keys.get(key) : '';
      buckets.set(groupKey,{value:'group-' + (buckets.size+1),caption:caption+count,rows:[]});
    }
    const group = buckets.get(groupKey);
    group.rows.push(hit);
    if (!choice || choice === group.value) visible.push(hit);
  }
  const groups = [...buckets.values()].map(({value,caption,rows}) =>
    ({value,label:caption + ' · в группе ' + rows.length}));
  if (choice && !groups.some(g=>g.value===choice)) throw Error('Уточните группу для текущего поиска.');
  return {groups,hits:visible};
}
