import { useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';
import { wsManager } from '../lib/ws-manager';
import { useTradeStore } from '../store/useTradeStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { checkDailyLoss, dailyLossStatus } from '../store/dailyLossGuard';
import { isLiveWorkingOrder } from '../store/orderConfirmation';

const CHECK_MS = 1_000;
const TOAST_ID = 'daily-loss-limit';

/** Watches the daily loss limit while one is set, and says once when it blocks new orders. */
export function useDailyLossLimit(): void {
  const active = useSettingsStore((s) => (s.sizingRules?.dailyLossLimit ?? 0) > 0);
  const openEpics = useTradeStore((s) => [...new Set(s.positions.map((p) => p.epic))].sort().join('|'));

  // Every open position needs a live price, whether or not a chart shows it.
  const epics = useMemo(() => (active && openEpics ? openEpics.split('|') : []), [active, openEpics]);
  useEffect(() => {
    epics.forEach((epic) => wsManager.subscribe(epic));
    return () => epics.forEach((epic) => wsManager.unsubscribe(epic));
  }, [epics]);

  const shown = useRef(false);
  useEffect(() => {
    const check = () => {
      const trade = useTradeStore.getState();
      if (!checkDailyLoss(trade)) {
        if (shown.current && !dailyLossStatus(trade)?.blocked) {
          shown.current = false;
          toast.dismiss(TOAST_ID);
        }
        return;
      }
      const status = dailyLossStatus(trade);
      if (!status) return;
      const resting = Object.values(trade.pendingOrders).filter(isLiveWorkingOrder).length;
      shown.current = true;
      toast.error(`Daily loss limit of $${status.limit} reached`, {
        id: TOAST_ID,
        duration: Infinity,
        closeButton: true,
        description: 'New orders are blocked until midnight New York time. Closing still works.'
          + (resting ? ` ${resting} resting order(s) can still fill. Alt+Shift+X cancels them and closes everything.` : ''),
      });
    };
    if (!active) {
      check(); // clears the figures and the notice when the limit is removed
      return;
    }
    check();
    const timer = setInterval(check, CHECK_MS);
    return () => clearInterval(timer);
  }, [active]);
}
