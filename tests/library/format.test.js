import assert from 'node:assert/strict';
import test from 'node:test';
import {parseFormula, serializeFormula} from '../../src/core/index.js';
import {createFormatting, withAppearance} from '../../src/library/format.js';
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

// A deliberately small API double. Each history entry has its own identity,
// even if several states project to identical OMML.
function makeDraft(source, format, options = {}) {
  const {tree, warnings} = options.tree ? options : parseFormula(source, format);
  return {source, format, tree, ready:true, context:options.context ?? null, warnings:warnings ?? []};
}
function session() {
  const history = [];
  let index = -1;
  function setDraft(source, format, options) {
    history.splice(++index, Infinity, makeDraft(source, format, options));
  }
  function setTree(tree, options) {
    setDraft(serializeFormula(tree, 'omml').text, 'omml', {tree, ...options});
  }
  return {
    setDraft, setTree, undo:() => index--, redo:() => index++,
    getDraft:() => structuredClone(history[index]), getDraftKey:() => history[index],
  };
}

test('повторное оформление, отмена, независимая вставка и последующая правка', () => {
  const editor = session();
  const format = createFormatting(editor, makeDraft);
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
  const format = createFormatting(editor, makeDraft);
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
