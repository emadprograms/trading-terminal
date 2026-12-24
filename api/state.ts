import type { IncomingMessage, ServerResponse } from 'http';
import { isStateKey, sharedStateStore } from '../scripts/state-store.js';
import { notePage, notePageClosed } from '../scripts/open-pages.js';
import { sendJson } from './_security.js';

/**
 * /api/state: the trader's setup, saved on this Mac (scripts/state-store.ts). Answered locally;
 * nothing is sent to the broker.
 *
 *   GET  /api/state?since=<rev>            the parts changed after <rev>
 *   PUT  /api/state  {key, baseRev, value} save one part; 409 with the current one if it moved on
 *   POST /api/state  {browserCopy}         keep a copy of what a browser had before
 *   POST /api/state  {pageClosed: <page>}  a page was closed, so alerts have to reach the Mac itself
 *
 * Writing needs a JSON content type, which a web page on another site cannot send without the
 * browser asking this server first (and it never agrees), on top of the Host and Origin check
 * every /api call goes through.
 */

const MAX_BODY_BYTES = 8 * 1024 * 1024;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The parsed JSON body, or null after answering why it is refused. */
async function readJson(req: IncomingMessage, res: ServerResponse): Promise<Record<string, unknown> | null> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
    sendJson(res, 415, { errorCode: 'STATE_JSON_ONLY', developerMessage: 'Send JSON.' });
    return null;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= MAX_BODY_BYTES) chunks.push(chunk as Buffer);
  }
  if (size > MAX_BODY_BYTES) {
    sendJson(res, 413, { errorCode: 'STATE_TOO_LARGE', developerMessage: 'The setup is too large to save.' });
    return null;
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (isObject(body)) return body;
  } catch {
    // Answered below.
  }
  sendJson(res, 400, { errorCode: 'STATE_BAD_JSON', developerMessage: 'The body is not a JSON object.' });
  return null;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  res.setHeader('Cache-Control', 'no-store');
  const store = sharedStateStore();

  if (req.method === 'GET') {
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    notePage(req, Date.now(), (query.get('page') ?? '').slice(0, 64));
    const since = Number(query.get('since') ?? 0);
    sendJson(res, 200, store.read(Number.isSafeInteger(since) && since > 0 ? since : 0));
    return;
  }

  if (req.method === 'PUT') {
    const body = await readJson(req, res);
    if (!body) return;
    const { key, baseRev, value } = body;
    if (!isStateKey(key) || !Number.isSafeInteger(baseRev) || !isObject(value)) {
      sendJson(res, 400, { errorCode: 'STATE_BAD_REQUEST', developerMessage: 'Unknown part, or baseRev or value is missing.' });
      return;
    }
    const result = store.put(key, baseRev as number, value);
    if (result.ok) sendJson(res, 200, { rev: result.rev });
    else sendJson(res, 409, result.current);
    return;
  }

  if (req.method === 'POST') {
    const body = await readJson(req, res);
    if (!body) return;
    if (typeof body.pageClosed === 'string') {
      notePageClosed(req, body.pageClosed.slice(0, 64));
      sendJson(res, 200, { noted: true });
      return;
    }
    const copy = body.browserCopy;
    if (!isObject(copy) || !Object.keys(copy).every(isStateKey)) {
      sendJson(res, 400, { errorCode: 'STATE_BAD_REQUEST', developerMessage: 'browserCopy is missing or holds unknown parts.' });
      return;
    }
    store.saveDeviceCopy(copy);
    sendJson(res, 200, { saved: true });
    return;
  }

  res.setHeader('Allow', 'GET, PUT, POST');
  sendJson(res, 405, { errorCode: 'PROXY_METHOD_NOT_ALLOWED', developerMessage: 'Only GET, PUT and POST are allowed.' });
}
