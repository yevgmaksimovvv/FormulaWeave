import assert from 'node:assert/strict';
import { unzipSync, zipSync } from 'fflate';
import * as core from '../../src/core/index.js';
import { parseXml } from '../../src/docx/xml.js';
import { openDocx } from '../../src/docx/index.js';
import { cases, documentBytes, targetHash, verifyCopy } from '../../bench/baseline-docx.mjs';
import * as js from '../../bench/.local/index/js/service.mjs';
import * as wasm from '../../bench/.local/index/wasm/service.mjs';

const sample = cases.find(c => c.tables);
const input = documentBytes(sample);
const original = unzipSync(input);
const main = 'word/document.xml';
const query = { symbol: 'T', role: 'denominator' };
const xml = '\ufeff<?xml version="1.0"?>\r\n<r a=">">Я Δ 😀 е\u0308 𝛼\r\n' +
  '<!-- <fake/> --><?p a?><x b=\'>\'>&#x1D447;&amp;τ</x><![CDATA[<fake/>]]><y/></r>';

function offsets(parse) {
  const budget = { count: 0 };
  const doc = parse(xml, budget);
  const elements = [doc.root, ...Array.from(doc.root.childNodes).filter(n => n.nodeType === 1)];
  assert.equal(budget.count, 3);
  assert.equal(doc.text, xml);
  const spans = elements.map(el => doc.span(el));
  const { start, openEnd, contentEnd, end } = spans[1];
  assert.equal(start, xml.indexOf('<x '));
  assert.notEqual(start, Buffer.byteLength(xml.slice(0, start)));
  assert.equal(xml.slice(openEnd, contentEnd), '&#x1D447;&amp;τ');
  assert.equal(xml.slice(start, end), "<x b='>'>&#x1D447;&amp;τ</x>");
  assert.equal(elements[1].textContent, '𝑇&τ');
  return { spans, nodes: doc.nodes };
}

function rejection(fn) {
  try { fn(); } catch (error) {
    assert.ok(error instanceof Error && error.message);
    return error.message;
  }
  assert.fail('Expected rejection');
}

function check(api, engine) {
  const initial = api.indexReport();
  assert.equal(initial.engine, engine);
  const spans = offsets(api.parseXml);
  assert.deepEqual(spans, offsets(parseXml));
  const indexed = api.indexReport();
  assert.ok(indexed.calls > initial.calls);
  if (engine === 'wasm') assert.equal(indexed.bytes - initial.bytes, Buffer.byteLength(xml) + 3 * 24);
  else assert.equal(indexed.bytes, 0);

  for (const bad of [
    '', '<r>&bogus;</r>', '<r>&#xD800;</r>', '<r>\ud800</r>', '<r a="<"/>',
    '<r><x></r>', '<r><!-- a--b --></r>', '<!DOCTYPE r><r/>', '<r/>extra',
    '<?xml version="1.0" encoding="utf-16"?><r/>', '<r>'.repeat(101) + '</r>'.repeat(101),
    '<r ' + Array.from({ length: 257 }, (_, i) => 'a' + i + '=""').join(' ') + '/>',
    '<?x ' + ' '.repeat(2048) + '?><r/>',
  ]) {
    assert.equal(rejection(() => api.parseXml(bad)), rejection(() => parseXml(bad)));
  }
  assert.throws(() => api.parseXml('<r/>', { count: 240000 }), /элементов/);

  let fail = false;
  const { execute } = api.createDocxService({
    parseFormula(source, format) {
      const result = core.parseFormula(source, format);
      return { ...result, warnings: source.includes('>T<') ? ['до'] : [] };
    },
    serializeFormula(tree, format) {
      const result = core.serializeFormula(tree, format);
      if (format !== 'mathml' || !result.text.includes('>τ<')) return result;
      if (fail) throw Error('MathML');
      return { ...result, warnings: ['после'] };
    },
  });
  let state;
  function send(type, args = {}) {
    const reply = execute({ type, documentId: state?.documentId, revision: state?.revision, ...args });
    if (['open', 'confirm', 'undo', 'redo'].includes(type)) state = reply;
    return reply;
  }
  const beforeOpen = api.indexReport();
  const opened = send('open', { bytes: input.slice() });
  assert.ok(api.indexReport().calls > beforeOpen.calls);
  assert.deepEqual(opened.warnings, []);
  const { searchId, available, matchCount } = send('search', { query });
  assert.equal(available, sample.count);
  assert.equal(matchCount, available);
  const { targetIds } = send('all', { searchId });
  assert.equal(new Set(targetIds).size, sample.count);
  const edits = targetIds.map(targetId => ({ targetId, text: 'τ' }));
  const unchanged = () => assert.deepEqual(unzipSync(send('export').bytes), original);
  const first = send('prepare', { edits });
  assert.deepEqual(first.warnings, ['до', 'после']);
  const page = planId => send('page', { searchId, planId });
  const { groups, changes } = page(first.planId);
  assert.deepEqual(groups.flat().map(h => h.id), targetIds.slice(0, groups.length));
  assert.deepEqual(changes[0].before.warnings, ['до']);
  assert.deepEqual(changes[0].after.warnings, ['после']);
  assert.throws(() => send('prepare', {
    edits: [...edits.slice(0, -1), { ...edits.at(-1), text: 'xx' }],
  }));
  assert.throws(() => send('confirm', { planId: first.planId }), /План/);
  unchanged();

  fail = true;
  const failed = send('prepare', { edits });
  const view = page(failed.planId).changes[0];
  assert.deepEqual(view.before.warnings, ['до']);
  assert.equal(view.after.mathml, null);
  assert.match(view.after.warnings[0], /Предпросмотр недоступен/);
  assert.deepEqual(failed.warnings, ['до', ...view.after.warnings]);
  send('cancel', { planId: failed.planId });
  unchanged();

  fail = false;
  const { planId } = send('prepare', { edits });
  const header = input.slice();
  header[14] ^= 1;
  for (const bytes of [
    input.slice(0, -1), header,
    zipSync({ ...original, 'WORD/document.xml': original[main] }),
    zipSync({ ...original, [main]: original[main].slice(0, -1) }),
  ]) {
    assert.equal(rejection(() => send('open', { bytes })), rejection(() => openDocx(bytes)));
    unchanged();
  }
  assert.deepEqual(page(planId).changes, changes);
  const parts = [];
  for (const type of ['confirm', 'undo', 'redo']) {
    const result = send(type, { planId });
    assert.equal(result.revision, parts.length + 1);
    const bytes = send('export').bytes;
    const files = unzipSync(bytes);
    const restored = type === 'undo';
    if (restored) assert.deepEqual(files, original);
    else {
      assert.equal(result.results.applied, sample.count);
      assert.equal(verifyCopy(sample, bytes), targetHash(sample));
      assert.deepEqual(send('page', { searchId: result.results.searchId }).changes, changes);
    }
    const reopened = api.openDocx(bytes);
    assert.deepEqual(reopened.warnings, []);
    assert.equal(reopened.search(query).length, restored ? sample.count : 0);
    assert.equal(reopened.search({ ...query, symbol: 'τ' }).length, restored ? 0 : sample.count);
    parts.push(files);
  }
  return { spans, hits: groups.flat().map(({ id, ...hit }) => hit), changes, view, parts };
}

assert.deepEqual(check(wasm, 'wasm'), check(js, 'js'));
console.log('XML and DOCX parity passed');
