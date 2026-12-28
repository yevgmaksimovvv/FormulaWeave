import * as core from '../core/index.js';
import { decodeCommands } from '../clipboard/docs.js';
import { prepareFormulaCopy } from '../clipboard/index.js';
import { wordOutcome } from '../core/result.js';

const entry = 'https://formulaweave.invalid/word-exchange.html';
const isId = x => typeof x === 'string' && /^[a-f0-9]{32}$/.test(x);
const record = x => x && typeof x === 'object' && !Array.isArray(x);

// Ревизия запуска Word, язык вычитки и проверка правописания не меняют
// математическое выражение. Остальные предупреждения требуют просмотра.
function auxiliary(warning) {
  return /^Атрибут «w:rsid(?:R|RPr|Del)» у «r» опущен\.$/.test(warning) ||
    /^Свойство OMML «w:(?:lang|noProof)» опущено\. Сверьте результат с оригиналом\.$/.test(warning);
}

function copy(source) {
  if (typeof source !== 'string' || source.length > 131072) return { decline: 'invalid' };
  const input = core.parseFormula(source, 'omml');
  const output = prepareFormulaCopy(input.tree, 'docs', core);
  if (/\\begin\{/.test(output.text)) return { decline: 'matrix' };
  if (/\\binom\{/.test(output.text)) return { decline: 'binomial' };
  if (/\\(?:mathbf|bm|boldsymbol|textcolor|mathrm)\b/.test(output.text)) return { decline: 'style' };
  if (output.warnings.length || input.warnings.some(w => !auxiliary(w))) return { decline: 'review' };
  return { result: output.text };
}

// Both representations must round-trip to the same canonical output.
// Parse MathML as data only. No HTML renderer, network or clipboard access.
function common(raw) {
  if (typeof raw !== 'string' || raw.length > 1048576) return {decline:'invalid'};
  const data = JSON.parse(raw);
  if (!record(data) || Object.keys(data).length !== 2 ||
      typeof data.text !== 'string' || typeof data.html !== 'string' ||
      data.html.length > 131072 || data.text.length > 131072) return {decline:'invalid'};
  const {tree, warnings} = core.parseFormula(data.html, 'mathml');
  const math = prepareFormulaCopy(tree, 'word', core);
  const latex = prepareFormulaCopy(tree, 'latex', core);
  if (warnings.length || math.warnings.length || latex.warnings.length ||
      math.text !== data.html || (latex.text !== data.text && '\\(' + latex.text.trim() + '\\)' !== data.text)) {
    return {decline:'review'};
  }
  const omml = core.serializeFormula(tree, wordOutcome.format);
  return omml.warnings.length ? {decline:'review'} : {result:omml.text};
}

function paste(spacers, pairs) {
  if (!Array.isArray(pairs) || pairs.length > 512) return { decline: 'invalid' };
  const commands = new Map();
  for (const pair of pairs) {
    if (!Array.isArray(pair) || pair.length !== 2 || commands.has(pair[0])) return { decline: 'invalid' };
    commands.set(pair[0], pair[1]);
  }
  const tree = decodeCommands(spacers, commands);
  // Сохраняем исходную группировку, в том числе у пределов суммы и интеграла.
  const omml = core.serializeFormula(tree, wordOutcome.format);
  return omml.warnings.length ? { decline: 'review' } : { result: omml.text };
}

// Отдельная страница не имеет ни редактора, ни доступа к буферу. Запрос
// всегда начинает Word, а клиент возвращает только ответ для той же цели.
export function installExchange(win = globalThis.window) {
  if (!win || win.top !== win || win.location?.href !== entry || !win.chrome?.webview) return null;
  const host = win.chrome.webview;
  let ready = false;
  function receive({ data }) {
    if (!record(data) || !isId(data.id)) return;
    const { id, kind, token } = data;
    const size = Object.keys(data).length;
    if (!ready) {
      if (kind !== 'hello' || size !== 2) return;
      ready = true;
      host.postMessage({ id, kind: 'ready' });
      return;
    }
    if (!isId(token) || (kind !== 'copy' && kind !== 'paste')) return;
    let answer;
    try {
      if (kind === 'copy' && size === 4) answer = copy(data.omml);
      else if (kind === 'paste' && size === 4) answer = common(data.formula);
      else if (kind === 'paste' && size === 5) answer = paste(data.spacers, data.commands);
    } catch {
      // Сообщения сторонних парсеров иногда содержат исходный текст.
    }
    if (answer?.result) host.postMessage({ id, kind, token, value: answer.result });
    else host.postMessage({ id, kind: 'decline', token, value: answer?.decline ?? 'invalid' });
  }
  host.addEventListener('message', receive);
  return () => host.removeEventListener('message', receive);
}
