import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { parseFormula, serializeFormula } from '../../src/core/index.js';
import { checkedOMML } from '../../src/docx/sample.js';
import { formulaDocx, openDocx, searchOmml } from '../../src/docx/index.js';
import { exportDraft, makeDraft } from '../../src/ui/model.js';

const tex = String.raw;
const documentXml = bytes => strFromU8(unzipSync(bytes)['word/document.xml']);

function exported(input) {
  const draft = makeDraft(input, 'latex');
  assert.equal(draft.source, input);
  assert.ok(draft.ready);
  const output = exportDraft(draft, 'omml');
  const xml = checkedOMML(output.tree);
  assert.equal(output.text, xml);
  const bytes = formulaDocx(output.tree);
  assert.ok(documentXml(bytes).includes(xml));
  const file = openDocx(bytes);
  assert.equal(file.objects.length, 1);
  assert.equal(file.objects[0].omml, xml);
  const restored = parseFormula(file.objects[0].omml, 'omml');
  assert.deepEqual(restored.warnings, []);
  assert.equal(checkedOMML(restored.tree), xml);
  assert.deepEqual(serializeFormula(restored.tree, 'omml'), { text: xml, warnings: [] });
  assert.equal(documentXml(file.exportCopy()), documentXml(bytes));
  return { bytes, xml, file, warnings: output.warnings };
}

test('две прямые буквы в числителе сохраняют позиции при изменении знаменателя', () => {
  const { bytes, xml, file } = exported(tex`M=\frac{42\,\mathrm{kg}}{t}`);
  assert.equal((xml.match(/<m:sty m:val="p"\/>/g) ?? []).length, 2);
  assert.match(xml, /<m:num>.*<m:t>42<\/m:t>.*<m:t xml:space="preserve"> <\/m:t>.*<m:t>k<\/m:t>.*<m:t>g<\/m:t>.*<\/m:num>/);
  for (const search of [query => file.search(query), query => searchOmml(xml, query)]) {
    assert.equal(search({ text: 'kg', role: 'numerator' }).length, 1);
    assert.equal(search({ text: 'kg', role: 'denominator' }).length, 0);
    for (const letter of ['k', 'g']) {
      assert.equal(search({ symbol: letter }).length, 0);
      const [hit] = search({ symbol: letter, includeSkipped: true });
      assert.equal(hit.role, 'numerator');
      assert.equal(hit.canReplace, false);
      assert.match(hit.readOnly, /Часть слова/);
    }
  }
  const [k] = file.search({ symbol: 'k', includeSkipped: true });
  assert.throws(() => file.plan([{ target: k, text: 'z' }]), /Часть слова/);
  const [target] = file.search({ symbol: 't', role: 'denominator' });
  assert.equal(target.canReplace, true);
  const edit = file.plan([{ target, text: 'v' }]);
  assert.equal(edit.total, 1);
  file.apply(edit);
  const edited = file.exportCopy();
  assert.equal(documentXml(edited), documentXml(bytes).replace('<m:t>t</m:t>', '<m:t>v</m:t>'));
  const updated = openDocx(edited);
  assert.equal(updated.search({ symbol: 'v', role: 'denominator' }).length, 1);
  assert.equal(updated.search({ text: 'kg', role: 'numerator' }).length, 1);
  file.undo();
  assert.deepEqual(unzipSync(file.exportCopy()), unzipSync(bytes));
  file.redo();
  assert.deepEqual(unzipSync(file.exportCopy()), unzipSync(edited));
});

test('независимые единицы рядом с числами и степенью проходят проверку каждого фрагмента', () => {
  for (const source of [tex`P=35\,\mathrm{Pa}`, tex`8\mathrm{кг}`, tex`\frac{9\mathrm{cm}}{2\mathrm{ms}}`,
    tex`9\,\mathrm{kg}\cdot\mathrm{m}\,\mathrm{s}^{-2}`]) {
    const { xml, warnings } = exported(source);
    assert.deepEqual(warnings, []);
    if (source.includes('^{-2}')) {
      assert.equal(searchOmml(xml, { symbol: 's', role: 'base' }).length, 1);
      assert.equal(searchOmml(xml, { symbol: '2', role: 'superscript' }).length, 1);
      assert.equal(searchOmml(xml, { text: 'kg', role: 'base' }).length, 0);
    }
  }
});

test('снятие оформления не оставляет лишнего аргумента в DOCX, предупреждение доходит до редактора', () => {
  for (const input of [
    tex`\displaystyle \frac59`, tex`\displaystyle\sum_{r=3}^{m}r^2`,
    tex`\displaystyle\lim_{u\to0}\left(1+u\right)^3=1`,
    tex`\frac{\displaystyle u-3}{v}`, tex`\textstyle q^3`,
    tex`\displaystyle\int_2^7 w\,dw`, tex`j\!+k`,
  ]) {
    const { xml, warnings } = exported(input);
    assert.match(warnings.join(' '), /размера или интервала/);
    assert.doesNotMatch(warnings.join(' '), /структура/);
    assert.doesNotMatch(xml, /displaystyle|textstyle|<m:t><\/m:t>/);
    if (input.includes('\\sum')) {
      assert.equal(searchOmml(xml, { symbol: '3', role: 'lowerLimit' }).length, 1);
      assert.equal(searchOmml(xml, { symbol: 'm', role: 'upperLimit' }).length, 1);
      assert.equal(searchOmml(xml, { symbol: '2', role: 'superscript' }).length, 1);
    }
  }
});

test('ошибка границ или незаполненный аргумент по-прежнему останавливает отдельный DOCX', () => {
  for (const input of [
    tex`u+\mathbf{p+q}`, tex`4\mathrm{A2}`, tex`5\mathrm{m/s}`, tex`5\mathrm{kg}\mathrm{m}`,
    tex`y_{\mathrm{ms}+1}`, tex`z\textstyle{}+t`, tex`\frac{q}{\!}`,
    tex`\sqrt{\displaystyle}`, tex`v_{\scriptstyle}`, tex`\sum_{r=2}^m{\!}`, tex`P_k{}^q+Q_k{}^q`,
  ]) {
    const { tree } = parseFormula(input, 'latex');
    assert.throws(() => checkedOMML(tree), /структур|знаменател|подкоренн|индекс|основан|выражение/i, input);
    assert.throws(() => formulaDocx(tree), Error, input);
  }
});
