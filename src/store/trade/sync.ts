import { tradeApi } from '../../services/trade';
import type { Position } from '../../types/trade';
import { nextSyncSeq, isStaleSync, markSyncApplied, mapRawPosition, mergePositions, reconcilePendingOrders, mapActivitiesToExecutions, mergeExecutions, planHistoryRead, recordFullHistoryRead } from '../tradeSync';
import { type TradeState, type TradeGet, type TradeSet, tradeGeneration } from './state';

/** Reading positions, orders and fills from the broker. */

/** The full-range history read in progress, shared by callers that arrive meanwhile. */
let fullHistoryRead: { generation: number; days: number; done: Promise<void> } | null = null;

/** Read `days` days of activity history, newest first, and merge the fills found. Never rejects. */
async function readHistory(set: TradeSet, days: number): Promise<void> {
  const generation = tradeGeneration;
  try {
    const allActivities: any[] = [];
    let complete = true;

    // Capital.com API restricts the maximum date range for activity history.
    // To safely fetch multiple days without throwing 'error.invalid.daterange' or 'error.invalid.lastPeriod',
    // we fetch it in 1-day chunks using the from/to parameters.
    const formatIso = (date: Date) => date.toISOString().split('.')[0];

    for (let i = 0; i < days; i++) {
      if (generation !== tradeGeneration) return; // env/account changed: the rest is not wanted
      const toDate = new Date(Date.now() - i * 24 * 3600 * 1000);
      const fromDate = new Date(Date.now() - (i + 1) * 24 * 3600 * 1000);
      const from = formatIso(fromDate);
      const to = formatIso(toDate);

      // The merge below is additive (it never deletes history), so a failed chunk only
      // means "no new data for that day" and the remaining days are still useful.
      try {
        const chunk = await tradeApi.fetchActivityHistoryRange(from, to);
        if (Array.isArray(chunk)) {
          allActivities.push(...chunk);
          if (i === 0 && generation === tradeGeneration) set({ recentHistoryReadAt: Date.now() });
        }
      } catch (error) {
        complete = false;
        console.error(`[TradeStore] syncExecutions: activity ${from}..${to} failed, skipping chunk:`, error);
      }
    }

    if (generation !== tradeGeneration) return; // stale: env/account changed mid-flight
    if (days > 1) recordFullHistoryRead(days, complete, Date.now());
    if (allActivities.length === 0) return;

    set(state => ({
      // One execution per fill (partial closes / scale-ins stay separate); locally
      // recorded executions are replaced by their history record once it arrives.
      executions: mergeExecutions(
        state.executions,
        mapActivitiesToExecutions(allActivities, { executions: state.executions, positions: state.positions }),
      ),
    }));
  } catch (error) {
    console.error('[TradeStore] Failed to sync executions:', error);
  }
}

export const syncActions = (set: TradeSet, get: TradeGet): Pick<TradeState, 'syncPositions' | 'syncExecutions'> => ({
  syncPositions: async () => {
    // Snapshot of local state when the request is issued: anything that differs from it
    // when the response arrives was changed locally in the meantime and wins over the
    // (older) broker snapshot.
    const generation = tradeGeneration;
    const seq = nextSyncSeq();
    const { positions: positionsBefore, pendingOrders: ordersBefore } = get();

    let rawPositions: any[];
    let rawOrders: any[];
    try {
      [rawPositions, rawOrders] = await Promise.all([
        tradeApi.fetchPositions(),
        tradeApi.fetchWorkingOrders(),
      ]);
    } catch (error) {
      // A failed read says nothing about the account (429/5xx/timeout/401): keep state as-is.
      console.error('[TradeStore] syncPositions: snapshot fetch failed, keeping current state:', error);
      return;
    }

    if (generation !== tradeGeneration) return; // stale: env/account changed mid-flight

    if (isStaleSync(seq)) {
      console.warn(`[TradeStore] syncPositions: dropping stale snapshot #${seq}; a newer one was already applied.`);
      return;
    }

    try {
      const serverPositions = rawPositions
        .map(mapRawPosition)
        .filter((p): p is Position => p !== null);
      const now = Date.now();

      // No awaits between reading current state and writing it (no lost updates).
      // No EXIT executions here: a position missing from a snapshot is not a fill.
      // Real exits come from syncExecutions (activity history) or confirmed closes.
      markSyncApplied(seq);
      set(state => ({
        positions: mergePositions(serverPositions, state.positions, positionsBefore, state.closingDealIds),
        pendingOrders: reconcilePendingOrders(rawOrders, state.pendingOrders, ordersBefore, now),
      }));
    } catch (error) {
      console.error('[TradeStore] syncPositions: failed to apply snapshot, keeping current state:', error);
    }
  },

  syncExecutions: async (days) => {
    if (typeof window !== 'undefined' && (window as any).__E2E_MOCK_EXECUTIONS) {
      if (Array.isArray((window as any).__E2E_MOCK_EXECUTIONS)) {
        set({ executions: (window as any).__E2E_MOCK_EXECUTIONS });
      }
      return;
    }
    const requested = days ?? get().historyLookbackDays;
    const generation = tradeGeneration;
    const shared = fullHistoryRead;
    if (requested > 1 && shared && shared.generation === generation && shared.days >= requested) return shared.done;

    const span = planHistoryRead(requested, Date.now());
    if (span <= 1) return readHistory(set, span);
    const done: Promise<void> = readHistory(set, span).finally(() => {
      if (fullHistoryRead?.done === done) fullHistoryRead = null;
    });
    fullHistoryRead = { generation, days: span, done };
    return done;
  },
});
