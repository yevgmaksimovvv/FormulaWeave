import assert from 'node:assert/strict';
import test from 'node:test';
import {parseFormula, serializeFormula} from '../../src/core/index.js';
import {createFormatting, withAppearance} from '../../src/library/format.js';
import {fromField, toField} from '../../src/ui/appearance.js';
import {createSession} from '../../src/ui/session.js';
import {makeDraft as editorDraft, prepareCopy} from '../../src/ui/model.js';

const sample = '   \\frac{\\sqrt{x+1}}{y-2}  ';

test('все четыре начертания и цвет попадают в MathLive и в каждый знак OMML', () => {
  const {tree} = parseFormula(sample, 'latex');
  for (const [variant, command, style] of [
    ['normal', 'mathrm', 'p'], ['bold', 'mathbf', 'b'],
    ['italic', 'mathit', 'i'], ['bold-italic', 'boldsymbol', 'bi'],
  ]) {
    const changed = withAppearance(tree, {variant, color:'#245BBC'});
    const visual = serializeFormula(changed, 'mathlive');
    assert.equal(visual.text, '\\textcolor{#245BBC}{\\' + command + '{' + sample.trim() + '}}');
    assert.deepEqual(parseFormula(visual.text, 'mathlive').tree, changed);
    const omml = serializeFormula(changed, 'omml');
    assert.equal(omml.text.match(new RegExp('<m:sty m:val="' + style + '"/>', 'g')).length, 6);
    assert.equal(omml.text.match(/<w:color w:val="245BBC"\/>/g).length, 6);
    assert.match(omml.text, /<m:f>.*<m:num>.*<m:rad>.*<m:den>/);
    const result = parseFormula(omml.text, 'omml').tree;
    assert.equal(result.numerator.body.children[0].variant, variant);
    assert.equal(result.denominator.children[2].color, '#245BBC');
    assert.ok(serializeFormula(changed, 'ascii').warnings.some(w => w.includes('цвет')));
    assert.ok(serializeFormula(changed, 'unicodemath').warnings.some(w => w.includes('цвет')));
  }
  assert.deepEqual(tree, parseFormula(sample, 'latex').tree);
});

test('выбор одной характеристики сохраняет другую в разных частях выражения', () => {
  const source = '\\mathbf{x}+\\textcolor[HTML]{A62244}{y}';
  const {tree} = parseFormula(source, 'latex');
  const tinted = withAppearance(tree, {color:'#245BBC'});
  const upright = withAppearance(tree, {variant:'normal'});
  assert.equal(serializeFormula(tinted, 'mathlive').text, '\\textcolor{#245BBC}{\\mathbf{x}+y}');
  assert.equal(serializeFormula(upright, 'mathlive').text, '\\mathrm{x+\\textcolor{#A62244}{y}}');
  assert.equal(serializeFormula(tree, 'latex').text, source);
  assert.deepEqual(withAppearance(tree, {}), tree);
});

function session() {
  const editor = createSession();
  editor.getDraft = () => structuredClone(editor.current.draft);
  return editor;
}

test('повторное оформление, отмена, независимая вставка и последующая правка', () => {
  const editor = session();
  const format = createFormatting(editor, editorDraft);
  const draft = editor.getDraft;
  editor.setDraft(sample, 'latex', {context:'doc.1'});
  format.apply(draft(), {variant:'bold'});
  assert.equal(draft().context, 'doc.1');
  format.apply(draft(), {color:'#245BBC'});
  const item = format.capture(draft());
  assert.deepEqual(item, {source:sample, format:'latex', variant:'bold', color:'#245BBC'});
  editor.undo();
  assert.equal(format.capture(draft()).color, null);
  editor.redo();
  assert.deepEqual(format.capture(draft()), item);
  format.insert(item);
  assert.equal(draft().context, null);
  assert.deepEqual(format.capture(draft()), item);
  format.apply(draft(), {variant:null, color:null});
  assert.equal(draft().source, sample);
  editor.setDraft('x+2', 'latex');
  format.apply(draft(), {variant:'italic'});
  assert.equal(format.capture(draft()).source, 'x+2');
  editor.undo();
  editor.undo();
  editor.undo();
  assert.deepEqual(format.capture(draft()), item);
  assert.equal(draft().context, null);
  editor.undo();
  assert.equal(draft().context, 'doc.1');
});

