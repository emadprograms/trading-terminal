import { useEffect, useMemo } from 'react';
import { toast } from 'sonner';
import { breakevenDue, firstStopDistance, stopAtBreakeven } from '../lib/autoBreakeven';
import { wsManager } from '../lib/ws-manager';
import { breakevenApi } from '../services/breakeven';
import { journalAccount, useJournalStore } from '../store/useJournalStore';
import { usePriceStore } from '../store/usePriceStore';
import { useSessionStore } from '../store/useSessionStore';
import { DEFAULT_BREAKEVEN_AT_R, useSettingsStore } from '../store/useSettingsStore';
import { useTradeStore } from '../store/useTradeStore';

const CHECK_MS = 1_000;
/** The server did not answer: nothing is moved without it, so ask again after this. */
export const ASK_AGAIN_MS = 10_000;

/**
 * Automatic breakeven on LIVE: moves each open position's stop to its entry once the trade is up
 * the profit set in Settings. DEMO is left to the server (useBreakevenServer.ts), so the two never
 * act on the same trade.
 *
 * Once per position: the server keeps the record, so a stop the trader moves back stays where they
 * put it, also after a reload or on another device.
 */
export function useAutoBreakeven(): void {
  const isLive = useSessionStore((s) => s.isAuthenticated && s.environment === 'LIVE');
  const setting = useSettingsStore((s) => (s.bracketDefaults?.autoBreakeven ? s.bracketDefaults.breakevenAtR ?? DEFAULT_BREAKEVEN_AT_R : 0));
  const atR = isLive ? setting : 0;
  const openEpics = useTradeStore((s) => [...new Set(s.positions.map((p) => p.epic))].sort().join('|'));

  // Every open position needs a live price, whether or not a chart shows it.
  const epics = useMemo(() => (atR > 0 && openEpics ? openEpics.split('|') : []), [atR, openEpics]);
  useEffect(() => {
    epics.forEach((epic) => wsManager.subscribe(epic));
    return () => epics.forEach((epic) => wsManager.unsubscribe(epic));
  }, [epics]);

  useEffect(() => {
    if (!(atR > 0)) return;
    let stopped = false;
    /** When to look at a position again: Infinity while it is being moved, and once it is finished. */
    const nextAt = new Map<string, number>();

    const move = async (dealId: string, epic: string) => {
      const { granted, retryAt } = await breakevenApi.begin(dealId);
      if (!granted) { nextAt.set(dealId, retryAt ?? Infinity); return; }
      // Granted, but the page moved on while asking (option off, DEMO): the try is only lost.
      if (stopped) return;
      let problem = '';
      try {
        const report = await useTradeStore.getState().moveStopToBreakeven(dealId, { notify: false });
        if (report.status === 'DONE') toast.success(`Up ${atR}x the risk. ${report.message}`);
        else problem = report.message;
      } catch (error) {
        problem = error instanceof Error && error.message ? error.message : 'The stop was not moved.';
      }
      const { gaveUp } = await breakevenApi.finish(dealId, !problem);
      if (gaveUp) toast.error(`Automatic breakeven gave up on ${epic}. ${problem}`, { duration: Infinity, closeButton: true });
      // The server says when the next try may start.
      nextAt.set(dealId, problem && !gaveUp ? Date.now() + ASK_AGAIN_MS : Infinity);
    };

    const check = () => {
      const now = Date.now();
      const { positions, executions } = useTradeStore.getState();
      const risks = useJournalStore.getState().risks[journalAccount()] ?? {};
      for (const position of positions) {
        const { dealId, epic } = position;
        if (now < (nextAt.get(dealId) ?? 0)) continue;
        const again = () => nextAt.set(dealId, Date.now() + ASK_AGAIN_MS);
        if (stopAtBreakeven(position)) {
          nextAt.set(dealId, Infinity);
          breakevenApi.already(dealId).catch(again);
          continue;
        }
        const distance = firstStopDistance(position, executions, risks[dealId]);
        if (!breakevenDue(position, distance, atR, usePriceStore.getState().prices[epic], now)) continue;
        nextAt.set(dealId, Infinity);
        move(dealId, epic).catch(again);
      }
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    return () => { stopped = true; clearInterval(timer); };
  }, [atR]);
}
