import assert from 'node:assert/strict';
import { createWordTools } from '../../src/word-tools/index.js';

// Run against the same exported DOCX module as the application. The native
// side is represented by a strict recorder that never accepts Word XML.
export async function checkAdapter(docx) {
  const formulas = docx.openDocx(docx.demoDocx()).objects.filter(row => row.kind === 'formula');
  assert.equal(formulas.length, 6);
  const items = formulas.map(({ ordinal, paragraph, table, row, column, section, number, omml, place }) => {
    const id = 'm' + ordinal;
    const offset = omml.indexOf('>T<') + 1;
    return {
      id, ordinal, paragraph, table, row, column, section, number, omml, place, readOnly: '',
      sectionId: ordinal <= 4 ? 's1' : 's10',
      slots: ordinal === 6 ? [] : [{ key: id + '.' + offset, offset, role: 'denominator', symbol: 'T' }],
    };
  });
  const calls = [];
  let damage = false;
  const client = createWordTools(async (action, data) => {
    calls.push(action);
    assert.doesNotMatch(JSON.stringify(data), /<|xmlns|FWEqu|SEQ|REF/);
    if (action === 'tools.scan') return {
      ok: true, token: 'current', items, fields: 7, pictures: 0, embedded: 0,
      numbering: { targets: [{ target: 'm1', number: '1', expected: '1' }], placement: 'below' },
    };
    if (action === 'tools.apply') {
      assert.deepEqual(data, { plan: 'plan' });
      return { ok: true, count: 4 };
    }
    assert.equal(data.token, 'current');
    if (action === 'tools.prepare') return {
      ok: true, count: data.picks.length, plan: 'plan',
      changes: data.picks.map(pick => {
        const [target, offset] = pick.split('.');
        const before = items.find(row => row.id === target).omml;
        const after = before.slice(0, +offset) + (damage ? 'X' : data.text) + before.slice(+offset + 1);
        return { target, before, after };
      }),
    };
    assert.deepEqual(data, { token: 'current', target: 'm1' });
    return { ok: true, changed: true, target: data.target };
  }, docx);

  const first = await client.refresh();
  assert.equal(first.sections.length, 2);
  assert.match(first.numbering.location, /справа/);
  const query = { sectionId: 's1', symbol: 'T', role: 'denominator', shape: 'fraction' };
  const hits = client.search(query);
  assert.equal(hits.length, 4);
  assert.equal(hits.filter(h => h.canReplace).length, 4);
  assert.equal(hits[3].item.place, 'table');
  assert.equal(client.search({ ...query, number: '3' }).length, 1);
  assert.equal(client.search({ ...query, sectionId: 's10' }).length, 1);
  const preview = await client.prepare(hits, 'τ');
  assert.equal(preview.total, 4);
  assert(preview.changes.every(c => c.before.mathml.includes('T') && c.after.mathml.includes('τ')));
  await assert.rejects(client.apply({ ...preview }));
  await client.apply(preview);
  await assert.rejects(client.apply(preview));
  const other = await client.refresh();
  await assert.rejects(client.prepare(hits, 'τ'));
  await assert.rejects(client.reference(first.numbering.targets[0]));
  await client.reference(other.numbering.targets[0]);
  const next = await client.refresh();
  await client.goto(next.items[0]);
  await client.refresh();
  damage = true;
  await assert.rejects(client.prepare(client.search(query), 'τ'));
  await assert.rejects(client.apply(preview));
  assert.equal(calls.filter(action => action === 'tools.apply').length, 1);
}

if (import.meta.main) await checkAdapter(await import('../../src/docx/index.js'));
