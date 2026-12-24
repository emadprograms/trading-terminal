/** The page's side of /api/breakeven (api/breakeven.ts): the server on this Mac, not the broker. */

const TIMEOUT_MS = 8_000;

export interface BreakevenEvent { id: number; kind: 'moved' | 'failed'; message: string }
export interface BreakevenState { on: boolean; problem: string | null; last: number; events: BreakevenEvent[] }

async function call(query: string, body?: object): Promise<any> {
  const res = await fetch(`/api/breakeven${query}`, {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`/api/breakeven answered ${res.status}`);
  return res.json();
}

export const breakevenApi = {
  async state(since: number): Promise<BreakevenState> {
    const s = await call(`?since=${since}`);
    if (typeof s?.last !== 'number' || !Array.isArray(s.events)) throw new Error('/api/breakeven answered something else');
    return { on: s.on === true, problem: typeof s.problem === 'string' ? s.problem : null, last: s.last, events: s.events };
  },
  /** The DEMO account the terminal is on, for the server to follow. */
  async account(account: string): Promise<void> { await call('', { account }); },
  /** Ask to move the stop of a LIVE deal. Only one page is ever told yes; `retryAt` null means never again. */
  async begin(dealId: string): Promise<{ granted: boolean; retryAt: number | null }> {
    const s = await call('', { begin: dealId });
    return { granted: s?.granted === true, retryAt: typeof s?.retryAt === 'number' ? s.retryAt : null };
  },
  async finish(dealId: string, moved: boolean): Promise<{ gaveUp: boolean }> {
    return { gaveUp: (await call('', { finish: dealId, moved }))?.gaveUp === true };
  },
  /** At breakeven by hand: if the trader moves it back, it stays back. */
  async already(dealId: string): Promise<void> { await call('', { already: dealId }); },
};