test('одинаковый вид не связывает два разных исходника и не скрывает подмену дерева', () => {
  const editor = session();
  const format = createFormatting(editor, editorDraft);
  const draft = editor.getDraft;
  for (const source of [sample, sample.trim()]) {
    editor.setDraft(source, 'latex');
    format.apply(draft(), {variant:'bold'});
    assert.equal(format.capture(draft()).source, source);
  }
  editor.undo();
  editor.undo();
  assert.equal(format.capture(draft()).source, sample);
  editor.setDraft('a', 'latex', {tree:parseFormula('b').tree});
  assert.throws(() => format.capture(draft()), /различаются/);
  assert.throws(() => format.capture({ready:false, error:'Заполните поле.'}), /Заполните/);
});

test('сохраняется признак риска из другой программы без текста её предупреждения', () => {
  const editor = session();
  const api = createFormatting(editor, editorDraft);
  const external = editorDraft('a+b', 'latex', {warnings:['Закрытые сведения из документа']});
  editor.setDraft('a+b', 'latex', external);
  const saved = api.capture(editor.getDraft());
  assert.equal(saved.review, true);
  assert.doesNotMatch(JSON.stringify(saved), /Закрытые сведения/);
  const reopened = api.read(saved);
  assert.match(prepareCopy(reopened.draft, 'mathml').warnings.join(' '), /Проверьте структуру/);
  assert.doesNotMatch(reopened.draft.warnings.join(' '), /Закрытые сведения/);
  assert.throws(() => api.read({...saved, source:'\\href{https://example.invalid}{a}'}), /исполняемых/);
  assert.throws(() => api.read({...saved, source:'\\frac{x}{}'}), /знаменат/);
});

test('команды MathLive переводятся отдельно от ручного LaTeX и разделителей матрицы', () => {
  const visual = String.raw`\begin{matrix}\bm{x}&\mathnormal{2}\\bm&\mathbfit{y}\end{matrix}`;
  const latex = String.raw`\begin{matrix}\mathbf{x}&\mathit{2}\\bm&\boldsymbol{y}\end{matrix}`;
  assert.equal(fromField(visual), latex);
  assert.equal(toField(latex), latex.replace('boldsymbol', 'mathbfit'));
  assert.equal(fromField('\\bmod + \\text{\\textbackslash{}bm}'), '\\bmod + \\text{\\textbackslash{}bm}');
  const editor = createSession();
  editor.setDraft('\\bm{z}', 'latex');
  assert.equal(editor.current.draft.tree.variant, 'bold-italic');
  editor.edit('\\bm{x}', true);
  assert.equal(editor.current.draft.tree.variant, 'bold');
  editor.edit('\\bm{z}');
  assert.equal(editor.current.draft.tree.variant, 'bold-italic');
  assert.equal(editor.current.draft.source, '\\bm{z}');
});

test('выбор панели переживает незавершённую визуальную правку, сброс и возврат по истории', () => {
  const editor = createSession();
  const options = {variant:'italic', color:'#245BBC'};
  editor.setDraft('x', 'latex', {context:'doc.1'});
  editor.setAppearance(options);
  editor.edit('\\frac{x}{}', true);
  assert.equal(editor.current.draft.ready, false);
  assert.equal(editor.getAppearance().color, '#245BBC');
  assert.throws(() => prepareCopy(editor.current.draft, 'omml'), /знаменател/);
  editor.edit('\\frac{x}{5}', true);
  assert.equal(editor.current.draft.ready, true);
  assert.equal(editor.current.draft.context, 'doc.1');
  assert.match(prepareCopy(editor.current.draft, 'omml').text, /m:val="i".*w:val="245BBC".*<m:t>5/);
  editor.setAppearance({color:null, variant:null});
  assert.equal(editor.current.draft.source, '\\frac{x}{5}');
  assert.equal(editor.getAppearance(), null);
  editor.undo();
  const snapshot = editor.getAppearance();
  snapshot.base.source = 'чужая строка';
  snapshot.base.warnings.push('Подмена');
  assert.equal(editor.getAppearance().base.source, '\\frac{x}{5}');
  assert.ok(!editor.getAppearance().base.warnings.includes('Подмена'));
  editor.redo();
  assert.equal(editor.getAppearance(), null);
  editor.undo();
  editor.edit('  \\mathrm{q}  ');
  assert.equal(editor.getAppearance(), null);
  assert.equal(editor.current.draft.source, '  \\mathrm{q}  ');
  assert.equal(editor.current.draft.tree.variant, 'normal');
  assert.equal(editor.canRedo, false);
});

