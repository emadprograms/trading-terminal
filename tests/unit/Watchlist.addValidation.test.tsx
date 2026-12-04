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

const INITIAL = useWatchlistStore.getState();

describe('Watchlist free-text add', () => {
  beforeEach(() => {
    useWatchlistStore.setState(INITIAL, true);
    useWatchlistStore.setState({ symbols: ['SPY'], remoteWatchlistId: 'L1', pendingOps: {} });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  const submit = (text: string) => {
    const input = screen.getByPlaceholderText('Search markets...');
    fireEvent.change(input, { target: { value: text } });
    fireEvent.submit(input.closest('form')!);
    return input as HTMLInputElement;
  };

  it('adds a normalized epic and clears the input', () => {
    render(<Watchlist />);
    const input = submit('  nvda ');

    expect(useWatchlistStore.getState().symbols).toEqual(['SPY', 'NVDA']);
    expect(useWatchlistStore.getState().pendingOps.L1?.additions).toEqual(['NVDA']);
    expect(input.value).toBe('');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('rejects text that cannot be an epic, keeps the input and explains why', () => {
    render(<Watchlist />);
    const input = submit('apple inc!');

    expect(useWatchlistStore.getState().symbols).toEqual(['SPY']);
    expect(useWatchlistStore.getState().pendingOps).toEqual({});
    expect(input.value).toBe('apple inc!');
    expect(screen.getByRole('alert').textContent).toMatch(/not a valid market symbol/);
  });
});
