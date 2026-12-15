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
import {
  useSettingsStore,
  clampRightPanelWidth,
  RIGHT_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
} from '../store/useSettingsStore';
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

describe('right panel width', () => {
  const edge = () => screen.getByRole('separator', { name: 'Resize right panel' });
  const panelWidth = () =>
    (document.querySelector('.right-dock') as HTMLElement).style.getPropertyValue('--right-panel-width');

  beforeEach(() => {
    cleanup();
    useWatchlistStore.setState({ syncWithRemote, availableWatchlists: [] } as any);
    useSettingsStore.setState({ orderPanelOpen: true, watchlistPanelOpen: false, rightPanelWidth: RIGHT_PANEL_DEFAULT_WIDTH });
  });

  it('is narrower by default than the old 280px', () => {
    render(<RightDock />);
    expect(RIGHT_PANEL_DEFAULT_WIDTH).toBeLessThan(280);
    expect(panelWidth()).toBe(`${RIGHT_PANEL_DEFAULT_WIDTH}px`);
  });

  it('dragging the left edge left widens the panel and saves it when the drag ends', () => {
    render(<RightDock />);
    fireEvent.pointerDown(edge(), { clientX: 1000, pointerId: 1, button: 0 });
    fireEvent.pointerMove(edge(), { clientX: 900, pointerId: 1 });
    expect(panelWidth()).toBe(`${RIGHT_PANEL_DEFAULT_WIDTH + 100}px`);
    expect(document.body.classList.contains('is-resizing-right-panel')).toBe(true);
    // Not saved until the drag ends.
    expect(useSettingsStore.getState().rightPanelWidth).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
    fireEvent.pointerUp(edge(), { clientX: 900, pointerId: 1 });
    expect(useSettingsStore.getState().rightPanelWidth).toBe(RIGHT_PANEL_DEFAULT_WIDTH + 100);
    expect(document.body.classList.contains('is-resizing-right-panel')).toBe(false);
  });

  it('dragging right narrows it, but never below the minimum or above the maximum', () => {
    render(<RightDock />);
    fireEvent.pointerDown(edge(), { clientX: 1000, pointerId: 1, button: 0 });
    fireEvent.pointerMove(edge(), { clientX: 2000, pointerId: 1 });
    fireEvent.pointerUp(edge(), { pointerId: 1 });
    expect(useSettingsStore.getState().rightPanelWidth).toBe(RIGHT_PANEL_MIN_WIDTH);
    fireEvent.pointerDown(edge(), { clientX: 1000, pointerId: 1, button: 0 });
    fireEvent.pointerMove(edge(), { clientX: -2000, pointerId: 1 });
    fireEvent.pointerUp(edge(), { pointerId: 1 });
    expect(useSettingsStore.getState().rightPanelWidth).toBe(RIGHT_PANEL_MAX_WIDTH);
  });

  it('the same width is used by the watchlist panel', () => {
    useSettingsStore.setState({ rightPanelWidth: 350 });
    render(<RightDock />);
    fireEvent.click(tab('Watchlist'));
    expect(screen.getByText('watchlist-body')).toBeInTheDocument();
    expect(panelWidth()).toBe('350px');
    expect(edge()).toBeInTheDocument();
  });

  it('double-clicking the edge resets the width', () => {
    useSettingsStore.setState({ rightPanelWidth: 400 });
    render(<RightDock />);
    fireEvent.doubleClick(edge());
    expect(useSettingsStore.getState().rightPanelWidth).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
  });

  it('arrow keys on the focused edge change the width', () => {
    render(<RightDock />);
    fireEvent.keyDown(edge(), { key: 'ArrowLeft' });
    expect(useSettingsStore.getState().rightPanelWidth).toBe(RIGHT_PANEL_DEFAULT_WIDTH + 16);
    fireEvent.keyDown(edge(), { key: 'ArrowRight' });
    fireEvent.keyDown(edge(), { key: 'ArrowRight' });
    expect(useSettingsStore.getState().rightPanelWidth).toBe(RIGHT_PANEL_DEFAULT_WIDTH - 16);
  });

  it('has no resize edge when both panels are closed', () => {
    useSettingsStore.setState({ orderPanelOpen: false, watchlistPanelOpen: false });
    render(<RightDock />);
    expect(screen.queryByRole('separator', { name: 'Resize right panel' })).toBeNull();
  });

  it('a bad saved width falls back to a usable one', () => {
    expect(clampRightPanelWidth(Number.NaN)).toBe(RIGHT_PANEL_DEFAULT_WIDTH);
    expect(clampRightPanelWidth(50)).toBe(RIGHT_PANEL_MIN_WIDTH);
    expect(clampRightPanelWidth(5000)).toBe(RIGHT_PANEL_MAX_WIDTH);
  });
});
