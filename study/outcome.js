// The same review threshold as the in-session form. It does not decide correctness.
export function classify(row = {}) {
  const {
    state, first, edited, preserved, editable, route, helpReceived, elapsedMs,
  } = row ?? {};
  const checks = [first, edited, preserved, editable, route];
  const stopped = ['stuck', 'interrupted', 'technical'].includes(state);
  const started = state !== 'unavailable';
  const result = outcome => ({
    outcome,
    helpReceived: started && typeof helpReceived === 'boolean' ? helpReceived : null,
    reviewTime: started && Number.isSafeInteger(elapsedMs) && elapsedMs >= 0
      ? elapsedMs >= 86_400_000 : null,
  });

  if (!started) return result('unavailable');
  if (state === 'declined') return result('declined');
  if (!stopped && state !== 'completed') return result('unverified');
  if (!stopped && !checks.includes(false)) {
    return result(checks.every(value => value === true) ? 'success' : 'unverified');
  }
  if (first === true || edited === true) return result('partial');
  if (stopped) return result('stopped');
  return result(first === false && edited === false ? 'failed' : 'unverified');
}
