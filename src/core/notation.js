// Первое имя знака используется при выводе. Остальные — допустимые варианты ввода.
export const signs = new Map(Object.entries({
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ϵ', varepsilon: 'ε', zeta: 'ζ',
  eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', varkappa: 'ϰ', lambda: 'λ',
  mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ', rho: 'ρ', varrho: 'ϱ',
  sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'ϕ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ',
  Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  pm: '±', mp: '∓', times: '×', cdot: '⋅', div: '÷', ast: '∗', star: '⋆', circ: '∘',
  bullet: '∙', otimes: '⊗', oplus: '⊕', odot: '⊙', degree: '°', perp: '⊥', parallel: '∥',
  infty: '∞', partial: '∂', nabla: '∇', hbar: 'ℏ', ell: 'ℓ', Re: 'ℜ', Im: 'ℑ', aleph: 'ℵ',
  leq: '≤', geq: '≥', neq: '≠', le: '≤', ge: '≥', ne: '≠', equiv: '≡', approx: '≈',
  simeq: '≃', sim: '∼', cong: '≅', propto: '∝', ll: '≪', gg: '≫', prec: '≺', succ: '≻',
  in: '∈', notin: '∉', ni: '∋', forall: '∀', exists: '∃', nexists: '∄', neg: '¬',
  subset: '⊂', supset: '⊃', subseteq: '⊆', supseteq: '⊇', emptyset: '∅', varnothing: '∅',
  cap: '∩', cup: '∪', land: '∧', lor: '∨', wedge: '∧', vee: '∨', setminus: '∖', mid: '∣',
  to: '→', rightarrow: '→', leftarrow: '←', leftrightarrow: '↔', mapsto: '↦', Rightarrow: '⇒',
  Leftarrow: '⇐', Leftrightarrow: '⇔', implies: '⇒', iff: '⇔', uparrow: '↑', downarrow: '↓',
  cdots: '⋯', ldots: '…', dots: '…', vdots: '⋮', ddots: '⋱', angle: '∠', triangle: '△',
  prime: '′', dprime: '″', therefore: '∴', because: '∵', colon: ':',
  sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', iiint: '∭', oint: '∮', oiint: '∯',
  oiiint: '∰', bigcup: '⋃', bigcap: '⋂', bigvee: '⋁', bigwedge: '⋀', bigoplus: '⨁',
  bigotimes: '⨂', bigodot: '⨀', biguplus: '⨄', bigsqcup: '⨆',
}));

export const functions = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh',
  'tanh', 'coth', 'log', 'ln', 'lg', 'exp', 'det', 'dim', 'ker', 'arg', 'deg', 'gcd',
  'lim', 'limsup', 'liminf', 'min', 'max', 'inf', 'sup', 'Pr', 'mod',
]);
export const withLimits = new Set(['lim', 'limsup', 'liminf', 'max', 'min', 'inf', 'sup']);
export const isBinaryMod = node => node?.type === 'symbol' && node.kind === 'operator' && node.value === 'mod';
export const isPrime = value => value === "'" || value === '′' || value === '″';

export const asciiSigns = new Map(Object.entries({
  '<=': '≤', '>=': '≥', '!=': '≠', '==': '=', '->': '→', '<-': '←',
  '=>': '⇒', '<=>': '⇔', '<->': '↔', '+-': '±', '...': '…', '*': '⋅', oo: '∞',
}));

export const marks = new Map(Object.entries({
  hat: '\u0302', widehat: '\u0302', check: '\u030c', tilde: '\u0303', widetilde: '\u0303',
  vec: '\u20d7', dot: '\u0307', ddot: '\u0308', dddot: '\u20db', ddddot: '\u20dc',
  bar: '\u0304', breve: '\u0306', acute: '\u0301', grave: '\u0300',
  overline: '¯', underline: '̲', overbrace: '⏞', underbrace: '⏟', overparen: '⏜',
  underparen: '⏝', overrightarrow: '→', overleftarrow: '←', overleftrightarrow: '↔',
}));

export const glyphs = new Map(Object.entries({
  '\u0302': '^', '\u030c': 'ˇ', '\u0303': '~', '\u20d7': '→', '\u0307': '˙', '\u0308': '¨',
  '\u20db': '⃛', '\u20dc': '⃜', '\u0304': '¯', '\u0306': '˘', '\u0301': '´', '\u0300': 'ˋ', '̲': '_',
}));

export const styles = new Map(Object.entries({
  mathrm: 'normal', mathbf: 'bold', mathit: 'italic', boldsymbol: 'bold-italic',
  mathbb: 'double-struck', mathfrak: 'fraktur', mathcal: 'script', mathscr: 'script',
  mathsf: 'sans-serif', mathtt: 'monospace', mathnormal: 'normal', bm: 'bold-italic',
}));

export const spaces = new Map(Object.entries({
  ',': ' ', ':': ' ', ';': ' ', ' ': ' ', quad: ' ', qquad: '  ', enspace: ' ',
  thinspace: ' ', space: ' ', medspace: ' ', thickspace: ' ',
}));

export const pairs = new Map(Object.entries({
  '(': ')', '[': ']', '{': '}', '⟨': '⟩', '⌊': '⌋', '⌈': '⌉', '⟦': '⟧',
  '|': '|', '‖': '‖', '〖': '〗',
}));
export const closing = new Set(pairs.values());
export function checkDelimiter(value) {
  if (value === '' || pairs.has(value) || closing.has(value) || ['/', '∣', '↑', '↓', '<', '>'].includes(value)) return;
  throw new Error('В линейной записи разделитель должен быть одним известным знаком. Проверьте границы выражения.');
}
export const delimiters = new Map(Object.entries({
  lbrace: '{', rbrace: '}', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉',
  langle: '⟨', rangle: '⟩', lbrack: '[', rbrack: ']', lparen: '(', rparen: ')',
  Vert: '‖', vert: '|', lVert: '‖', rVert: '‖', lvert: '|', rvert: '|', '|': '‖', '{': '{', '}': '}',
}));

export const environments = new Map(Object.entries({
  matrix: ['', ''], pmatrix: ['(', ')'], bmatrix: ['[', ']'], Bmatrix: ['{', '}'],
  vmatrix: ['|', '|'], Vmatrix: ['‖', '‖'], cases: ['{', ''], gathered: ['', ''],
  aligned: ['', ''], array: ['', ''], smallmatrix: ['', ''], split: ['', ''],
}));

export const keyboardWords = new Set([
  ...functions, ...signs.keys(), ...marks.keys(), ...styles.keys(), ...environments.keys(),
  'sqrt', 'root', 'frac', 'abs', 'norm', 'binom', 'text', 'boxed', 'cancel', 'phantom', 'oo', 'eqarray',
]);

export const subChars = new Map(Array.from('₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ᵢⱼₖₗₘₙₚᵣₛₜₓₐₑₒᵤᵥ',
  (c, i) => [c, '0123456789+-=()ijklmnprstxaeouv'[i]]));
export const supChars = new Map(Array.from('⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁱⁿ',
  (c, i) => [c, '0123456789+-=()in'[i]]));

export function reverse(mapping) {
  const values = new Map();
  for (const [k, v] of mapping) if (!values.has(v)) values.set(v, k);
  return values;
}
