import { useEffect, useMemo } from 'react';
import { toast } from 'sonner';
import { breakevenDue, firstStopDistance } from '../lib/autoBreakeven';
import { wsManager } from '../lib/ws-manager';
import { stopAtBreakeven } from '../store/trade/amendLevels';
import { journalAccount, useJournalStore } from '../store/useJournalStore';
import { usePriceStore } from '../store/usePriceStore';
import { DEFAULT_BREAKEVEN_AT_R, useSettingsStore } from '../store/useSettingsStore';
import { useTradeStore } from '../store/useTradeStore';

const CHECK_MS = 1_000;
export const RETRY_AFTER_MS = 30_000;
export const MAX_TRIES = 3;

/**
 * Moves each open position's stop to its entry once the trade is up the profit set in Settings.
 * Once per position: a stop the trader moves back afterwards stays where they put it.
 */
export function useAutoBreakeven(): void {
  const atR = useSettingsStore((s) => (s.bracketDefaults?.autoBreakeven ? s.bracketDefaults.breakevenAtR ?? DEFAULT_BREAKEVEN_AT_R : 0));
  const openEpics = useTradeStore((s) => [...new Set(s.positions.map((p) => p.epic))].sort().join('|'));

  // Every open position needs a live price, whether or not a chart shows it.
  const epics = useMemo(() => (atR > 0 && openEpics ? openEpics.split('|') : []), [atR, openEpics]);
  useEffect(() => {
    epics.forEach((epic) => wsManager.subscribe(epic));
    return () => epics.forEach((epic) => wsManager.unsubscribe(epic));
  }, [epics]);

  useEffect(() => {
    if (!(atR > 0)) return;
    const tries = new Map<string, { count: number; nextAt: number }>();
    const check = () => {
      const now = Date.now();
      const { positions, executions, moveStopToBreakeven } = useTradeStore.getState();
      const risks = useJournalStore.getState().risks[journalAccount()] ?? {};
      for (const position of positions) {
        const { dealId, epic } = position;
        const tried = tries.get(dealId) ?? { count: 0, nextAt: 0 };
        if (now < tried.nextAt || stopAtBreakeven(position)) continue;
        const distance = firstStopDistance(position, executions, risks[dealId]);
        if (!breakevenDue(position, distance, atR, usePriceStore.getState().prices[epic], now)) continue;

        const count = tried.count + 1;
        // Not again while this one is on its way, and not after it worked.
        tries.set(dealId, { count, nextAt: Infinity });
        const failed = (message: string) => {
          if (count < MAX_TRIES) tries.set(dealId, { count, nextAt: Date.now() + RETRY_AFTER_MS });
          else toast.error(`Automatic breakeven gave up on ${epic}. ${message}`, { duration: Infinity, closeButton: true });
        };
        moveStopToBreakeven(dealId, { notify: false }).then(
          (report) => {
            if (report.status === 'DONE') toast.success(`Up ${atR}x the risk. ${report.message}`);
            else failed(report.message);
          },
          (error) => failed(error?.message || 'The stop was not moved.'),
        );
      }
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    return () => clearInterval(timer);
  }, [atR]);
}
