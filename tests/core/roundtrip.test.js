import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFormula, serializeFormula, convertFormula } from '../../src/core/index.js';

const tex = String.raw;
const examples = [
  tex`\frac{\sqrt[4]{v^3+\sqrt{8}}}{w-9}`,
  tex`\sqrt{\frac{j_4}{r+2}}`,
  tex`\frac{1+\frac{r}{u}}{\frac{4+z}{s-3}}`,
  tex`s_{\beta+2}^{\theta-1}`,
  tex`\lim_{u\to 5}\frac{\cos u}{u-5}`,
  tex`\log_{13}\left(k+5\right)`,
  tex`\sum_{m=7}^{n+3}m^3`,
  tex`\prod_{p=2}^m\left(r-p\right)`,
  tex`\int_{-2}^{4}\frac{2}{r+3}\,dr`,
  tex`\iint_{V}{s^2+t^2}`,
  tex`\begin{pmatrix}7&&q\\3&9&\\&u&v\end{pmatrix}`,
  tex`\begin{vmatrix}p&\sqrt{2}\\s_{2}&u\end{vmatrix}`,
  tex`\left\lfloor\frac{q+3}{2}\right\rfloor`,
  tex`\left\langle v,w\right\rangle`,
  tex`\left|q+2\right|`,
  tex`\hat{u}+\ddot{w}+\vec{a}`,
  tex`\overline{p-4}+\underline{m}`,
  tex`\text{вес }\mu\text{, км}`,
  tex`\mathbb{N}\ni\mathbf{k}`,
  tex`\alpha+\theta\leq\gamma`,
  tex`\sqrt{p-q}=u_{r_{k}}`,
  tex`\left(\frac{m+1}{n}\right)^{v+2}`,
  tex`\sin^2 w+\cos^2 w`,
  tex`\left[0;\pi\right)`,
  tex`\boxed{k=9}+\cancel{m}+\phantom{p}`,
];

for (const format of ['latex', 'mathlive', 'mathml', 'omml', 'unicodemath', 'ascii']) {
  test(`повторный разбор ${format} сохраняет дерево ${examples.length} контрольных формул`, () => {
    for (const source of examples) {
      const expected = parseFormula(source, 'latex');
      const snapshot = structuredClone(expected.tree);
      const output = serializeFormula(expected.tree, format);
      assert.deepEqual(expected.tree, snapshot, 'Сериализация изменила исходное дерево.');
      const roundTrip = parseFormula(output.text, format);
      assert.deepEqual(roundTrip.tree, snapshot, `${source} → ${output.text}`);
      assert.deepEqual(convertFormula(source, 'latex', format), {
        ...expected, text: output.text, warnings: [...new Set([...expected.warnings, ...output.warnings])],
      });
    }
  });
}

test('повторный разбор вложенных математических конструкций с пустой матрицей', () => {
  const source = tex`\begin{matrix}&\\&\end{matrix}`;
  const initial = parseFormula(source, 'latex');
  const xml = serializeFormula(initial.tree, 'omml').text;
  assert.equal((xml.match(/<m:e>/g) ?? []).length, 4);
  const middle = convertFormula(xml, 'omml', 'mathml');
  const result = convertFormula(middle.text, 'mathml', 'unicodemath');
  assert.equal(result.text, '■(&@&)');
  assert.deepEqual(parseFormula(result.text).tree, initial.tree);
});