test('одно явно оформленное обозначение при замене на число сохраняет свойства до сброса и после него', () => {
  const editor = session();
  const api = createFormatting(editor, editorDraft);
  const old = ' \\textcolor[HTML]{BB3333}{\\mathbf{x}} ';
  editor.setDraft(old, 'latex');
  editor.setAppearance({color:'#245BBC'});
  editor.edit('5', true);
  const styled = editor.current.draft;
  assert.equal(styled.tree.color, '#245BBC');
  assert.equal(styled.tree.body.variant, 'bold');
  editor.setAppearance({});
  assert.equal(editor.current.draft.tree.color, '#BB3333');
  assert.equal(editor.current.draft.tree.body.variant, 'bold');
  assert.equal(editor.current.draft.tree.body.body.value, '5');
  const template = api.capture(editor.getDraft());
  assert.deepEqual(api.read(template).draft.tree, editor.current.draft.tree);
  editor.restore();
  assert.equal(editor.current.draft.source, old);
});

test('ошибка оформления оставляет исходную формулу, контекст и точку отката без изменений', () => {
  const editor = createSession();
  editor.setDraft('x', 'latex', {context:'word.2'});
  const before = editor.current;
  for (const bad of [{variant:'unknown'}, {color:'url(a)'}, {color:'#12233'}]) {
    assert.throws(() => editor.setAppearance(bad), /цвет/);
    assert.throws(() => editor.setDraft('z', 'latex', {appearance:bad}), /цвет/);
    assert.equal(editor.current, before);
  }
  assert.equal(editor.current.draft.context, 'word.2');
});

test('привязка Word переходит на основу оформления и не затрагивает старые записи истории', () => {
  const editor = session();
  const api = createFormatting(editor, editorDraft);
  editor.setDraft(sample, 'latex');
  const previous = editor.current.draft;
  editor.setAppearance({variant:'bold', color:'#245BBC'});
  const before = editor.revision;
  const formatted = editor.current.draft.tree;
  assert.equal(editor.bindDraftContext(before - 1, 'word.stale'), false);
  assert.equal(editor.bindDraftContext(before, 'word.2'), true);
  assert.equal(editor.bindDraftContext(before, 'word.3'), false);
  assert.equal(editor.current.draft.tree, formatted);
  assert.equal(editor.current.draft.appearance.base.context, 'word.2');
  assert.equal(editor.revision, before);
  assert.equal(previous.context, null);
  const item = api.capture(editor.getDraft());
  assert.deepEqual(item, {source:sample, format:'latex', variant:'bold', color:'#245BBC'});
  editor.undo();
  assert.equal(editor.current.draft, previous);
  assert.equal(editor.current.draft.context, null);
  editor.redo();
  editor.setAppearance({});
  assert.equal(editor.current.draft.source, sample);
  assert.equal(editor.current.draft.context, 'word.2');
  editor.undo();
  editor.edit(sample.trim().replace('2', '5'), true);
  assert.equal(editor.current.draft.context, 'word.2');
  assert.equal(editor.getAppearance().variant, 'bold');
  api.insert(item);
  assert.equal(editor.current.draft.context, null);
  assert.equal(editor.current.draft.appearance.base.context, null);
  assert.equal(editor.getAppearance().base.source, sample);
  editor.undo();
  assert.equal(editor.current.draft.context, 'word.2');
  editor.redo();
  assert.equal(editor.current.draft.context, null);
});

