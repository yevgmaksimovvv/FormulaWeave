import test from 'node:test';
import { createSession } from '../../src/session/index.js';
import { parseFormula } from '../../src/core/index.js';
import assert from 'node:assert/strict';
import { fraction, limits, row, style, symbol, text } from '../../src/core/tree.js';
import { editMatrix, matrixList } from '../../src/session/matrix.js';

const grid = (...rows) => ({type:'matrix', layout:'matrix', rows});
const edit = (tree, axis, action, row=0, column=0, index=0) =>
  editMatrix(tree, {index,row,column,axis,action});

test('матрица внутри дроби, порядок обхода и сохранность остальных ветвей', () => {
  const x = style(symbol('x'), 'bold', '#ABCDEF'), y = text('A€ B');
  const inner = grid([x,y]), outer = grid([symbol('a'),inner]);
  const lines = {...grid([symbol('z')]), layout:'equations'};
  const tree = fraction(outer,row([lines,grid([symbol('k')])]));
  const before = structuredClone(tree);
  assert.deepEqual(matrixList(tree), [outer,inner,tree.denominator.children[1]]);
  const moved = edit(tree,'column','next',0,0,1);
  assert.deepEqual(moved.tree, fraction(grid([symbol('a'),grid([y,x])]),tree.denominator));
  assert.deepEqual([moved.row,moved.column],[0,1]);
  assert.deepEqual(edit(moved.tree,'column','previous',0,1,1).tree,before);
  assert.deepEqual(tree,before);
});

test('вставка и удаление у границы, включая пустую ячейку', () => {
  const a = symbol('a'), b = symbol('b'), e = row([]);
  const tree = grid([a,e],[e,b]);
  const added = edit(tree,'row','after',1,1);
  assert.deepEqual(added.tree,grid([a,e],[e,b],[e,e]));
  assert.deepEqual([added.row,added.column],[2,1]);
  const cut = edit(added.tree,'row','remove',2,1);
  assert.deepEqual([cut.tree,cut.row,cut.column],[tree,1,1]);
  const wider = edit(tree,'column','before',0,1);
  assert.deepEqual([wider.tree,wider.column],[grid([a,e,e],[e,e,b]),1]);
  const last = edit(wider.tree,'column','remove',1,2);
  assert.deepEqual([last.tree,last.row,last.column],[grid([a,e],[e,e]),1,1]);
  for (const axis of ['row','column']) {
    for (const action of ['previous','next','remove']) {
      assert.throws(() => edit(grid([a]),axis,action));
    }
  }
});

test('общий предел ячеек учитывает соседнюю матрицу и не запрещает перестановку', () => {
  const tree = fraction(grid([symbol('a'),symbol('b')]),
    grid(Array.from({length:limits.cells-3},()=>symbol('x'))));
  const full = edit(tree,'column','after').tree;
  const before = structuredClone(full);
  assert.throws(() => edit(full,'column','after'));
  assert.deepEqual(full,before);
  assert.deepEqual(edit(full,'column','next').tree.numerator,grid([row([]),symbol('a'),symbol('b')]));
});

test('Пустая последняя строка сохраняется при применении и отмене на 4096 ячейках',()=>{
  const input='\\begin{matrix}'+'x\\\\'.repeat(4094)+'{}\\\\y\\end{matrix}';
  const session=createSession();
  session.setDraft(input,'latex');
  const moved=edit(session.current.draft.tree,'row','previous',4095,0);
  session.setTree(moved.tree,{},true);
  const draft=session.current.draft;
  assert.equal(draft.format,'latex');
  assert.ok(draft.source.endsWith('y\\\\{}\\end{matrix}'));
  assert.deepEqual(parseFormula(draft.source,'latex').tree,moved.tree);
  assert.ok(session.undo());
  assert.equal(session.current.draft.source,input);
  assert.ok(session.redo());
  assert.equal(session.current.draft.source,draft.source);
});
