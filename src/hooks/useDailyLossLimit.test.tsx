import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { toast } from 'sonner';
import { wsManager } from '../lib/ws-manager';
import { resetDailyLoss } from '../store/dailyLossGuard';
import { usePriceStore } from '../store/usePriceStore';
import { DEFAULT_SIZING_RULES, useSettingsStore } from '../store/useSettingsStore';
import { useTradeStore } from '../store/useTradeStore';
import { useDailyLossLimit } from './useDailyLossLimit';

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetDailyLoss();
  useTradeStore.getState().resetTradeState();
});
afterEach(() => vi.useRealTimers());

const setLimit = (dailyLossLimit: number) =>
  act(() => useSettingsStore.setState({ sizingRules: { ...DEFAULT_SIZING_RULES, dailyLossLimit } }));

it('streams every open position, says once when the limit blocks, and clears the notice when it is lifted', () => {
  const subscribe = vi.spyOn(wsManager, 'subscribe').mockImplementation(() => {});
  const unsubscribe = vi.spyOn(wsManager, 'unsubscribe').mockImplementation(() => {});
  useTradeStore.setState({
    positions: [{ dealId: 'P', epic: 'NVDA', size: 10, direction: 'BUY', entryPrice: 100, timestamp: 1 }],
    pendingOrders: { w: { dealReference: 'w', dealId: 'w', epic: 'NVDA', size: 1, level: 80, type: 'LIMIT', direction: 'BUY', status: 'WORKING', timestamp: 1 } },
  });
  usePriceStore.getState().updatePrice('NVDA', 90, 90, 1);
  const { unmount } = renderHook(() => useDailyLossLimit());
  expect(subscribe).not.toHaveBeenCalled(); // no limit: nothing runs
  setLimit(100);
  expect(subscribe).toHaveBeenCalledWith('NVDA');
  act(() => { vi.advanceTimersByTime(20_000); });
  expect(toast.error).toHaveBeenCalledTimes(1);
  expect(toast.error).toHaveBeenCalledWith('Daily loss limit of $100 reached', expect.objectContaining({
    description: expect.stringContaining('1 resting order(s) can still fill'),
  }));
  setLimit(200);
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(toast.dismiss).toHaveBeenCalledTimes(1);
  unmount();
  expect(unsubscribe).toHaveBeenCalledWith('NVDA');
});