test('привязка текущей формулы не передаётся более раннему исходнику MathML', () => {
  const editor = createSession();
  const original = '<math><mi>AB</mi><mo>+</mo><mi>x</mi></math>';
  editor.setDraft(original, 'mathml');
  editor.edit('AB+x+1', true);
  editor.setAppearance({color:'#245BBC'});
  assert.equal(editor.bindDraftContext(editor.revision, 'word.4'), true);
  editor.setAppearance({});
  assert.equal(editor.current.draft.context, 'word.4');
  assert.equal(editor.restore(), true);
  assert.equal(editor.current.draft.source, original);
  assert.equal(editor.current.draft.context, null);
});

test('подсказка о последнем знаке дроби исчезает и не переходит в экспорт и историю потерь', () => {
  for (const sign of ['+', '−', '=', '×', '÷']) {
    for (const label of ['числитель','знаменатель']) {
      const arg = 'c' + sign;
      const source = label === 'числитель' ? '\\frac{' + arg + '}{4}' : '\\frac{4}{' + arg + '}';
      const editor = createSession();
      editor.setDraft(source, 'latex');
      const original = editor.current.draft;
      assert.equal(original.ready, true);
      assert.match(original.advisory, new RegExp('Проверьте ' + label));
      assert.ok(original.advisory.includes('«' + sign + '»'));
      assert.deepEqual(original.tree, parseFormula(source,'latex').tree);
      assert.ok(!original.provenance.includes(original.advisory));
      assert.ok(!prepareCopy(original, 'omml').warnings.includes(original.advisory));
      editor.setAppearance({color:'#245BBC'});
      assert.equal(editor.current.draft.advisory, original.advisory);
      editor.edit(source.replace(arg, arg+'8'), true);
      assert.equal(editor.current.draft.advisory, '');
      assert.ok(!editor.current.draft.warnings.includes(original.advisory));
      assert.ok(!editor.current.draft.provenance.includes(original.advisory));
      editor.undo();
      assert.equal(editor.current.draft.advisory, original.advisory);
      editor.redo();
      assert.equal(editor.current.draft.advisory, '');
    }
  }
  for (const argument of ['+', '-', '=', '×', '÷', 'Na^{+}', 'Cl^{-}', '\\text{Na+}', 'a+-', 'a+8']) {
    const draft = editorDraft('\\frac{1}{'+argument+'}', 'latex');
    assert.ok(draft.ready);
    assert.equal(draft.advisory, '', argument);
  }
  assert.match(editorDraft('\\frac{\\mathbf{c-}}{y}', 'latex').advisory, /числитель/);
});

test('после замены знака с двумя свойствами сохраняется строго совпадающая запись', () => {
  const sources = [
    ['mathml', '<math><mi mathvariant="bold" mathcolor="#BB3333">x</mi></math>'],
    ['omml', serializeFormula(parseFormula('\\textcolor[HTML]{BB3333}{\\mathbf{x}}').tree, 'omml').text],
  ];
  for (const [format, source] of sources) {
    const editor = session();
    const api = createFormatting(editor, editorDraft);
    editor.setDraft(source, format);
    const original = api.capture(editor.getDraft());
    assert.equal(original.source, source);
    api.insert(original);
    editor.edit('5', true);
    const edited = editor.getDraft();
    assert.equal(edited.source, '\\textcolor[HTML]{BB3333}{\\mathbf{5}}');
    assert.deepEqual(edited.tree, parseFormula(edited.source, 'latex').tree);
    const saved = api.capture(edited);
    api.insert(saved);
    assert.deepEqual(editor.current.draft.tree, edited.tree);
    assert.equal(serializeFormula(edited.tree, 'omml').text,
      serializeFormula(parseFormula(source, format).tree, 'omml').text.replace('>x<','>5<'));
    assert.equal(api.read(original).base.source, source);

    for (const wrong of [
      '\\textcolor[HTML]{BB3333}{\\mathbf{6}}', '\\textcolor[HTML]{AA3333}{\\mathbf{5}}',
      '\\textcolor[HTML]{BB3333}{\\mathit{5}}', '\\textcolor[HTML]{BB3333}{\\mathbf{\\text{5}}}',
    ]) {
      editor.setDraft(edited.source, 'latex', {tree:parseFormula(wrong,'latex').tree});
      assert.throws(() => api.capture(editor.getDraft()), /различаются/);
    }
  }
});
