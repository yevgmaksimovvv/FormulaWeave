// Список команд задаётся явно. Знаки и акценты берём из тех же таблиц,
// что и ядро, сохраняя различия между ϵ и ε, ϕ и φ, Π и π.
import { marks, signs } from '../core/notation.js';

const letters = (
  'alpha beta gamma delta epsilon varepsilon zeta eta theta vartheta iota kappa lambda mu nu xi pi varpi ' +
  'rho varrho sigma varsigma tau upsilon phi varphi chi psi omega Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega'
).split(' ');
const operators = (
  'ne leq geq approx equiv pm mp times div cdot in cup cap subset subseteq notin rightarrow Rightarrow ' +
  'leftarrow leftrightarrow forall exists wedge vee neg infty partial nabla hbar cdots ldots circ ast'
).split(' ');
const functions = 'sin cos tan cot arcsin arccos arctan sinh cosh tanh ln log exp'.split(' ');
const accents = 'hat vec dot ddot tilde overline underline'.split(' ');

export const docsSigns = new Map([...letters, ...operators].map(name => ['\\' + name, signs.get(name)]));
export const docsFunctions = new Set(functions.map(name => '\\' + name));
export const docsMarks = new Map(accents.map(name => ['\\' + name, marks.get(name)]));
export const docsFences = new Map([
  ['\\rbracelr', '()'], ['\\sbracelr', '[]'], ['\\bracelr', '{}'], ['\\abs', '||'],
]);
export const docsOperators = new Map([
  ['\\sumab', '∑'], ['\\prodab', '∏'], ['\\intab', '∫'], ['\\ointab', '∮'],
]);

// В названиях команд LaTeX и команд при чтении могут быть разные синонимы.
// Разрешение команды на выходе не означает, что допустима любая пара скобок.
export const docsLatex = new Set([
  ...letters, ...operators, ...functions, ...accents,
  'neq', 'le', 'ge', 'to', 'land', 'lor', 'frac', 'sqrt', 'sum', 'prod', 'int', 'oint',
  'lim', 'min', 'max', 'left', 'right', 'text', ',',
]);
