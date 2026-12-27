// Hand-built OMML inputs. No converter under test defines the reference.
export const office = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const tag = (name, body) => '<m:' + name + '>' + body + '</m:' + name + '>';
const val = (name, value) => '<m:' + name + ' m:val="' + value + '"/>';
const run = (text, style) => tag('r', (style ? tag('rPr', val('sty', style)) : '') + tag('t', text));
const arg = body => tag('e', body);
const frac = (a,b) => tag('f', tag('num',a) + tag('den',b));
const parens = body => tag('d', arg(body));
const square = x => tag('sSup', arg(run(x)) + tag('sup',run('2')));
const func = (name,body) => tag('func', tag('fName', name) + arg(body));
const grid = rows => tag('m', rows.map(row =>
  tag('mr', row.map(cell => arg(cell ? run(cell) : '')).join(''))).join(''));
function large(symbol, lower, upper, body) {
  const prop = (symbol ? val('chr',symbol) : '') + val('limLoc',symbol === '∑' ? 'undOvr' : 'subSup');
  return tag('nary', tag('naryPr',prop) + tag('sub',lower) + tag('sup',run(upper)) + arg(body));
}
const wrap = body => '<m:oMath xmlns:m="' + office + '">' + body + '</m:oMath>';
function sample(id, latex, body) {
  return {id, latex, omml:wrap(body)};
}

export const examples = [
  sample('fraction', '\\frac{\\sqrt{x+1}}{y-3}', frac(
    tag('rad',tag('radPr',val('degHide','1')) + tag('deg','') + arg(run('x+1'))), run('y-3'))),
  sample('power','a^2+b^2=c^2',square('a') + run('+') + square('b') + run('=') + square('c')),
  sample('subsup','x_{i+1}^{2}',tag('sSubSup',arg(run('x')) + tag('sub',run('i+1')) + tag('sup',run('2')))),
  sample('cuberoot','\\sqrt[3]{x+1}',tag('rad',tag('deg',run('3')) + arg(run('x+1')))),
  sample('greek','\\alpha+\\beta\\leq\\gamma',run('α+β≤γ')),
  sample('sum','\\sum_{i=1}^{n}i^2',large('∑',run('i=1'),'n',square('i'))),
  sample('integral','\\int_{0}^{1}t^2\\,dt',large('∫',run('0'),'1',square('t')) + run('\u2009dt')),
  sample('function','\\sin(\\theta)=\\frac{a}{b}',func(run('sin','p'),parens(run('θ'))) + run('=') + frac(run('a'),run('b'))),
  sample('styled','\\mathbf{v}+v',run('v','b') + run('+v')),
  sample('matrix','\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}',parens(grid([['1','2'],['3','4']]))),
  sample('padded','\\begin{matrix}p&\\\\q&r\\end{matrix}',grid([['p',''],['q','r']])),
  sample('log','\\log_{2}x',func(tag('sSub',arg(run('log','p')) + tag('sub',run('2'))),run('x'))),
];

// Negative input is checked apart from throughput. The default operator when
// m:chr is absent must also work in the reverse direction.
export const unknown = {id:'unknown', latex:'\\notacommand{x}'};
export const implicit = sample('implicit','\\int_0^1{f(t)}',large(null,run('0'),'1',run('f(t)')));

// Extra diagnostic outside the original corpus. Both encodings keep the
// two conditions on distinct rows inside the lower bound.
const rows = ['i=1','i≠k'];
const sum = lower => large('∑',lower,'n',run('i'));
export const stacked = {
  id:'stacked',latex:'\\sum_{\\substack{i=1\\\\i\\ne k}}^{n}i',
  omml:wrap(sum(tag('eqArr',rows.map(line => arg(run(line))).join('')))),
  alternate:wrap(sum(grid(rows.map(line => [line])))),
};

// Each pair changes only the spelling of an existing task. These probes are
// outside the throughput samples and do not increase the corpus denominator.
const sine = examples.find(s => s.id === 'function');
export const variants = {
  latex:[
    {label:'plain',sample:sine},
    {label:'left-right',sample:{...sine,latex:'\\sin\\left(\\theta\\right)=\\frac{a}{b}'}},
    {label:'braced',sample:{...sine,latex:'\\sin{(\\theta)}=\\frac{a}{b}'}},
  ],
  omml:[
    {label:'implicit',sample:implicit},
    {label:'explicit',sample:{...implicit,omml:implicit.omml.replace('<m:naryPr>',
      '<m:naryPr><m:chr m:val="∫"/>')}},
  ],
};
