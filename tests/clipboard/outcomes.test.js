import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../../src/core/index.js';
import { imageOutcome, resultKinds } from '../../src/core/result.js';
import { makeDraft, prepareCopy, targets } from '../../src/ui/model.js';
import { createSession } from '../../src/ui/session.js';
import { prepareFormulaCopy } from '../../src/clipboard/index.js';
import { createFormatting } from '../../src/library/format.js';
import { previewExport } from '../../src/files/model.js';
import { prepareFormulaExport } from '../../src/docx/matrix-export.js';
import { createWordClient } from '../../src/word/client.js';
import { Channel, omml } from '../word/channel.js';

const provider = (tree, target) => prepareFormulaCopy(tree, target, core);
for (const source of ['\\frac{x}{2}', '\\begin{matrix}1&\\\\3&4\\end{matrix}', '\\sum_{k=1}^{8}k']) {
  test('Копирование, шаблон, текст, изображение и ответ модели Word для ' + source, async t => {
    const draft = makeDraft(source, 'latex');
    const original = structuredClone(draft);
    for (const target of Object.keys(targets)) {
      const { outcome } = prepareCopy(draft, target, provider);
      assert.deepEqual(outcome, prepareCopy(draft, target).outcome);
      assert.deepEqual(outcome, provider(draft.tree, target).outcome);
      const converted = target === 'docs' || target === 'word';
      assert.equal(outcome.expected, converted ? resultKinds.equation : resultKinds.text);
      assert.equal(outcome.receiver, null);
      if (!converted) {
        const file = previewExport(draft, target);
        assert.equal(file.outcome.expected, resultKinds.text);
        assert.equal(file.outcome.receiver, null);
        if (target === 'mathml') {
          assert.equal(file.importOutcome.expected, resultKinds.equation);
          assert.equal(file.importOutcome.receiver, null);
        }
      }
    }

    const doc = prepareFormulaExport(draft.tree);
    assert.equal(doc.outcome.expected, resultKinds.equation);
    assert.equal(doc.outcome.receiver, null);
    const docs = prepareCopy(draft, 'docs', provider);
    if (draft.tree.type === 'matrix') {
      assert.equal(doc.writer.outcome.route, 'writer-docx');
      assert.equal(doc.writer.outcome.receiver, null);
      assert.match(docs.warnings.join(' '), /сетку/);
    }
    if (draft.tree.type === 'nary') assert.match(docs.advisory, /слагаемого/);

    const library = createFormatting(createSession(), makeDraft);
    const record = library.capture(draft);
    assert.ok(!Object.hasOwn(record, 'outcome'));
    const reopened = library.read(record);
    assert.deepEqual(reopened.draft.tree, draft.tree);
    assert.equal(reopened.outcome.expected, resultKinds.object);
    assert.equal(reopened.outcome.receiver, null);
    assert.equal(imageOutcome.expected.edit, 'replace-image');
    assert.throws(() => prepareCopy(draft, 'image', provider));
    assert.throws(() => previewExport(draft, 'image'));
    assert.deepEqual(draft, original);

    const webview = new Channel(), client = createWordClient({ webview });
    t.after(() => client.dispose());
    const request = client.selection();
    webview.select('caret');
    const { revision } = await request;
    const xml = omml(source);
    const pending = client.insert({ revision, omml: xml });
    webview.select('equation', { omml: xml, outcome: { receiver: { edit: 'in-place' } } });
    const { outcome } = await pending;
    assert.deepEqual(outcome.receiver, { kind: 'native-equation', check: 'readback', edit: null });
    assert.ok(Object.isFrozen(outcome.receiver));
    assert.equal(prepareCopy(draft, 'word', provider).outcome.receiver, null);
  });
}
