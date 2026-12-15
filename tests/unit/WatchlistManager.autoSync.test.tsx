import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act } from '@testing-library/react';

vi.mock('../../src/lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock('../../src/lib/sync-coordinator', () => ({
  syncCoordinator: { prefetchWatchlist: vi.fn() },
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

import { WatchlistManager, WATCHLIST_AUTOSYNC_DELAY_MS } from '../../src/components/WatchlistManager';
import { useWatchlistStore } from '../../src/store/useWatchlistStore';
import { useSessionStore } from '../../src/store/useSessionStore';

const INITIAL = useWatchlistStore.getState();

describe('WatchlistManager auto-sync', () => {
  let sync: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    useWatchlistStore.setState(INITIAL, true);
    sync = vi.fn(async () => {
      // Mimic a successful sync: everything queued is now on the remote list.
      useWatchlistStore.setState({ pendingOps: {} });
    });
    useWatchlistStore.setState({
      symbols: ['AAPL'],
      remoteWatchlistId: 'L1',
      pendingOps: {},
      syncWithRemote: sync as any,
    });
    useSessionStore.setState({ isAuthenticated: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pushes an added symbol to Capital.com shortly after the edit', () => {
    render(<WatchlistManager />);
    act(() => {
      useWatchlistStore.getState().addSymbol('NVDA');
    });

    act(() => vi.advanceTimersByTime(WATCHLIST_AUTOSYNC_DELAY_MS - 1));
    expect(sync).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('pushes a removed symbol too', () => {
    render(<WatchlistManager />);
    act(() => {
      useWatchlistStore.getState().removeSymbol('AAPL');
    });
    act(() => vi.advanceTimersByTime(WATCHLIST_AUTOSYNC_DELAY_MS));
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('batches rapid edits into one sync', () => {
    render(<WatchlistManager />);
    act(() => {
      useWatchlistStore.getState().addSymbol('NVDA');
    });
    act(() => vi.advanceTimersByTime(500));
    act(() => {
      useWatchlistStore.getState().addSymbol('MSFT');
    });
    act(() => vi.advanceTimersByTime(500));
    act(() => {
      useWatchlistStore.getState().removeSymbol('AAPL');
    });
    act(() => vi.advanceTimersByTime(WATCHLIST_AUTOSYNC_DELAY_MS));
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('does not sync before login', () => {
    useSessionStore.setState({ isAuthenticated: false });
    render(<WatchlistManager />);
    act(() => {
      useWatchlistStore.getState().addSymbol('NVDA');
    });
    act(() => vi.advanceTimersByTime(WATCHLIST_AUTOSYNC_DELAY_MS * 3));
    expect(sync).not.toHaveBeenCalled();
  });

  it('does not sync when nothing is waiting to be sent', () => {
    render(<WatchlistManager />);
    act(() => {
      useWatchlistStore.getState().reorderSymbols(['AAPL']);
      useWatchlistStore.getState().toggleMark('AAPL');
    });
    act(() => vi.advanceTimersByTime(WATCHLIST_AUTOSYNC_DELAY_MS * 3));
    expect(sync).not.toHaveBeenCalled();
  });

  it('does not retry in a loop when a sync fails and nothing changes', async () => {
    sync.mockImplementation(async () => {
      throw new Error('network down');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    render(<WatchlistManager />);
    act(() => {
      useWatchlistStore.getState().addSymbol('NVDA');
    });
    await act(async () => {
      vi.advanceTimersByTime(WATCHLIST_AUTOSYNC_DELAY_MS * 10);
    });
    expect(sync).toHaveBeenCalledTimes(1);
  });
});
