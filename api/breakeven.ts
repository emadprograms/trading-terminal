import type { IncomingMessage, ServerResponse } from 'http';
import { sharedBreakeven } from '../scripts/breakeven-ledger.js';
import { readJson } from './_json.js';
import { sendJson } from './_security.js';

/**
 * /api/breakeven: automatic breakeven, between the page and the server (scripts/breakeven-watcher.ts).
 * Answered locally; nothing is sent to the broker from here.
 *
 *   GET  /api/breakeven?since=<id>    {on, problem, last, events}: is it working, what did it do
 *   POST /api/breakeven {account}     the DEMO account the terminal is on
 *   POST /api/breakeven {begin}       may this page move the stop of this LIVE deal? {granted, retryAt}
 *   POST /api/breakeven {finish, moved}  how that went; {gaveUp} says there is no try left
 *   POST /api/breakeven {already}     the stop of this LIVE deal is at breakeven: leave it from now on
 *
 * DEMO deals cannot be claimed: the server moves those itself.
 */

const ID_RE = /^[A-Za-z0-9._-]{1,80}$/;
const isId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v);

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  res.setHeader('Cache-Control', 'no-store');
  const { ledger, status } = sharedBreakeven();
  try {
    if (req.method === 'GET') {
      const since = Number(new URL(req.url ?? '/', 'http://localhost').searchParams.get('since') ?? 0);
      const state = status();
      ledger.check();
      sendJson(res, 200, { ...state, ...ledger.events(Number.isSafeInteger(since) && since >= 0 ? since : 0) });
      return;
    }
    if (req.method === 'POST') {
      const body = await readJson(req, res, 'BREAKEVEN', 4096);
      if (!body) return;
      if (isId(body.account)) {
        ledger.setAccount(body.account);
        sendJson(res, 200, { noted: true });
      } else if (isId(body.begin)) {
        const now = Date.now();
        const granted = ledger.begin('LIVE', body.begin, now);
        sendJson(res, 200, { granted, retryAt: granted ? null : ledger.nextTry('LIVE', body.begin, now) });
      } else if (isId(body.finish) && typeof body.moved === 'boolean') {
        const gaveUp = !body.moved && ledger.nextTry('LIVE', body.finish) === null;
        if (body.moved || gaveUp) ledger.finish('LIVE', body.finish, body.moved ? 'moved' : 'gave-up');
        sendJson(res, 200, { gaveUp });
      } else if (isId(body.already)) {
        ledger.finish('LIVE', body.already, 'already');
        sendJson(res, 200, { noted: true });
      } else {
        sendJson(res, 400, { errorCode: 'BREAKEVEN_BAD_REQUEST', developerMessage: 'Unknown request.' });
      }
      return;
    }
  } catch (err) {
    // The record cannot be read or written: nothing may be moved on it.
    sendJson(res, 200, { on: status().on, problem: err instanceof Error ? err.message : 'the record cannot be read', last: 0, events: [], granted: false, retryAt: Date.now() + 30_000 });
    return;
  }
  res.setHeader('Allow', 'GET, POST');
  sendJson(res, 405, { errorCode: 'PROXY_METHOD_NOT_ALLOWED', developerMessage: 'Only GET and POST are allowed.' });
}
