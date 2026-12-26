import test from 'node:test';
import assert from 'node:assert/strict';
import {fromField} from '../../src/ui/appearance.js';
import {makeDraft} from '../../src/ui/model.js';

const tex = String.raw;

test('при правке текста MathLive не превращает знаки в буквальные команды',()=>{
  const text = fromField(tex`\text{A\! 5\euro, 3\textsterling\ldots \textbullet \& 10\%}`);
  assert.equal(text,tex`\text{A! 5€, 3£… • \& 10\%}`);
  assert.equal(makeDraft(text,'mathlive').tree.value, 'A! 5€, 3£… • & 10%');
});

test('текстовый режим ограничен группой и учитывает экранированные скобки и обратную черту',()=>{
  const input = tex`x\!y+\text{\{a\} \textbackslash{}\! \unknown}+\ldots+\text{\!}`;
  assert.equal(fromField(input),tex`x\!y+\text{\{a\} \textbackslash{}! \unknown}+\ldots+\text{!}`);
  assert.equal(fromField(tex`\begin{matrix}p\\\text{b\!}\\x\!y\end{matrix}`),
    tex`\begin{matrix}p\\\text{b!}\\x\!y\end{matrix}`);
});
