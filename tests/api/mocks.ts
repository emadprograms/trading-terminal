import { vi } from 'vitest';
import { PassThrough, Readable } from 'stream';

/** Minimal Node req/res pair for exercising the api/*.ts handlers directly. */
export function createMocks(
  options: { method?: string; url?: string; headers?: Record<string, string>; body?: string } = {},
) {
  const req = new Readable({ read() {} }) as any;
  req.method = options.method ?? 'GET';
  req.url = options.url ?? '/api/session';
  req.headers = options.headers ?? {};
  req.socket = {};
  if (options.body !== undefined) req.push(Buffer.from(options.body));
  req.push(null);

  const res = new PassThrough() as any;
  res.statusCode = 200;
  res.headers = {} as Record<string, unknown>;
  res.setHeader = vi.fn((name: string, value: unknown) => {
    res.headers[name.toLowerCase()] = value;
  });
  res.getHeader = (name: string) => res.headers[name.toLowerCase()];
  const originalEnd = res.end.bind(res);
  res.text = '';
  res.end = vi.fn((data?: string | Buffer) => {
    if (data) {
      res.text += data.toString();
      res.write(data);
    }
    originalEnd();
  });

  return { req, res };
}

/** A canned undici `request()` result whose body ends the response when piped. */
export function upstream(statusCode = 200, headers: Record<string, string> = {}, payload: unknown = {}) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', ...headers },
    body: { pipe: (dest: any) => dest.end(JSON.stringify(payload)) },
  };
}

export const corsHeaderNames = (res: any): string[] =>
  Object.keys(res.headers).filter((name) => name.startsWith('access-control-'));
