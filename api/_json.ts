import type { IncomingMessage, ServerResponse } from 'http';
import { sendJson } from './_security.js';

/** Reading a JSON body, for the handlers that answer from this Mac. */

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The parsed JSON body, or null after answering why it is refused. Error codes start with `code`. */
export async function readJson(req: IncomingMessage, res: ServerResponse, code: string, maxBytes: number): Promise<Record<string, unknown> | null> {
  if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) {
    sendJson(res, 415, { errorCode: `${code}_JSON_ONLY`, developerMessage: 'Send JSON.' });
    return null;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size <= maxBytes) chunks.push(chunk as Buffer);
  }
  if (size > maxBytes) {
    sendJson(res, 413, { errorCode: `${code}_TOO_LARGE`, developerMessage: 'The request is too large.' });
    return null;
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (isObject(body)) return body;
  } catch {
    // Answered below.
  }
  sendJson(res, 400, { errorCode: `${code}_BAD_JSON`, developerMessage: 'The body is not a JSON object.' });
  return null;
}
