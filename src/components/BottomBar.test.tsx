import React from 'react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';

vi.mock('../lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock('./TradeLog', () => ({ TradeLog: () => <div>trade-log-body</div> }));
vi.mock('./OrderHistory', () => ({ OrderHistory: () => <div>order-history-body</div> }));
vi.mock('./AlertsPanel', () => ({ AlertsPanel: () => <div>alerts-body</div> }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { BottomBar, DEFAULT_PANEL_HEIGHT, MIN_PANEL_HEIGHT, clampPanelHeight } from './BottomBar';
import { useAlertStore } from '../store/useAlertStore';
import { useSessionStore } from '../store/useSessionStore';

const bar = () => document.querySelector('.bottom-bar') as HTMLElement;
const panel = () => document.querySelector('.bottom-panel') as HTMLElement;
const body = () => document.querySelector('.bottom-panel-body') as HTMLElement | null;

describe('BottomBar', () => {
  beforeEach(() => {
    cleanup();
    window.localStorage.clear();
    useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null, chartEpics: {} });
  });

  it('shows Order History, Alerts and Trade Log tabs on the left, the clock in the middle and the account figures on the right', () => {
    render(<BottomBar account={<div data-testid="account-figures">Equity</div>} />);
    const children = Array.from(bar().children);
    expect(children).toHaveLength(3);
    const [left, middle, right] = children as HTMLElement[];

    expect(left).toHaveClass('bottom-bar-tabs');
    const titles = within(left).getAllByRole('button').map((b) => b.getAttribute('title'));
    expect(titles).toEqual(['Order History', 'Alerts', 'Trade Log']);

    expect(middle).toHaveClass('bottom-bar-center');
    expect(within(middle).getByTestId('clock')).toHaveTextContent(/BH$/);
    expect(within(middle).getByTestId('market-session-dot')).toBeInTheDocument();

    expect(right).toHaveClass('bottom-bar-right');
    expect(within(right).getByTestId('account-figures')).toBeInTheDocument();
  });

  it('opens no panel until a tab is clicked: closed, it is only the bar', () => {
    render(<BottomBar />);
    expect(panel()).not.toHaveClass('open');
    expect(panel().style.height).toBe('');
    expect(body()).toBeNull();
    expect(screen.queryByText('order-history-body')).toBeNull();
  });

  it.each([
    ['Order History', 'order-history-body', 'Order History'],
    ['Alerts', 'alerts-body', 'Price Alerts'],
    ['Trade Log', 'trade-log-body', 'Execution Log'],
  ])('the %s tab opens the full panel on that tab', (title, content, region) => {
    render(<BottomBar />);
    fireEvent.click(screen.getByTitle(title));
    expect(panel()).toHaveClass('open');
    expect(panel().style.height).toBe(`${DEFAULT_PANEL_HEIGHT}px`);
    expect(screen.getByRole('region', { name: region })).toHaveTextContent(content);
    expect(screen.getByTitle(title)).toHaveAttribute('aria-pressed', 'true');
  });

  it('keeps the tab bar at the top of the open panel, above its content', () => {
    render(<BottomBar />);
    fireEvent.click(screen.getByTitle('Order History'));
    const kids = Array.from(panel().children);
    expect(kids.indexOf(bar())).toBeLessThan(kids.indexOf(body()!));
  });

  it('clicking the open tab again closes the panel', () => {
    render(<BottomBar />);
    fireEvent.click(screen.getByTitle('Order History'));
    fireEvent.click(screen.getByTitle('Order History'));
    expect(body()).toBeNull();
    expect(panel()).not.toHaveClass('open');
    expect(screen.getByTitle('Order History')).toHaveAttribute('aria-pressed', 'false');
  });

  it('the close arrow closes the panel, and only shows while it is open', () => {
    render(<BottomBar />);
    expect(screen.queryByRole('button', { name: 'Close panel' })).toBeNull();
    fireEvent.click(screen.getByTitle('Alerts'));
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(body()).toBeNull();
  });

  it('switches tabs inside the open panel, one at a time', () => {
    render(<BottomBar />);
    fireEvent.click(screen.getByTitle('Order History'));
    fireEvent.click(screen.getByTitle('Alerts'));
    expect(document.querySelectorAll('.bottom-panel-body')).toHaveLength(1);
    expect(screen.queryByText('order-history-body')).toBeNull();
    expect(screen.getByText('alerts-body')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { pressed: true })).toHaveLength(1);
  });

  it('dragging the top edge up makes the panel taller and is remembered', () => {
    render(<BottomBar />);
    fireEvent.click(screen.getByTitle('Trade Log'));
    const handle = screen.getByRole('separator', { name: 'Resize panel' });
    fireEvent.pointerDown(handle, { clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 450, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 450, pointerId: 1 });
    expect(panel().style.height).toBe(`${DEFAULT_PANEL_HEIGHT + 50}px`);
    expect(window.localStorage.getItem('bottomPanelHeight')).toBe(String(DEFAULT_PANEL_HEIGHT + 50));

    cleanup();
    render(<BottomBar />);
    fireEvent.click(screen.getByTitle('Trade Log'));
    expect(panel().style.height).toBe(`${DEFAULT_PANEL_HEIGHT + 50}px`);
  });

  it('never lets the panel get too small or squeeze out the charts', () => {
    expect(clampPanelHeight(10)).toBe(MIN_PANEL_HEIGHT);
    expect(clampPanelHeight(100000)).toBeLessThan(window.innerHeight);
  });

  it('has no Watchlist tab: the watchlist is on the right rail', () => {
    render(<BottomBar />);
    expect(screen.queryByTitle('Watchlist')).toBeNull();
  });

  it('closing the Alerts panel clears a pending chart prefill', () => {
    render(<BottomBar />);
    fireEvent.click(screen.getByTitle('Alerts'));
    useAlertStore.setState({ prefilledPrice: 1.5, prefilledEpic: 'EURUSD' });
    fireEvent.click(screen.getByTitle('Alerts'));
    expect(useAlertStore.getState().prefilledPrice).toBeNull();
  });
});

describe('market session dot beside the clock', () => {
  beforeEach(() => cleanup());
  afterEach(() => vi.useRealTimers());

  it.each([
    ['2026-12-15T13:00:00Z', 'pre', 'Pre-market'], // 8:00 New York
    ['2026-12-15T15:00:00Z', 'regular', 'Regular hours'], // 10:00
    ['2026-12-15T22:00:00Z', 'post', 'Post-market'], // 17:00
    ['2026-12-16T03:00:00Z', 'overnight', 'Overnight'], // 22:00
    ['2026-12-19T15:00:00Z', 'closed', 'Market closed'], // Saturday
    ['2026-12-25T15:00:00Z', 'closed', 'Market closed: Christmas Day'],
  ])('at %s shows %s with its name for hover', (iso, session, label) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(iso));
    render(<BottomBar />);
    const status = within(bar()).getByRole('status', { name: label });
    expect(status).toHaveAttribute('data-session', session);
    expect(status).toHaveAttribute('title', label);
    expect(within(status).getByTestId('market-session-label')).toHaveTextContent(label);
  });

  it('no longer shows whether the app is connected', () => {
    useSessionStore.setState({ isAuthenticated: false, isWsConnected: false });
    render(<BottomBar />);
    expect(screen.queryByTestId('online-indicator')).toBeNull();
    expect(screen.queryByRole('status', { name: 'Disconnected' })).toBeNull();
  });
});
