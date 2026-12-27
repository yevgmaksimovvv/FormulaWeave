// Translate only commands in the trusted renderer dialect. In MathLive 0.111
// \bm is upright bold, \mathbfit is bold italic and \mathnormal is italic.
// Tokenize escaped backslashes too, so a matrix row separator is not a command.
const fieldCommands = { '\\boldsymbol':'\\mathbfit' };
const modelCommands = { '\\bm':'\\mathbf', '\\mathbfit':'\\boldsymbol', '\\mathnormal':'\\mathit' };
const translate = (text, map) => text.replace(/\\(?:[A-Za-z]+|.)/gsu, command => map[command] ?? command);
export const toField = text => translate(text, fieldCommands);
// MathLive uses text-only spellings after a visual edit. In particular \!
// represents a literal exclamation inside \text but spacing in mathematics.
// Preserve the latter and never decode arbitrary commands from the source.
const textSymbols = {
  '\\!':'!', '\\euro':'€', '\\textsterling':'£', '\\ldots':'…', '\\textbullet':'•',
};
export function fromField(text) {
  const value = translate(text, modelCommands);
  if (!value.includes('\\text{')) return value;
  let depth = 0;
  return value.replace(/\\text\{|\\(?:[A-Za-z]+|.)|[{}]/gsu, token => {
    if (token === '\\text{' || depth && token === '{') depth++;
    else if (depth && token === '}') depth--;
    return depth ? textSymbols[token] ?? token : token;
  });
}
