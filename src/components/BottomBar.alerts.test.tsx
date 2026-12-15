import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

vi.mock('../lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));
vi.mock('./TradeLog', () => ({ TradeLog: () => <div>trade-log-body</div> }));
vi.mock('./Watchlist', () => ({ Watchlist: () => <div>watchlist-body</div> }));
vi.mock('./OrderHistory', () => ({ OrderHistory: () => <div>order-history-body</div> }));

import { BottomBar } from './BottomBar';
import { useAlertStore } from '../store/useAlertStore';

const renderBar = () => render(<BottomBar />);

describe('Bottom bar alerts panel (A5: one-shot open)', () => {
  beforeEach(() => {
    cleanup();
    useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null, chartEpics: { '0': 'EURUSD' } });
  });

  it("opens Alerts on '+' and lets the user switch to another panel afterwards", () => {
    renderBar();
    expect(screen.queryByRole('region', { name: 'Price Alerts' })).toBeNull();

    act(() => useAlertStore.getState().openPanelWithPrice(1.1, 'EURUSD'));
    expect(screen.getByRole('region', { name: 'Price Alerts' })).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('Order History'));
    expect(screen.queryByRole('region', { name: 'Price Alerts' })).toBeNull();
    expect(screen.getByText('order-history-body')).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('Trade Log'));
    expect(screen.getByText('trade-log-body')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Price Alerts' })).toBeNull();
  });

  it("a second '+' re-opens Alerts even after the user navigated away", () => {
    renderBar();
    act(() => useAlertStore.getState().openPanelWithPrice(1.1, 'EURUSD'));
    fireEvent.click(screen.getByTitle('Order History'));
    expect(screen.queryByRole('region', { name: 'Price Alerts' })).toBeNull();

    act(() => useAlertStore.getState().openPanelWithPrice(1.2, 'EURUSD'));
    expect(screen.getByRole('region', { name: 'Price Alerts' })).toBeInTheDocument();
    expect((document.querySelector('input[name="alertPrice"]') as HTMLInputElement).value).toBe('1.2');
  });

  it("creating from the '+' prefill clears it, so reopening Alerts later shows no stale draft", () => {
    renderBar();
    act(() => useAlertStore.getState().openPanelWithPrice(1.1, 'EURUSD'));
    fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));
    expect(useAlertStore.getState().alerts).toHaveLength(1);
    expect(useAlertStore.getState().prefilledPrice).toBeNull();

    fireEvent.click(screen.getByTitle('Order History'));
    fireEvent.click(screen.getByTitle('Alerts'));
    expect((document.querySelector('input[name="alertPrice"]') as HTMLInputElement).value).toBe('');
  });
});
