import { breakevenDue, breakevenProblem, DEFAULT_BREAKEVEN_AT_R, firstStopDistance, stopAtBreakeven } from '../src/lib/autoBreakeven';
import { mapActivitiesToExecutions, mapRawPosition, parseCapitalUtc } from '../src/store/tradeSync';
import type { Position } from '../src/types/trade';
import type { BreakevenLedger, BreakevenStatus } from './breakeven-ledger';
import { createBrokerStream, type WatcherLog } from './broker-stream';
import type { StateStore } from './state-store';

/**
 * Automatic breakeven on DEMO, from the server itself, so it works with no page open.
 *
 * While the option is on (Settings > Orders, read from the saved setup) it follows the open
 * positions of the DEMO account the terminal is on. Once a trade is up enough (autoBreakeven.ts)
 * its stop goes to the entry price, once per trade (breakeven-ledger.ts).
 *
 * It changes the broker in one place only, moveStop(): PUT /positions/{id} with the entry price as
 * the stop. It has no code that opens or closes anything, and no LIVE address (broker-stream.ts).
 */

const TICK_MS = 250;
export const POLL_MS = 5_000;
/** The alert watcher logs in at 5 seconds, and one login per second is allowed. */
export const START_DELAY_MS = 8_000;
const RETRY_MAX_MS = 60_000;
/** A connection that is being made is not a problem yet. */
export const PROBLEM_AFTER_MS = 45_000;
const REST_MS = 3_000;
const HISTORY_TRIES = 3;
const VERIFY_READS = 4;
const VERIFY_PAUSE_MS = 700;

export interface BreakevenDeps {
  store: StateStore;
  ledger: BreakevenLedger;
  log: WatcherLog;
  /** Tell the trader. Called once per moved stop, and once when a stop could not be moved. */
  announce: (message: string) => void;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
}

/** A position with what the page leaves out, and what a change to its stop must not lose. */
interface Held { position: Position; guaranteed: boolean; trailing: boolean; openedAt: number | null }

const wait = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
const round5 = (n: number) => parseFloat(n.toFixed(5));
const same = (a: number | undefined | null, b: number) => typeof a === 'number' && Math.abs(a - b) < 1e-5;

function readHeld(raw: any): Held | null {
  const position = mapRawPosition(raw);
  if (!position || !(position.entryPrice > 0) || !position.epic || !/^(BUY|SELL)$/.test(position.direction)) return null;
  const p = raw.position ?? raw;
  return { position, guaranteed: p.guaranteedStop === true, trailing: p.trailingStop === true, openedAt: parseCapitalUtc(p.createdDateUTC) ?? null };
}

