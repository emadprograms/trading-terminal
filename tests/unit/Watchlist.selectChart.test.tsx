import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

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
import { useWorkspaceStore } from '../../src/store/useWorkspaceStore';

const WATCHLIST_INITIAL = useWatchlistStore.getState();
const WORKSPACE_INITIAL = useWorkspaceStore.getState();

describe('Watchlist symbol click', () => {
  beforeEach(() => {
    useWatchlistStore.setState(WATCHLIST_INITIAL, true);
    useWatchlistStore.setState({ symbols: ['AAPL', 'NVDA'], remoteWatchlistId: 'L1', pendingOps: {} });
    useWorkspaceStore.setState(WORKSPACE_INITIAL, true);
    useWorkspaceStore.setState({ tickers: {}, groups: {} });
  });

  it('loads the symbol on chart 0 when no chart has been clicked yet (after a reload)', () => {
    useWorkspaceStore.setState({ selectedId: null });
    render(<Watchlist />);

    fireEvent.click(screen.getByText('NVDA'));

    expect(useWorkspaceStore.getState().tickers['0']).toBe('NVDA');
  });

  it('loads the symbol on the chart the user selected', () => {
    useWorkspaceStore.setState({ selectedId: '2' });
    render(<Watchlist />);

    fireEvent.click(screen.getByText('AAPL'));

    expect(useWorkspaceStore.getState().tickers['2']).toBe('AAPL');
    expect(useWorkspaceStore.getState().tickers['0']).toBeUndefined();
  });
});
