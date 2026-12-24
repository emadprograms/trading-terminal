import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';

vi.mock('../../src/services/market', () => ({
  marketApi: { searchMarkets: vi.fn(async () => []) },
}));
vi.mock('../../src/services/watchlist', () => ({
  watchlistApi: {
    fetchWatchlist: vi.fn(),
    getWatchlist: vi.fn(),
    addEpicToWatchlist: vi.fn(),
    removeEpicFromWatchlist: vi.fn(),
  },
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { Watchlist } from '../../src/components/Watchlist';
import { useWatchlistStore } from '../../src/store/useWatchlistStore';
import { usePriceStore } from '../../src/store/usePriceStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import { usePriorDayStore, resetPriorDayStore } from '../../src/store/usePriorDayStore';

const bar = (time: string, open: number, high: number, low: number, close: number) =>
  ({ time, open, high, low, close, volume: 1, session: '' });

describe('Watchlist gap flag', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-24T13:00:00Z'));
    resetPriorDayStore();
    useWatchlistStore.setState({ symbols: ['AAPL', 'MSFT'], remoteWatchlistId: 'L1', pendingOps: {} });
    useSettingsStore.setState({ showPriorDay: true });
    // Yesterday's range 100 to 110 for both
    const entry = { bars: [bar('2026-12-23 15:00:00', 105, 110, 100, 108)], fetchedAt: Date.now(), forDay: '2026-12-24' };
    usePriorDayStore.setState({ entries: { AAPL: entry, MSFT: entry } });
    usePriceStore.setState({ prices: {
      AAPL: { bid: 111.9, ask: 112.1, timestamp: 0, receivedAt: 0 } as any,
      MSFT: { bid: 104.9, ask: 105.1, timestamp: 0, receivedAt: 0 } as any,
    } });
  });
  afterEach(() => vi.useRealTimers());

  it('flags a symbol trading above yesterday\'s high and not one inside the range', () => {
    render(<Watchlist />);
    expect(screen.getByTestId('gap-flag-AAPL')).toHaveTextContent('Gap up');
    expect(screen.queryByTestId('gap-flag-MSFT')).toBeNull();
    act(() => { usePriceStore.setState({ prices: { ...usePriceStore.getState().prices, MSFT: { bid: 98, ask: 98.2, timestamp: 0, receivedAt: 0 } as any } }); });
    expect(screen.getByTestId('gap-flag-MSFT')).toHaveTextContent('Gap down');
  });

  it('the Yesterday\'s High/Low/Close switch also hides the flag', () => {
    useSettingsStore.setState({ showPriorDay: false });
    render(<Watchlist />);
    expect(screen.queryByTestId('gap-flag-AAPL')).toBeNull();
  });
});