export function startBreakevenWatcher(deps: BreakevenDeps): { stop: () => void; status: () => BreakevenStatus } {
  const { store, ledger, log } = deps;
  let stopped = false;
  let held: Held[] = [];
  const prices = new Map<string, { bid: number; ask: number; receivedAt: number }>();
  /** Deals being worked on. */
  const busy = new Set<string>();
  /** Deals just worked on: not again before this time, whatever came of it. */
  const restUntil = new Map<string, number>();
  const historyTries = new Map<string, number>();
  let polling = false;
  let polledAt = 0;
  /** Since when it should be working but is not. */
  let downSince: number | null = Date.now();
  let gaveUp = '';
  let blocked = '';

  const guarded = (run: () => void) => () => {
    // Runs inside the server that trades go through: nothing here may take that down.
    try { run(); } catch (err) { log.warn(`[breakeven] ${err instanceof Error ? err.message : err}`); }
  };

  /** The profit in times the risk at which to act, 0 while the option is off. */
  function atR(): number {
    const brackets = (store.get('orders')?.value as any)?.bracketDefaults;
    if (brackets?.autoBreakeven !== true) return 0;
    const at = brackets.breakevenAtR ?? DEFAULT_BREAKEVEN_AT_R;
    return Number.isFinite(at) && at > 0 ? at : 0;
  }

  /** Not worth following: nothing to move, or never to be moved again. */
  const canMove = ({ position, trailing }: Held) => !!position.stopLevel && !trailing && !ledger.isDone('DEMO', position.dealId);

  const stream = createBrokerStream({
    tag: '[breakeven]',
    log,
    env: deps.env,
    fetch: deps.fetch,
    WebSocket: deps.WebSocket,
    startDelayMs: START_DELAY_MS,
    retryMaxMs: RETRY_MAX_MS,
    epics: () => [...new Set(held.filter(canMove).map((h) => h.position.epic))],
    onQuote: (epic, bid, ask) => { prices.set(epic, { bid, ask, receivedAt: Date.now() }); guarded(() => judge(epic))(); },
    onLogin: async (accountId) => {
      const wanted = ledger.account();
      if (!wanted) throw new Error('the DEMO account is not known yet');
      if (accountId !== wanted) {
        // Only ever to the account the terminal itself is on.
        await stream!.call('/session', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accountId: wanted }) });
      }
      if ((await activeAccount()) !== wanted) throw new Error('the DEMO account of the terminal could not be selected');
      await readPositions();
      log.info(`[breakeven] running on DEMO: ${held.length} open position${held.length === 1 ? '' : 's'}.`);
    },
    onFollow: (added, dropped, all) => {
      dropped.forEach((epic) => prices.delete(epic));
      if (added.length) log.info(`[breakeven] following ${all.join(', ')}.`);
    },
    onDrop: () => { prices.clear(); held = []; polledAt = 0; },
    onGaveUp: (reason) => { gaveUp = reason; log.warn(`[breakeven] ${reason}; not running until the server restarts.`); },
  });

  // ---- reading -----------------------------------------------------------------------------

  async function read(path: string): Promise<any> {
    const res = await stream!.call(path);
    if (res.status === 401) stream!.reconnect('login expired');
    if (!res.ok) throw new Error(`Capital.com answered ${res.status}`);
    return res.json();
  }

  const activeAccount = async (): Promise<string | null> => (await read('/session'))?.accountId ?? null;

  async function fetchHeld(): Promise<Held[]> {
    const data = await read('/positions');
    if (!Array.isArray(data?.positions)) throw new Error('Capital.com sent no list of positions');
    return data.positions.map(readHeld).filter((h: Held | null): h is Held => h !== null);
  }

  /** The distance of the first stop, from the broker's record of the fill when it has one. */
  async function noteRisk({ position, openedAt }: Held): Promise<void> {
    const { dealId } = position;
    let executions: ReturnType<typeof mapActivitiesToExecutions> = [];
    if (openedAt) {
      const iso = (ms: number) => new Date(ms).toISOString().split('.')[0];
      try {
        const to = Math.min(Date.now(), openedAt + 10 * 60_000);
        const data = await read(`/history/activity?detailed=true&from=${iso(openedAt - 60_000)}&to=${iso(to)}`);
        const mine = (Array.isArray(data?.activities) ? data.activities : []).filter((a: any) => a?.dealId === dealId);
        executions = mapActivitiesToExecutions(mine, { executions: [], positions: [position] });
      } catch {
        const tries = (historyTries.get(dealId) ?? 0) + 1;
        historyTries.set(dealId, tries);
        if (tries < HISTORY_TRIES) return; // again at the next look
      }
    }
    const journal = (store.get('journal')?.value as any)?.risks?.[`DEMO:${ledger.account()}`]?.[dealId];
    const risk = firstStopDistance(position, executions, typeof journal === 'number' ? journal : undefined)
      // Nobody noted a first stop: the one it has now is the first this server sees.
      ?? (position.direction === 'BUY' ? position.entryPrice - position.stopLevel! : position.stopLevel! - position.entryPrice);
    if (risk > 0 && !stopped) ledger.setRisk('DEMO', dealId, risk);
  }

  async function readPositions(): Promise<void> {
    const now = await fetchHeld();
    if (stopped) return;
    held = now;
    polledAt = Date.now();
    for (const h of held) {
      const { position } = h;
      if (ledger.isDone('DEMO', position.dealId) || busy.has(position.dealId)) continue;
      // Already there, by hand for example: if the trader moves it back, it stays back.
      if (stopAtBreakeven(position)) ledger.finish('DEMO', position.dealId, 'already');
      else if (canMove(h) && ledger.risk('DEMO', position.dealId) === undefined) await noteRisk(h);
    }
  }

  // ---- acting ------------------------------------------------------------------------------

  function judge(epic?: string) {
    const at = atR();
    const now = Date.now();
    if (!at || stopped || blocked) return;
    for (const h of held) {
      const { position } = h;
      const { dealId } = position;
      if ((epic && position.epic !== epic) || busy.has(dealId) || now < (restUntil.get(dealId) ?? 0) || !canMove(h) || stopAtBreakeven(position)) continue;
      if (!breakevenDue(position, ledger.risk('DEMO', dealId) ?? null, at, prices.get(position.epic), now)) continue;
      const next = ledger.nextTry('DEMO', dealId, now);
      if (next === null) { giveUp(position, 'It did not work the last time.'); continue; }
      if (next > now) continue;
      busy.add(dealId);
      act(dealId, at)
        .catch((err) => log.warn(`[breakeven] ${position.epic}: ${err instanceof Error ? err.message : err}`))
        .finally(() => { busy.delete(dealId); restUntil.set(dealId, Date.now() + REST_MS); });
    }
  }

  function giveUp(position: Position, why: string) {
    ledger.finish('DEMO', position.dealId, 'gave-up');
    tell('failed', `Automatic breakeven gave up on ${position.epic} (DEMO). ${why} Check the stop yourself.`);
  }

  function tell(kind: 'moved' | 'failed', message: string) {
    log.info(`[breakeven] ${message}`);
    ledger.addEvent(kind, message);
    try { deps.announce(message); } catch { log.warn('[breakeven] the message could not be shown.'); }
  }

  /** The only change this file ever asks of the broker. */
  const moveStop = (h: Held) => stream!.call(`/positions/${encodeURIComponent(h.position.dealId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      stopLevel: round5(h.position.entryPrice),
      // What is left out of the request can be cleared by the broker.
      ...(h.position.profitLevel ? { profitLevel: h.position.profitLevel } : {}),
      ...(h.guaranteed ? { guaranteedStop: true } : {}),
    }),
  });

  async function act(dealId: string, at: number): Promise<void> {
    const account = ledger.account();
    if (!account || (await activeAccount()) !== account) {
      stream!.reconnect('it was on another account', true);
      return;
    }
    // The stop and target as they are now, not as they were at the last look.
    const fresh = (await fetchHeld()).find((h) => h.position.dealId === dealId);
    if (!fresh) return; // closed meanwhile
    held = held.map((h) => (h.position.dealId === dealId ? fresh : h));
    const { position } = fresh;
    if (stopAtBreakeven(position)) { ledger.finish('DEMO', dealId, 'already'); return; }
    const quote = prices.get(position.epic);
    if (stopped || atR() !== at || ledger.account() !== account || !canMove(fresh)) return;
    if (!breakevenDue(position, ledger.risk('DEMO', dealId) ?? null, at, quote, Date.now())) return;
    if (breakevenProblem(position, quote?.bid, quote?.ask)) return;
    if (!ledger.begin('DEMO', dealId)) return;

    let why = 'The broker did not confirm it.';
    let refused = false;
    try {
      const res = await moveStop(fresh);
      const body: any = await res.json().catch(() => null);
      if (!res.ok) {
        // A 4xx is a no. Anything else may still have worked, so the positions decide.
        refused = res.status >= 400 && res.status < 500 && res.status !== 408;
        why = `The broker refused it (${String(body?.errorCode ?? res.status).slice(0, 80)}).`;
        if (res.status === 401) stream!.reconnect('login expired');
      }
    } catch {
      why = 'The broker did not answer.';
    }

    for (let i = 0; !refused && i < VERIFY_READS; i++) {
      await wait(VERIFY_PAUSE_MS);
      let now: Held[];
      try { now = await fetchHeld(); } catch { continue; }
      const after = now.find((h) => h.position.dealId === dealId);
      if (!after) return; // closed meanwhile
      if (!same(after.position.stopLevel, round5(position.entryPrice))) {
        if (same(after.position.stopLevel, position.stopLevel!)) continue;
        // Neither the old stop nor the entry: the trader changed it meanwhile, and that one stays.
        ledger.finish('DEMO', dealId, 'already');
        return;
      }
      held = held.map((h) => (h.position.dealId === dealId ? after : h));
      ledger.finish('DEMO', dealId, 'moved');
      tell('moved', `${position.epic} (DEMO) is up ${at}x the risk. Stop moved to breakeven (${round5(position.entryPrice)}).`);
      return;
    }
    if (ledger.nextTry('DEMO', dealId) === null) giveUp(position, why);
    else log.warn(`[breakeven] ${position.epic}: the stop was not moved. ${why} Trying again.`);
  }

  // ---- running -----------------------------------------------------------------------------

  function tick() {
    const now = Date.now();
    blocked = '';
    try { ledger.check(); } catch (err) { blocked = err instanceof Error ? err.message : String(err); }
    const wanted = atR() > 0 && !blocked && !!ledger.account();
    stream?.tick(wanted);
    if (!wanted) held = [];
    const up = wanted && !!stream?.isUp() && now - polledAt < 6 * POLL_MS;
    downSince = up ? null : (atR() > 0 ? downSince ?? now : null);
    if (!wanted || !stream?.isUp()) return;
    judge();
    if (polling || now - polledAt < POLL_MS) return;
    polling = true;
    readPositions()
      .then(() => stream.follow())
      .catch((err) => log.warn(`[breakeven] positions not read: ${err instanceof Error ? err.message : err}`))
      .finally(() => { polling = false; });
  }

  const stopListening = ledger.onAccount(() => stream?.reconnect('the terminal is on another account', true));
  const timer = setInterval(guarded(tick), TICK_MS);
  timer.unref?.();

  function problem(): string | null {
    if (!stream) return 'the server has no DEMO key or login';
    if (blocked) return blocked;
    if (gaveUp) return gaveUp;
    if (!ledger.account()) return 'open the terminal on DEMO once, so the server knows your account';
    if (downSince !== null && Date.now() - downSince > PROBLEM_AFTER_MS) return 'the server has no connection to Capital.com';
    return null;
  }

  return {
    stop: () => { stopped = true; clearInterval(timer); stopListening(); stream?.stop(); },
    status: () => { const on = atR() > 0; return { on, problem: on ? problem() : null }; },
  };
}
