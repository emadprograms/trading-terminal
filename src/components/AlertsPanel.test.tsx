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
    useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null, chartEpics: {}, defaultSide: 'bid' });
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

describe('AlertsPanel - bid or ask per alert', () => {
  beforeEach(() => {
    cleanup();
    useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null, chartEpics: { '0': 'EURUSD' }, defaultSide: 'bid' });
    useWorkspaceStore.setState({ selectedId: null, tickers: {}, groups: {}, groupTickers: {} });
    usePriceStore.setState({ prices: {} });
  });

  it('the form has a Bid | Ask switch that sets the side of the new alert', () => {
    render(<AlertsPanel />);
    const bid = screen.getByRole('button', { name: 'Bid' });
    const ask = screen.getByRole('button', { name: 'Ask' });
    expect(bid).toHaveAttribute('aria-pressed', 'true');
    expect(ask).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(ask);
    expect(ask).toHaveAttribute('aria-pressed', 'true');
    createAt('1.1');
    expect(useAlertStore.getState().alerts[0].side).toBe('ask');
    // The pick sticks for the next alert, the chart + included.
    expect(useAlertStore.getState().defaultSide).toBe('ask');
  });

  it('each alert row shows a BID or ASK tag that switches it on click', () => {
    useAlertStore.getState().addAlert('EURUSD', 1.1, 1.09, 'bid');
    render(<AlertsPanel />);
    const tag = screen.getByTestId('alert-side');
    expect(tag).toHaveTextContent('BID');
    fireEvent.click(tag);
    expect(useAlertStore.getState().alerts[0].side).toBe('ask');
    expect(screen.getByTestId('alert-side')).toHaveTextContent('ASK');
    fireEvent.click(screen.getByTestId('alert-side'));
    expect(useAlertStore.getState().alerts[0].side).toBe('bid');
  });

  it('a triggered alert shows its side as a label, not a button', () => {
    useAlertStore.getState().addAlert('EURUSD', 1.1, 1.09, 'ask');
    act(() => useAlertStore.getState().evaluatePrice('EURUSD', 1.0999, 1.1001));
    render(<AlertsPanel />);
    const tag = screen.getByTestId('alert-side');
    expect(tag.tagName).toBe('SPAN');
    expect(tag).toHaveTextContent('ASK');
  });

  it('shows the live bid and ask of the target symbol', () => {
    usePriceStore.getState().updatePrice('EURUSD', 1.1, 1.1002, 1);
    render(<AlertsPanel />);
    const line = screen.getByTestId('alert-target-epic').parentElement!;
    expect(line.textContent).toMatch(/bid 1\.1/);
    expect(line.textContent).toMatch(/ask 1\.1002/);
  });
});

describe('AlertsPanel - layout', () => {
  beforeEach(() => {
    cleanup();
    useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null, chartEpics: { '0': 'EURUSD' }, defaultSide: 'bid' });
    useWorkspaceStore.setState({ selectedId: null, tickers: {}, groups: {}, groupTickers: {} });
    usePriceStore.setState({ prices: {} });
  });

  it('shows the new-alert row straight away, without a Set Alert step', () => {
    render(<AlertsPanel />);
    expect(screen.queryByRole('button', { name: 'Set Alert' })).toBeNull();
    expect(document.querySelector('input[name="alertPrice"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Create Alert' })).toBeDisabled();
  });

  it('explains what to do when there are no alerts', () => {
    render(<AlertsPanel />);
    expect(screen.getByText(/No active alerts/)).toBeInTheDocument();
  });

  it('lists active alerts in columns: symbol, level, side, live price and how far it has to go', () => {
    usePriceStore.getState().updatePrice('EURUSD', 1.095, 1.0952, 1);
    useAlertStore.getState().addAlert('EURUSD', 1.1, undefined, 'ask');
    render(<AlertsPanel />);
    const headers = Array.from(document.querySelectorAll('.alerts-table th')).map((th) => th.textContent);
    expect(headers.slice(0, 5)).toEqual(['Symbol', 'Level', 'Watches', 'Now', 'To trigger']);
    const cells = Array.from(screen.getByTestId('alert-row').querySelectorAll('td')).map((td) => td.textContent);
    expect(cells[0]).toBe('EURUSD');
    expect(cells[2]).toBe('ASK');
    expect(cells[3]).toMatch(/^1\.0952/); // the ask, since this alert watches the ask
    expect(cells[4]).toMatch(/^↑ rise 0\.0048/);
  });

  it('a level below the price says it has to fall', () => {
    usePriceStore.getState().updatePrice('EURUSD', 1.1, 1.1002, 1);
    useAlertStore.getState().addAlert('EURUSD', 1.09, undefined, 'bid');
    render(<AlertsPanel />);
    expect(screen.getByTestId('alert-to-go').textContent).toMatch(/^↓ fall 0\.010/);
  });

  it('moves a fired alert to its own Fired list with the price and direction, and Clear empties it', () => {
    useAlertStore.getState().addAlert('EURUSD', 1.1, 1.09, 'bid');
    act(() => useAlertStore.getState().evaluatePrice('EURUSD', 1.1003, 1.1005));
    render(<AlertsPanel />);
    expect(screen.getByText('Active (0)')).toBeInTheDocument();
    expect(screen.getByText('Fired (1)')).toBeInTheDocument();
    const row = screen.getByTestId('alert-row');
    expect(row).toHaveClass('is-fired');
    expect(row.querySelectorAll('td')[3].textContent).toMatch(/^↑ 1\.1003/);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByText('Fired (1)')).toBeNull();
  });

  it('a chart + prefill shows a clear button that empties the form', () => {
    render(<AlertsPanel />);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    act(() => useAlertStore.getState().openPanelWithPrice(1.2, 'GBPUSD'));
    expect(screen.getByTestId('alert-target-epic')).toHaveTextContent('GBPUSD');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect((document.querySelector('input[name="alertPrice"]') as HTMLInputElement).value).toBe('');
    expect(screen.getByTestId('alert-target-epic')).toHaveTextContent('EURUSD');
  });

  it('puts new alert, active and fired side by side in that order, with fired always shown', () => {
    render(<AlertsPanel />);
    const cols = Array.from(document.querySelectorAll('.alerts-panel > .alerts-col'));
    expect(cols).toHaveLength(3);
    expect(cols[0].tagName).toBe('FORM');
    expect(cols[0]).toHaveTextContent('New alert');
    expect(cols[1]).toHaveAttribute('aria-label', 'Active alerts');
    expect(cols[2]).toHaveAttribute('aria-label', 'Fired alerts');
    expect(cols[2]).toHaveTextContent('Fired (0)');
    expect(cols[2]).toHaveTextContent('Alerts that have fired show here.');
  });
});

