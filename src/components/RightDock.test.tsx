import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';

vi.mock('../lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock('./OrderPanel', () => ({ OrderPanel: () => <aside className="order-panel">order-body</aside> }));
vi.mock('./Watchlist', () => ({ Watchlist: () => <div>watchlist-body</div> }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { RightDock } from './RightDock';
import { useSettingsStore } from '../store/useSettingsStore';
import { useWatchlistStore } from '../store/useWatchlistStore';

const syncWithRemote = vi.fn(() => Promise.resolve());
const tab = (title: string) => within(document.querySelector('.right-rail') as HTMLElement).getByTitle(title);

describe('RightDock', () => {
  beforeEach(() => {
    cleanup();
    syncWithRemote.mockClear();
    useWatchlistStore.setState({ syncWithRemote, availableWatchlists: [] } as any);
    useSettingsStore.setState({ orderPanelOpen: true, watchlistPanelOpen: false });
  });

  it('shows Order, then Watchlist under it, on the right rail', () => {
    render(<RightDock />);
    const rail = document.querySelector('.right-rail') as HTMLElement;
    expect(within(rail).getAllByRole('button').map((b) => b.textContent)).toEqual(['Order', 'Watchlist']);
    // The rail is the last thing on the right, beside the open panel.
    const dock = document.querySelector('.right-dock') as HTMLElement;
    expect(dock.lastElementChild).toBe(rail);
  });

  it('starts with the order panel open, as before', () => {
    render(<RightDock />);
    expect(screen.getByText('order-body')).toBeInTheDocument();
    expect(screen.queryByText('watchlist-body')).toBeNull();
    expect(tab('Order')).toHaveAttribute('aria-pressed', 'true');
  });

  it('the Watchlist tab opens the watchlist in place of the order panel', async () => {
    render(<RightDock />);
    fireEvent.click(tab('Watchlist'));
    expect(screen.getByText('watchlist-body')).toBeInTheDocument();
    expect(screen.queryByText('order-body')).toBeNull();
    expect(tab('Watchlist')).toHaveAttribute('aria-pressed', 'true');
    expect(tab('Order')).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(syncWithRemote).toHaveBeenCalledTimes(1));
  });

  it('the Order tab brings the order panel back', () => {
    render(<RightDock />);
    fireEvent.click(tab('Watchlist'));
    fireEvent.click(tab('Order'));
    expect(screen.getByText('order-body')).toBeInTheDocument();
    expect(screen.queryByText('watchlist-body')).toBeNull();
  });

  it('clicking the open tab closes it, leaving only the rail', () => {
    render(<RightDock />);
    fireEvent.click(tab('Order'));
    expect(document.querySelector('.order-panel')).toBeNull();
    fireEvent.click(tab('Watchlist'));
    fireEvent.click(tab('Watchlist'));
    expect(screen.queryByText('watchlist-body')).toBeNull();
    expect(document.querySelector('.right-rail')).not.toBeNull();
  });

  it('the watchlist collapse arrow closes it', () => {
    render(<RightDock />);
    fireEvent.click(tab('Watchlist'));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse watchlist panel' }));
    expect(screen.queryByText('watchlist-body')).toBeNull();
    expect(useSettingsStore.getState().watchlistPanelOpen).toBe(false);
  });

  it('the watchlist panel keeps its sync button and list picker', () => {
    useWatchlistStore.setState({ availableWatchlists: [{ id: 'a', name: 'Main' }, { id: 'b', name: 'Tech' }] } as any);
    render(<RightDock />);
    fireEvent.click(tab('Watchlist'));
    expect(screen.getByTitle('Sync Watchlist')).toBeInTheDocument();
    expect(within(screen.getByTitle('Select Watchlist')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Main', 'Tech']);
  });

  it('shows only the order panel if both were saved open', () => {
    useSettingsStore.setState({ orderPanelOpen: true, watchlistPanelOpen: true });
    render(<RightDock />);
    expect(screen.getByText('order-body')).toBeInTheDocument();
    expect(screen.queryByText('watchlist-body')).toBeNull();
  });
});

describe('right panels are one at a time (settings store)', () => {
  it('opening one closes the other', () => {
    useSettingsStore.setState({ orderPanelOpen: true, watchlistPanelOpen: false });
    useSettingsStore.getState().setWatchlistPanelOpen(true);
    expect(useSettingsStore.getState()).toMatchObject({ orderPanelOpen: false, watchlistPanelOpen: true });
    useSettingsStore.getState().setOrderPanelOpen(true);
    expect(useSettingsStore.getState()).toMatchObject({ orderPanelOpen: true, watchlistPanelOpen: false });
  });

  it('closing one leaves the other as it was', () => {
    useSettingsStore.setState({ orderPanelOpen: false, watchlistPanelOpen: true });
    useSettingsStore.getState().setOrderPanelOpen(false);
    expect(useSettingsStore.getState().watchlistPanelOpen).toBe(true);
  });
});
