import { marketApi } from '../services/market';
import type { JournalTrade } from '../lib/journal';
import { fillsOf, MAX_CANDLE_AGE_MS, minuteOf, spreadAt, spreadCost } from '../lib/spreadCost';
import { journalAccount, setSpreadCost, useJournalStore } from './useJournalStore';
import { useSessionStore } from './useSessionStore';
import { useTradeStore } from './useTradeStore';

/** Works out what the spread cost on each closed trade in the journal, one trade at a time. */

/** How often new closed trades are looked for. */
const CHECK_EVERY_MS = 15_000;
/** The candle of the closing minute must be complete. */
const SETTLE_MS = 65_000;
/** Gap between two requests: the charts come first. */
const SPACING_MS = 300;
const RETRY_MS = 5 * 60_000;
const MAX_TRIES = 3;
const MINUTE_MS = 60_000;

const tries = new Map<string, { count: number; at: number }>();
let running = false;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function nextTrade(account: string, now: number): JournalTrade | undefined {
  return Object.values(useJournalStore.getState().trades[account] ?? {})
    .filter((t) => {
      if (t.spreadCost !== undefined || now - Date.parse(t.closeTime) < SETTLE_MS) return false;
      const tried = tries.get(`${account}|${t.dealId}`);
      return !tried || (tried.count < MAX_TRIES && now - tried.at >= RETRY_MS);
    })
    .sort((a, b) => b.closeTime.localeCompare(a.closeTime))[0];
}

/** Same login and account as when the work started: DEMO candles must not price a LIVE trade. */
const stillOn = (account: string) => useSessionStore.getState().isAuthenticated && journalAccount() === account;

export async function loadSpreadCosts(): Promise<void> {
  const account = journalAccount();
  if (running || !stillOn(account)) return;
  running = true;
  try {
    for (let trade = nextTrade(account, Date.now()); trade; trade = nextTrade(account, Date.now())) {
      const key = `${account}|${trade.dealId}`;
      tries.set(key, { count: (tries.get(key)?.count ?? 0) + 1, at: Date.now() });
      const fills = fillsOf(trade, useTradeStore.getState().executions);
      const spreads = new Map<number, number | null>();
      for (const { at } of fills) {
        if (spreads.has(at)) continue;
        const minute = minuteOf(at);
        try {
          const candles = await marketApi.fetchCandles(trade.epic, '1min', {
            from: new Date(minute - MAX_CANDLE_AGE_MS).toISOString(),
            to: new Date(minute + MINUTE_MS).toISOString(),
            max: 10,
          });
          spreads.set(at, spreadAt(candles, at));
        } catch (error) {
          console.warn(`[spread] No prices for ${trade.epic}:`, error);
          spreads.set(at, null);
        }
        await wait(SPACING_MS);
        if (!stillOn(account)) return;
        if (spreads.get(at) === null) break;
      }
      const cost = spreadCost(fills, (fill) => spreads.get(fill.at) ?? null);
      if (cost !== null) setSpreadCost(account, trade, cost);
    }
  } finally {
    running = false;
  }
}

/** Keeps the costs up to date while the app is open. Returns a stop function. */
export function startSpreadCosts(): () => void {
  const check = () => { loadSpreadCosts().catch((e) => console.warn('[spread]', e)); };
  check();
  const timer = setInterval(check, CHECK_EVERY_MS);
  return () => clearInterval(timer);
}

/** Test helper. */
export function resetSpreadCosts(): void {
  tries.clear();
  running = false;
}
