import { checkCopy } from './check.mjs';
import { stats } from './common.mjs';

export const routes = ['MathLive','FormulaWeave','Palette'];
const steps = ['ready','first','edited','copy','reedit'];
const expected = {ready:'',first:'2',edited:'3',copy:'3',reedit:'4'};

export function assess(trial) {
  const {events,marks,errors,writes} = trial;
  for (const step of steps) {
    const point = marks[step];
    if (!point) {
      errors.push('Missing checkpoint: ' + step);
      break;
    }
    const digit = expected[step];
    const target = digit ? '\\frac{\\sqrt{x+1}}{y-' + digit + '}' : '';
    if (point.latex !== target) errors.push('Unexpected expression at ' + step);
    if (!point.focus) errors.push('No keyboard focus at ' + step);
    if (point.canCopy !== null && point.canCopy !== !!digit) errors.push('Copy availability at ' + step);
    const actions = events.slice(0,point.count);
    point.keys = actions.filter(e => e.key).length;
    point.clicks = actions.filter(e => e.click).length;
    if (point.keys + point.clicks !== point.count) errors.push('Incomplete action trace at ' + step);
  }
  const keys = trial.route === 'Palette' ? [...'x+1','Tab',...'y-2'] :
    [...'sqrtx+1','ArrowRight',...'/y-2'];
  keys.push('Backspace','3','Backspace','4');
  const clicks = {MathLive:4,FormulaWeave:1,Palette:3};
  if (events.filter(e => e.key).map(e => e.key).join('|') !== keys.join('|') ||
      events.filter(e => e.click).length !== clicks[trial.route]) errors.push('Unexpected input sequence');
  if (events.some(e => e.key && !Number.isFinite(e.frameMs))) errors.push('No frame after keydown');
  if (writes.length !== 1) errors.push('Expected one clipboard write');
  else {
    try {
      trial.mathml = checkCopy(writes[0]);
      if (!trial.mathml.correct) errors.push('Unexpected copied MathML');
    } catch (error) {
      errors.push('Invalid MathML: ' + error.message);
    }
  }
  trial.ok = !errors.length;
  return trial;
}

export function summarize(attempts) {
  const passed = attempts.filter(t => t.ok);
  const duration = (end,start) => stats(passed.map(({marks}) =>
    marks[end].ms - (start ? marks[start].ms : 0)));
  const counts = {};
  for (const step of steps) {
    counts[step] = {};
    for (const key of ['keys','clicks','count']) {
      counts[step][key] = stats(passed.map(t => t.marks[step][key]));
    }
  }
  return {
    attempts:attempts.length, failures:attempts.length - passed.length,
    standalone:passed.filter(t => t.mathml.standalone).length, counts,
    ms:{ready:duration('ready'),first:duration('first'),entry:duration('first','ready'),
      edit:duration('edited','first'),copy:duration('copy','edited'),throughCopy:duration('copy'),
      reedit:duration('reedit','copy'),total:duration('reedit'),
      keyToFrame:stats(passed.flatMap(t => t.events.filter(e => e.key).map(e => e.frameMs)))},
  };
}
