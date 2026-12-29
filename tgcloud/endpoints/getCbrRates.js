import { assertOwner } from '../lib/access.js';
import { fetchCbrRates } from '../lib/cbr.js';

// POST /api/getCbrRates — актуальные курсы ЦБ РФ с кэшем в KV.
// Возвращает { ok, rates: { USD, EUR, ... }, date, fetched_at, source, cached, stale }.
export default async function (_input, ctx) {
  assertOwner(ctx);
  return fetchCbrRates();
}
