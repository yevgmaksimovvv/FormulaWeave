export function attachTransfer() {
  return { copy() {}, getTarget: () => 'word', forCopy: () => ({ warnings: [] }) };
}
