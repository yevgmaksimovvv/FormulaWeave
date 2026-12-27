import { convertFormula } from '../../src/core/index.js';

export const omml = source => convertFormula(source, 'latex', 'omml').text;

export class Channel {
  sent = [];
  listeners = new Set();

  addEventListener(name, fn) {
    if (name !== 'message') throw new Error('Unexpected event');
    this.listeners.add(fn);
  }

  removeEventListener(name, fn) {
    if (name !== 'message') throw new Error('Unexpected event');
    this.listeners.delete(fn);
  }

  postMessage(data) {
    this.sent.push(structuredClone(data));
  }

  reply(data, id = this.sent.at(-1).id) {
    const request = this.sent.find(item => item.id === id);
    const envelope = request?.version === 1 ? { version: 1, action: request.action, windowId: 'w1', documentId: 'd1',
      ...(request.token ? { previousToken: request.token } : {}) } : {};
    this.deliver({ id, ...envelope, ...data });
  }

  deliver(data) {
    for (const listener of this.listeners) listener({ data });
  }

  select(kind, extra = {}) {
    this.reply({ ok: true, token: 'token.' + this.sent.length, kind, ...extra });
  }
}
