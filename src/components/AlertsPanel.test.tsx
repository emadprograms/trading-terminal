import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

vi.mock('../lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

import { AlertsPanel } from './AlertsPanel';
import { useAlertStore } from '../store/useAlertStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { usePriceStore } from '../store/usePriceStore';

const createAt = (price: string) => {
  if (screen.queryByRole('button', { name: 'Set Alert' })) {
    fireEvent.click(screen.getByRole('button', { name: 'Set Alert' }));
  }
  fireEvent.change(document.querySelector('input[name="alertPrice"]')!, { target: { value: price } });
  fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));
};

describe('AlertsPanel (A3 epic resolution, list, delete)', () => {
  beforeEach(() => {
    cleanup();
    useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null, chartEpics: {} });
    useWorkspaceStore.setState({ selectedId: null, tickers: {}, groups: {}, groupTickers: {} });
    usePriceStore.setState({ prices: {} });
  });

  it("targets the selected chart's real ticker (initialTicker fallback) after a reload with no selection - never MOCK_EPIC", () => {
    // A mounted ChartUnit reports the ticker it actually shows (tickers[id] || initialTicker).
    useAlertStore.getState().setChartEpic('0', 'EURUSD');
    render(<AlertsPanel />);
    createAt('1.1');
    const alerts = useAlertStore.getState().alerts;
    expect(alerts).toHaveLength(1);
    expect(alerts[0].epic).toBe('EURUSD');
    expect(alerts[0].targetPrice).toBe(1.1);
  });

  it("shows the target symbol and follows the selected chart's ticker reactively", () => {
    useWorkspaceStore.setState({ selectedId: '1', tickers: { '1': 'AAPL' } });
    render(<AlertsPanel />);
    expect(screen.getByTestId('alert-target-epic')).toHaveTextContent('AAPL');

    act(() => useWorkspaceStore.getState().setTicker('1', 'MSFT'));
    expect(screen.getByTestId('alert-target-epic')).toHaveTextContent('MSFT');

    createAt('400');
    expect(useAlertStore.getState().alerts[0].epic).toBe('MSFT');
  });

  it("'+' prefill opens the form for the clicked chart's ticker, creates for it, then clears the prefill", () => {
    useAlertStore.getState().setChartEpic('0', 'EURUSD');
    useAlertStore.getState().openPanelWithPrice(1.27, 'GBPUSD');
    render(<AlertsPanel />);

    expect((document.querySelector('input[name="alertPrice"]') as HTMLInputElement).value).toBe('1.27');
    expect(screen.getByTestId('alert-target-epic')).toHaveTextContent('GBPUSD');

    fireEvent.click(screen.getByRole('button', { name: 'Create Alert' }));
    expect(useAlertStore.getState().alerts[0].epic).toBe('GBPUSD');
    expect(useAlertStore.getState().prefilledPrice).toBeNull();
    expect(useAlertStore.getState().prefilledEpic).toBeNull();
    // Back to the selected chart for the next alert.
    expect(screen.getByTestId('alert-target-epic')).toHaveTextContent('EURUSD');
  });

  it('does not create an alert when no chart ticker is known', () => {
    render(<AlertsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Set Alert' }));
    fireEvent.change(document.querySelector('input[name="alertPrice"]')!, { target: { value: '100' } });
    const create = screen.getByRole('button', { name: 'Create Alert' });
    expect(create).toBeDisabled();
    fireEvent.click(create);
    expect(useAlertStore.getState().alerts).toHaveLength(0);
  });

  it('an FX alert above the market created from the panel does not fire on the next tick, then fires on the cross', () => {
    usePriceStore.getState().updatePrice('EURUSD', 1.08, 1.0802, 1);
    useAlertStore.getState().setChartEpic('0', 'EURUSD');
    render(<AlertsPanel />);
    createAt('1.10');

    act(() => usePriceStore.getState().updatePrice('EURUSD', 1.085, 1.0852, 2));
    expect(useAlertStore.getState().alerts[0].epic).toBe('EURUSD');
    expect(useAlertStore.getState().alerts[0].triggered).toBe(false);

    act(() => usePriceStore.getState().updatePrice('EURUSD', 1.1005, 1.1007, 3));
    expect(useAlertStore.getState().alerts[0].triggered).toBe(true);
  });

  it('lists alerts with their symbol and lets the user delete one', () => {
    useAlertStore.getState().addAlert('EURUSD', 1.1, 1.08);
    useAlertStore.getState().addAlert('US500', 5000, 5100);
    render(<AlertsPanel />);

    const rows = screen.getAllByTestId('alert-row');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('EURUSD');
    expect(rows[0]).toHaveTextContent('1.1');
    expect(rows[1]).toHaveTextContent('US500');

    fireEvent.click(within(rows[0]).getByTestId('alert-delete'));
    expect(useAlertStore.getState().alerts.map((a) => a.epic)).toEqual(['US500']);
    expect(screen.getAllByTestId('alert-row')).toHaveLength(1);
  });
});
