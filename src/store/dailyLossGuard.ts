import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { Execution, Order, Position } from '../types/trade';
import { dayPnl, onlyReduces, tradingDay, type DayPnl } from '../lib/dailyLoss';
import { usePriceStore } from './usePriceStore';
import { useSessionStore } from './useSessionStore';
import { useSettingsStore } from './useSettingsStore';

/**
 * Daily loss limit (Settings > Orders, empty until the trader sets an amount).
 *
 * While the day's loss is at or over the limit every new order is refused. Once it has been there
 * for HIT_HOLD_MS the day is marked as hit, and new orders stay refused until the next New York
 * day even if the open positions recover. Raising or clearing the limit lifts it.
 * Closing always works: flatten, scratch, halve, and a market order that only reduces a position.
 */
export const HIT_HOLD_MS = 5_000;

interface LimitHit {
  /** environment:account:day it belongs to. */
  key: string;
  /** The limit that was hit. A higher one lifts the block. */
  limit: number;
}

interface DailyLossState {
  hit: LimitHit | null;
  /** The day's figures, for Settings. Refreshed by the watcher; null while no limit is set. */
  today: (DayPnl & { blocked: boolean }) | null;
}

export const useDailyLossStore = create<DailyLossState>()(
  persist((): DailyLossState => ({ hit: null, today: null }), {
    name: 'daily-loss-limit',
    storage: createJSONStorage(() => localStorage),
    partialize: (s) => ({ hit: s.hit }),
  }),
);

interface TradeSlice {
  positions: Position[];
  executions: Execution[];
  pendingOrders: Record<string, Order>;
}

export const dailyLossLimit = (): number => {
  const limit = useSettingsStore.getState?.()?.sizingRules?.dailyLossLimit;
  return typeof limit === 'number' && limit > 0 ? limit : 0;
};

const accountDay = (now: number): string => {
  const { environment, selectedAccountId } = useSessionStore.getState();
  return `${environment}:${selectedAccountId}:${tradingDay(now)}`;
};

export interface DailyLossStatus extends DayPnl {
  limit: number;
  /** The day's loss is at or over the limit right now. */
  over: boolean;
  /** New orders are refused: over now, or hit earlier today. */
  blocked: boolean;
}

/** Null while no limit is set. */
export function dailyLossStatus(trade: TradeSlice, now = Date.now()): DailyLossStatus | null {
  const limit = dailyLossLimit();
  if (!limit) return null;
  const pnl = dayPnl(trade, usePriceStore.getState().prices, now);
  const over = -pnl.total >= limit - 1e-9;
  const { hit } = useDailyLossStore.getState();
  return { ...pnl, limit, over, blocked: over || (hit?.key === accountDay(now) && limit <= hit.limit) };
}

/** Why the order is refused, or null when it may go. Never refuses an order that only reduces a position. */
export function dailyLossProblem(
  order: { epic: string; direction: 'BUY' | 'SELL'; size: number; type?: string },
  trade: TradeSlice,
  now = Date.now(),
): string | null {
  const status = dailyLossStatus(trade, now);
  if (!status?.blocked) return null;
  const pending = Object.values(trade.pendingOrders).filter(o => o.type === 'MARKET' && o.status === 'PENDING');
  if (onlyReduces(order, trade.positions, pending)) return null;
  return `Daily loss limit of $${status.limit} reached. No order was sent. New orders are blocked until midnight New York time; closing still works.`;
}

let overSince: number | null = null;
let overKey = '';

/** Runs every second while the app is open. Returns true at the moment the block starts. */
export function checkDailyLoss(trade: TradeSlice, now = Date.now()): boolean {
  const before = useDailyLossStore.getState();
  const status = dailyLossStatus(trade, now);
  if (!status) {
    overSince = null;
    if (before.today) useDailyLossStore.setState({ today: null });
    return false;
  }
  const key = `${accountDay(now)}:${status.limit}`;
  if (!status.over || key !== overKey) overSince = null;
  overKey = key;
  if (status.over) {
    overSince ??= now;
    const marked = before.hit?.key === accountDay(now) && status.limit <= before.hit.limit;
    if (!marked && now - overSince >= HIT_HOLD_MS) {
      useDailyLossStore.setState({ hit: { key: accountDay(now), limit: status.limit } });
    }
  }
  const { realized, open, total, unknownCloses, unpricedPositions, blocked } = status;
  const t = before.today;
  if (!t || t.total !== total || t.realized !== realized || t.blocked !== blocked
    || t.unknownCloses !== unknownCloses || t.unpricedPositions !== unpricedPositions) {
    useDailyLossStore.setState({ today: { realized, open, total, unknownCloses, unpricedPositions, blocked } });
  }
  return blocked && !t?.blocked;
}

/** For tests. */
export function resetDailyLoss(): void {
  overSince = null;
  overKey = '';
  useDailyLossStore.setState({ hit: null, today: null });
}
