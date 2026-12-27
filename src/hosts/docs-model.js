import { createDocumentAdapter } from './adapter.js';
import { readFormulaMessage } from '../core/records.js';

const invalid = 'Не удалось прочитать выделенную формулу.';
const refresh = 'Заново выберите формулу.';

// Канал передаёт только синтетическую формулу. Приложение не подключает
// этот адаптер к Google Docs, API вставки и отмены не предполагаются.
export function createDocsModel({ channel, timeoutMs } = {}) {
  return createDocumentAdapter({
    host: 'docs', channel, timeoutMs,
    messages: { invalid, refresh, closed: refresh, offline: refresh, timeout: refresh, render: refresh,
      unavailable: 'Нет подключения к документу.', busy: 'Дождитесь ответа.' },
    decode(body) {
      if (body.ok !== true || Object.keys(body).length !== 3 || body.formula?.version !== 1) throw Error(invalid);
      return { kind: 'formula', ...readFormulaMessage(body.formula) };
    },
  });
}
