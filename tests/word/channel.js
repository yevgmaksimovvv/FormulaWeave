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
    for (const listener of this.listeners) listener({ data: { id, ...data } });
  }

  select(kind, extra = {}) {
    this.reply({ ok: true, token: 'token.' + this.sent.length, kind, ...extra });
  }
}
