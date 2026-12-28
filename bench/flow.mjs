import { checkCopy } from './check.mjs';
import { stats } from './common.mjs';

export const routes = ['MathLive','FormulaWeave','Palette'];
const digits = {ready:'',first:'2',edited:'3',copy:'3',reedit:'4'};
const steps = Object.keys(digits);
const time = value => Number.isFinite(value) && value >= 0;
const click = (id,control) => ({click:id,control});
const keys = (...values) => values.map(key => ({key}));

function script(route) {
  const plain = route === 'MathLive';
  return {
    ready:plain ? [click('MATH-FIELD','field')] : [],
    first:route === 'Palette'
      ? [click('palette','Дробь'),click('palette','Корень'),...keys(...'x+1','Tab',...'y-2')]
      : keys(...'sqrtx+1','ArrowRight',...'/y-2'),
    edited:keys('Backspace','3'),
    copy:plain ? ['menu-toggle','menu-copy','menu-mathml'].map(name => click('MATH-FIELD',name))
      : [click('copyAs','copyAs')],
    reedit:keys('Backspace','4'),
  };
}

function matches(event,expected) {
  if (expected.key) return event.key === expected.key && !event.click && event.inField === true && time(event.frameMs);
  return !event.key && event.click === expected.click && event.control === expected.control;
}

export function assess(trial) {
  const {events,marks,writes,route} = trial;
  const plan = script(route);
  const stages = trial.stages = {};
  const errors = [...trial.errors];
  let reached = true, through = true, offset = 0, previous = 0;
  for (const step of steps) {
    const point = marks[step], planned = plan[step];
    const faults = (trial.faults ?? []).filter(f => f.step === step).map(f => f.message);
    const attempted = reached || !!point || faults.length > 0;
    const end = offset + planned.length;
    if (!point) {
      if (attempted) faults.push('missing checkpoint');
      reached = false;
    } else {
      const digit = digits[step];
      const target = digit ? '\\frac{\\sqrt{x+1}}{y-' + digit + '}' : '';
      if (point.latex !== target) faults.push('unexpected expression');
      if (point.focus !== true) faults.push('no keyboard focus');
      if (point.canCopy !== (route === 'MathLive' ? null : !!digit)) faults.push('copy availability');
      if (point.target !== (route === 'MathLive' ? null : 'word')) faults.push('copy target');
      if (!time(point.ms) || point.ms <= previous) faults.push('invalid checkpoint time');
      const actions = events.slice(offset,end);
      if (point.count !== end || actions.length !== planned.length ||
          (step === 'reedit' && end !== events.length)) faults.push('action count');
      if (actions.some((event,i) => !matches(event,planned[i]) || !time(event.ms) ||
          event.ms < (i ? actions[i-1].ms : previous) || event.ms > point.ms)) faults.push('action sequence');
      const captured = events.slice(0,point.count);
      const keyCount = captured.filter(e => e.key).length;
      const clickCount = captured.filter(e => e.click).length;
      if (('keys' in point && point.keys !== keyCount) || ('clicks' in point && point.clicks !== clickCount)) {
        faults.push('inconsistent action counters');
      }
      point.keys = keyCount;
      point.clicks = clickCount;
      if (point.writeCount !== Number(step === 'copy' || step === 'reedit')) faults.push('clipboard write count');
      if (step === 'copy') {
        try {
          trial.mathml = checkCopy(writes[0]);
          if (!trial.mathml.correct) faults.push('unexpected MathML');
        } catch { faults.push('invalid MathML'); }
      }
      if (step === 'reedit' && writes.length !== 1) faults.push('unexpected clipboard writes');
      previous = point.ms;
    }
    const ok = !!point && !faults.length;
    through = through && ok;
    stages[step] = {attempted,ok,through,faults};
    errors.push(...faults.map(problem => step + ': ' + problem));
    offset = end;
  }
  trial.errors = errors;
  trial.ok = through && !errors.length;
  return trial;
}

// Cumulative times require an unbroken successful prefix. A failed later
// action never invalidates an earlier observation. A single-step duration
// requires only its own two checkpoints.
const metrics = {
  ready:['ready'],first:['first'],entry:['first','ready'],edit:['edited','first'],
  copy:['copy','edited'],throughCopy:['copy'],reedit:['reedit','copy'],total:['reedit'],
};
function elapsed(trial,[end,start]) {
  const {marks,stages} = trial;
  if (!marks[end] || !stages[end].ok) return null;
  if (!start) return stages[end].through ? marks[end].ms : null;
  return marks[start] && stages[start].ok ? marks[end].ms - marks[start].ms : null;
}

export function summarize(attempts) {
  const passed = attempts.filter(t => t.ok);
  const counts = {}, stages = {}, ms = {};
  const checkpoints = {planned:attempts.length * steps.length,attempts:0,successes:0,failures:0,skipped:0,faults:0};
  for (const step of steps) {
    const started = attempts.filter(t => t.stages[step].attempted);
    const successes = started.filter(t => t.stages[step].ok).length;
    const through = started.filter(t => t.stages[step].through && t.marks[step]);
    stages[step] = {attempts:started.length,successes,failures:started.length - successes,
      skipped:attempts.length - started.length,through:through.length,
      faults:started.reduce((sum,t) => sum + t.stages[step].faults.length,0)};
    for (const key of ['attempts','successes','failures','skipped','faults']) checkpoints[key] += stages[step][key];
    counts[step] = {};
    for (const key of ['keys','clicks','count']) {
      counts[step][key] = stats(through.map(t => t.marks[step][key]));
    }
  }
  for (const [metric,interval] of Object.entries(metrics)) {
    ms[metric] = stats(attempts.map(t => elapsed(t,interval)).filter(v => v !== null));
  }
  const presses = attempts.flatMap(t => t.events.filter(e => e.key));
  ms.keyToFrame = stats(presses.map(e => e.frameMs).filter(time));
  return {
    attempts:attempts.length, successes:passed.length, failures:attempts.length - passed.length,
    standalone:attempts.filter(t => t.stages.copy.ok && t.mathml.standalone).length,
    checkpoints,stages,counts,ms,missingFrames:presses.length - ms.keyToFrame.n,
  };
}

export function paired(trials) {
  const rounds = new Map();
  for (const trial of trials) {
    const {round,route} = trial;
    if (!Number.isSafeInteger(round) || round < 1 || !routes.includes(route)) throw Error('Invalid round or route');
    if (!rounds.has(round)) rounds.set(round,new Map());
    const group = rounds.get(round);
    if (group.has(route)) throw Error('Duplicate route in round ' + round);
    group.set(route,trial);
  }
  const comparisons = [];
  for (const [i,left] of routes.entries()) for (const right of routes.slice(i+1)) {
    const ms = {};
    for (const [metric,interval] of Object.entries(metrics)) {
      const delta = [];
      for (const group of rounds.values()) {
        if (!group.has(left) || !group.has(right)) continue;
        const a = elapsed(group.get(left),interval), b = elapsed(group.get(right),interval);
        if (a !== null && b !== null) delta.push(a-b);
      }
      const {n,median} = stats(delta,{signed:true});
      ms[metric] = {n,median,excluded:rounds.size-n,leftWins:delta.filter(x => x < 0).length,
        rightWins:delta.filter(x => x > 0).length,ties:delta.filter(x => x === 0).length};
    }
    comparisons.push({left,right,rounds:rounds.size,ms});
  }
  return comparisons;
}
