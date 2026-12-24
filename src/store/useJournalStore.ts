import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { Execution, Position } from '../types/trade';
import { plannedRisk, type JournalTrade } from '../lib/journal';
import { processNetting, type Trade } from '../utils/nettingEngine';
import { useSessionStore } from './useSessionStore';
import { useTradeStore } from './useTradeStore';

/**
 * The trade journal: every closed trade the app has seen, kept after it drops out of the broker's
 * look-back window, with the risk planned at the entry and the trader's note.
 *
 * Kept per environment and account (`DEMO:123`), so practice and real trades never mix.
 */
interface JournalState {
  trades: Record<string, Record<string, JournalTrade>>;
  /** Planned risk of deals still open (or not read as closed yet), from the first stop seen on them. */
  risks: Record<string, Record<string, number>>;
  setNote: (dealId: string, note: string) => void;
}

export const journalAccount = (): string => {
  const { environment, selectedAccountId } = useSessionStore.getState();
  return `${environment}:${selectedAccountId ?? ''}`;
};

export const useJournalStore = create<JournalState>()(
  persist(
    (set) => ({
      trades: {},
      risks: {},
      setNote: (dealId, note) => set((state) => {
        const account = journalAccount();
        const trade = state.trades[account]?.[dealId];
        const text = note.trim();
        if (!trade || (trade.note ?? '') === text) return state;
        const next = { ...trade, note: text };
        if (!text) delete (next as JournalTrade).note;
        return { trades: { ...state.trades, [account]: { ...state.trades[account], [dealId]: next } } };
      }),
    }),
    { name: 'trade-journal', storage: createJSONStorage(() => localStorage), partialize: ({ trades, risks }) => ({ trades, risks }) },
  ),
);

/** Remember the risk of each open position the first time it is seen with a stop on the losing side. */
export function recordRisks(positions: readonly Position[]): void {
  const account = journalAccount();
  const known = useJournalStore.getState().risks[account] ?? {};
  const added: Record<string, number> = {};
  for (const p of positions) {
    if (known[p.dealId] !== undefined) continue;
    const risk = plannedRisk(p);
    if (risk !== null) added[p.dealId] = risk;
  }
  if (Object.keys(added).length === 0) return;
  useJournalStore.setState((s) => ({ risks: { ...s.risks, [account]: { ...s.risks[account], ...added } } }));
}

/** The spread worked out for a trade holds as long as its fills are the same. */
const sameFills = (a: JournalTrade, b: { size: number; openTime: string; closeTime: string }): boolean =>
  a.size === b.size && a.openTime === b.openTime && a.closeTime === b.closeTime;

const sameTrade = (a: JournalTrade, b: JournalTrade): boolean =>
  (['epic', 'direction', 'size', 'openTime', 'closeTime', 'entryPrice', 'exitPrice', 'pnl', 'plannedRisk', 'spreadCost', 'note'] as const)
    .every((key) => a[key] === b[key]);

/** Add or correct closed trades. A note already written stays. */
export function recordTrades(trades: readonly Trade[]): void {
  const account = journalAccount();
  const { trades: all, risks: allRisks } = useJournalStore.getState();
  const known = all[account] ?? {};
  const risks = allRisks[account] ?? {};
  const changed: Record<string, JournalTrade> = {};
  for (const t of trades) {
    if (t.status !== 'CLOSED' || !t.dealId || !t.closeTime) continue;
    const before = known[t.dealId];
    const risk = before?.plannedRisk ?? risks[t.dealId]
      ?? plannedRisk({ direction: t.direction, entryPrice: t.entryPrice, size: t.maxSize, stopLevel: t.entryStop }) ?? undefined;
    const record: JournalTrade = {
      dealId: t.dealId, epic: t.epic, direction: t.direction, size: t.maxSize,
      openTime: t.openTime, closeTime: t.closeTime, entryPrice: t.entryPrice, exitPrice: t.exitPrice,
      pnl: t.realizedPnL ?? 0,
      ...(risk !== undefined ? { plannedRisk: risk } : {}),
      ...(before?.note ? { note: before.note } : {}),
    };
    if (before?.spreadCost !== undefined && sameFills(before, record)) record.spreadCost = before.spreadCost;
    if (!before || !sameTrade(before, record)) changed[t.dealId] = record;
  }
  if (Object.keys(changed).length === 0) return;
  useJournalStore.setState((s) => {
    // The risk now lives on the trade.
    const openRisks = { ...s.risks[account] };
    for (const dealId of Object.keys(changed)) delete openRisks[dealId];
    return {
      trades: { ...s.trades, [account]: { ...s.trades[account], ...changed } },
      risks: { ...s.risks, [account]: openRisks },
    };
  });
}

/** Note what the spread cost on a trade, unless the trade was corrected in the meantime. */
export function setSpreadCost(account: string, trade: JournalTrade, cost: number): void {
  useJournalStore.setState((s) => {
    const current = s.trades[account]?.[trade.dealId];
    if (!current || !sameFills(current, trade)) return s;
    return { trades: { ...s.trades, [account]: { ...s.trades[account], [trade.dealId]: { ...current, spreadCost: cost } } } };
  });
}

/** Keeps the journal up to date with the trade store. Returns a stop function. */
export function startJournal(): () => void {
  const read = (state: { executions: Execution[]; positions: Position[] }, prev?: { executions: Execution[]; positions: Position[] }) => {
    if (state.positions !== prev?.positions) recordRisks(state.positions);
    if (state.executions !== prev?.executions && state.executions.length > 0) recordTrades(processNetting(state.executions));
  };
  read(useTradeStore.getState());
  return useTradeStore.subscribe(read);
}
