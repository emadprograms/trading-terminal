import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';

vi.mock('../lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock('./TradeLog', () => ({ TradeLog: () => <div>trade-log-body</div> }));
vi.mock('./OrderHistory', () => ({ OrderHistory: () => <div>order-history-body</div> }));
vi.mock('./AlertsPanel', () => ({ AlertsPanel: () => <div>alerts-body</div> }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { BottomBar } from './BottomBar';
import { Sidebar } from './Sidebar';
import { useAlertStore } from '../store/useAlertStore';

const bar = () => document.querySelector('.bottom-bar') as HTMLElement;
const drawer = () => document.querySelector('.bottom-drawer') as HTMLElement | null;

describe('BottomBar', () => {
  beforeEach(() => {
    cleanup();
    useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null, chartEpics: {} });
  });

  it('shows Order History, Alerts and Trade Log tabs on the left and the clock on the right', () => {
    render(<BottomBar />);
    const children = Array.from(bar().children);
    expect(children).toHaveLength(2);
    const [left, right] = children as HTMLElement[];

    expect(left).toHaveClass('bottom-bar-tabs');
    const titles = within(left).getAllByRole('button').map((b) => b.getAttribute('title'));
    expect(titles).toEqual(['Order History', 'Alerts', 'Trade Log']);

    expect(right).toHaveClass('bottom-bar-clock');
    expect(within(right).getByTestId('clock')).toHaveTextContent(/BH$/);
  });

  it('opens no panel until a tab is clicked', () => {
    render(<BottomBar />);
    expect(drawer()).toBeNull();
    expect(screen.queryByText('order-history-body')).toBeNull();
  });

  it.each([
    ['Order History', 'order-history-body', 'Order History'],
    ['Alerts', 'alerts-body', 'Price Alerts'],
    ['Trade Log', 'trade-log-body', 'Execution Log'],
  ])('the %s tab opens its panel above the bar', (title, body, heading) => {
    render(<BottomBar />);
    fireEvent.click(screen.getByTitle(title));
    expect(drawer()).not.toBeNull();
    expect(within(drawer()!).getByText(body)).toBeInTheDocument();
    expect(within(drawer()!).getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(screen.getByTitle(title)).toHaveAttribute('aria-pressed', 'true');
  });

  it('clicking the open tab again closes the panel', () => {
    render(<BottomBar />);
    fireEvent.click(screen.getByTitle('Order History'));
    expect(drawer()).not.toBeNull();
    fireEvent.click(screen.getByTitle('Order History'));
    expect(drawer()).toBeNull();
    expect(screen.getByTitle('Order History')).toHaveAttribute('aria-pressed', 'false');
  });

  it('the close arrow closes the panel', () => {
    render(<BottomBar />);
    fireEvent.click(screen.getByTitle('Alerts'));
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(drawer()).toBeNull();
  });

  it('shows one panel at a time when switching tabs', () => {
    render(<BottomBar />);
    fireEvent.click(screen.getByTitle('Order History'));
    fireEvent.click(screen.getByTitle('Alerts'));
    expect(document.querySelectorAll('.bottom-drawer')).toHaveLength(1);
    expect(screen.queryByText('order-history-body')).toBeNull();
    expect(screen.getByText('alerts-body')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { pressed: true })).toHaveLength(1);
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

describe('left sidebar', () => {
  beforeEach(() => cleanup());

  it('no longer holds the watchlist, order history, alerts or trade log', () => {
    render(<Sidebar dbStatus="" isDbLoaded handleFileUpload={() => {}} layoutMode="1" setLayoutMode={() => {}} />);
    for (const title of ['Watchlist', 'Order History', 'Alerts', 'Trade Log']) {
      expect(screen.queryByTitle(title)).toBeNull();
    }
    expect(screen.getByTitle('Layout 1')).toBeInTheDocument();
  });
});
