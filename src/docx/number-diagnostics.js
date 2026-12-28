// Read-only diagnostics use a new snapshot on each invocation. Nothing here
// calculates a write range or updates a field, including a foreign sequence.
export function diagnose({ facts, records, readOnly }) {
  const findings = [];
  const names = new Map(), printed = new Map(), sequences = new Map();
  const byId = new Map(facts.map(f => [f.id, f]));
  const limit = 2048;
  let truncated = false;
  function location(id) {
    const { item } = records.get(id);
    const fact = byId.get(id);
    const hint = fact?.number && !fact.uncertain ? ' (' + fact.number + ')' : '';
    return { kind:item.kind, objectId:id,
      location:'Абзац ' + item.paragraph + (item.table ? ', таблица ' + item.table : '') +
        (item.kind === 'field' ? ' · поле ' + fact.fieldOrdinal + ' · ' + item.field + hint : ' · формула ' + item.ordinal) };
  }
  function report(code, label, reason, fact, related = []) {
    if (findings.length >= limit) { truncated = true; return; }
    const targets = related.slice(0, 8).map(other => ({ ...location(other.formulaId ?? other.id),
      candidate: code === 'broken' || code === 'ambiguous' }));
    if (related.length > 8) reason += ' Показаны первые восемь возможных целей.';
    findings.push({ id:code + '.' + fact.id, code, label, reason, source:location(fact.id), targets });
  }
  function group(map, key, fact) {
    if (key == null) return;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(fact);
  }
  const numbers = facts.filter(f => f.kind === 'seq');
  for (const f of numbers) {
    group(names, f.name, f);
    if (f.formulaId && (f.valid || f.canSuggest)) group(printed, f.number, f);
  }
  for (const f of facts) {
    if (f.kind === 'manual') {
      report('manual', 'Номер введён текстом', 'Запись (' + f.number + ') требует ручной сверки. Пересчёт её не изменит.', f);
      continue;
    }
    if (f.uncertain || (f.kind === 'ref' && !f.valid)) {
      report('uncertain', 'Поле требует ручной проверки',
        'Не удалось однозначно определить границы или видимость. Цель по номеру не подбиралась.', f);
      continue;
    }
    if (f.kind === 'ref') {
      const match = names.get(f.target) ?? [];
      if (match.length > 1) {
        report('ambiguous', 'У ссылки несколько целей', 'Одно и то же имя закладки встретилось несколько раз.', f, match);
      } else if (!match.length) {
        report('broken', 'Не найдена цель ссылки',
          'Проверьте закладку в Word. Совпадение цифр само по себе не подтверждает цель.', f, printed.get(f.number));
      } else if (!f.valid || !match[0].valid) {
        report('broken', 'Связь требует проверки', 'Не удалось подтвердить поле и границы обеих закладок.', f, match);
      } else if (match[0].number !== f.number) {
        report('stale', 'Ссылка и номер различаются',
          'В ссылке (' + f.number + '), у связанной формулы (' + match[0].number + ').', f, match);
      }
      continue;
    }
    if (!f.valid) {
      report('missing', 'Не подтверждена привязка номера',
        'Сверьте закладку, поле последовательности и соседнюю формулу. Номер останется без изменений.',
        f, f.formulaId ? [f] : []);
      continue;
    }
    if (f.encoded && f.encoded !== f.number) {
      report('instruction', 'Номер не совпадает с кодом поля',
        'Показано (' + f.number + '), код поля задаёт (' + f.encoded + '). Сверьте номер до пересчёта.', f, [f]);
    }
    const [mode, separator] = f.scheme.split('.');
    const chapter = mode === 'continuous' ? null : mode === 'h1' ? f.chapter1 : f.chapter2;
    const prefix = chapter === null ? '' : chapter + (separator === 'dot' ? '.' : '-');
    if (chapter === 0 || !f.number.startsWith(prefix)) {
      report('chapter', 'Не совпадает глава',
        chapter ? 'Перед номером (' + f.number + ') ожидается начало ' + prefix :
          'Перед формулой нет подтверждённого заголовка нужного уровня.', f, [f]);
      continue;
    }
    const number = Number(f.number.slice(prefix.length));
    if (!Number.isSafeInteger(number) || number < 1) {
      report('order', 'Проверьте номер', 'В последовательности ожидается положительный целый номер.', f, [f]);
      continue;
    }
    const key = f.scheme + '/' + prefix;
    if (!sequences.has(key)) sequences.set(key, {seen:new Map(), last:null, max:0});
    const sequence = sequences.get(key);
    const previous = sequence.seen.get(number);
    if (previous) {
      report('duplicate', 'Повтор номера (' + f.number + ')',
        'В этой последовательности номер встретился раньше. Сравните обе формулы.', f, [previous, f]);
    } else {
      if (number < sequence.max) report('order', 'Номер вне порядка',
        'Номер (' + f.number + ') меньше предыдущего максимума. Проверьте порядок формул.', f, [sequence.last, f]);
      sequence.seen.set(number, f);
    }
    if (number > sequence.max) { sequence.max = number; sequence.last = f; }
  }
  // Inspect gaps after collecting the entire series: 1,3,2 is an order
  // problem, not a missing 2. Never enumerate the integers in a large gap.
  for (const sequence of sequences.values()) {
    let last = 0, prior;
    for (const [value,f] of [...sequence.seen].sort(([a],[b]) => a-b)) {
      if (value > last+1) {
        const prefix = f.number.slice(0, -String(value).length);
        const label = '(' + prefix + (last+1) + ')' + (value > last+2 ? ' – (' + prefix + (value-1) + ')' : '');
        report('gap', 'Возможный пропуск ' + label,
          'В распознанной последовательности нет этого номера или диапазона. Разрешите пропуск, если он предусмотрен.',
          f, prior ? [prior, f] : [f]);
      }
      last = value;
      prior = f;
    }
  }
  const schemes = new Set(numbers.filter(f=>f.valid).map(f=>f.scheme));
  return { findings, summary:'Основной текст. Полей нумерации FormulaWeave — ' + numbers.length +
    ', ссылок — ' + facts.filter(f=>f.kind==='ref').length + '. Ручные подписи проверяются отдельно.' +
    (schemes.size>1 ? ' Встречаются разные схемы. Сверьте границы вручную.' : '') +
    (truncated ? ' Показаны первые ' + limit + ' замечаний.' : '') +
    (readOnly ? ' Копия доступна только для чтения.' : '') };
}
