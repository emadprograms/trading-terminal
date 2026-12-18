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
  fireEvent.click(screen.getByRole('button', { name: 'Create alert' }));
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

    fireEvent.click(screen.getByRole('button', { name: 'Create alert' }));
    expect(useAlertStore.getState().alerts[0].epic).toBe('GBPUSD');
    expect(useAlertStore.getState().prefilledPrice).toBeNull();
    expect(useAlertStore.getState().prefilledEpic).toBeNull();
    // Back to the selected chart for the next alert.
    expect(screen.getByTestId('alert-target-epic')).toHaveTextContent('EURUSD');
  });

  it('does not create an alert when no chart ticker is known', () => {
    render(<AlertsPanel />);
    fireEvent.change(document.querySelector('input[name="alertPrice"]')!, { target: { value: '100' } });
    const create = screen.getByRole('button', { name: 'Create alert' });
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
    expect(screen.getByRole('button', { name: 'Create alert' })).toBeDisabled();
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
    expect(headers.slice(0, 6)).toEqual(['Symbol', 'Alert at', 'Watches', 'Fires', 'Now', 'Distance']);
    const cells = Array.from(screen.getByTestId('alert-row').querySelectorAll('td')).map((td) => td.textContent);
    expect(cells[0]).toBe('EURUSD');
    expect(cells[2]).toBe('ASK');
    expect(cells[3]).toBe('OnceEither way');
    expect(cells[4]).toMatch(/^1\.0952/); // the ask, since this alert watches the ask
    expect(cells[5]).toMatch(/^↑ rise 0\.0048/);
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
    expect(screen.getByRole('region', { name: 'Active alerts' })).toHaveTextContent('Active alerts 0');
    expect(screen.getByRole('region', { name: 'Fired alerts' })).toHaveTextContent('Fired 1');
    const row = screen.getByTestId('alert-row');
    expect(row).toHaveClass('is-fired');
    expect(row.querySelectorAll('td')[3].textContent).toMatch(/^↑ 1\.1003/);
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(screen.getByRole('region', { name: 'Fired alerts' })).toHaveTextContent('Fired 0');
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
    expect(cols[2]).toHaveTextContent('Fired 0');
    expect(cols[2]).toHaveTextContent('Alerts that have fired show here.');
  });
});


describe('AlertsPanel - Fires and Direction', () => {
  beforeEach(() => {
    cleanup();
    useAlertStore.setState({
      alerts: [],
      defaultSide: 'bid',
      defaultRepeat: 'once',
      defaultCrossing: 'both',
      prefilledPrice: null,
      prefilledEpic: null,
      chartEpics: { '0': 'EURUSD' },
    });
    usePriceStore.setState({ prices: {} });
    usePriceStore.getState().updatePrice('EURUSD', 1.095, 1.0952, 1);
  });

  it('new alerts default to Once and Both', () => {
    render(<AlertsPanel />);
    const fires = screen.getByRole('group', { name: 'How often' });
    const direction = screen.getByRole('group', { name: 'Direction' });
    expect(within(fires).getByRole('button', { name: 'Once' })).toHaveAttribute('aria-pressed', 'true');
    expect(within(direction).getByRole('button', { name: 'Either way' })).toHaveAttribute('aria-pressed', 'true');
    createAt('1.1');
    expect(useAlertStore.getState().alerts[0]).toMatchObject({ repeat: 'once', crossing: 'both' });
  });

  it('the form switches set Fires and Direction on the new alert and are remembered', () => {
    render(<AlertsPanel />);
    fireEvent.click(within(screen.getByRole('group', { name: 'How often' })).getByRole('button', { name: 'Every time' }));
    fireEvent.click(within(screen.getByRole('group', { name: 'Direction' })).getByRole('button', { name: '↓ Down only' }));
    createAt('1.09');
    expect(useAlertStore.getState().alerts[0]).toMatchObject({ repeat: 'every', crossing: 'down' });
    expect(useAlertStore.getState()).toMatchObject({ defaultRepeat: 'every', defaultCrossing: 'down' });
  });

  it('row tags change an active alert: Once -> Every, Both -> Up -> Down -> Both', () => {
    useAlertStore.getState().addAlert('EURUSD', 1.1);
    render(<AlertsPanel />);
    const repeat = screen.getByTestId('alert-repeat');
    const crossing = screen.getByTestId('alert-crossing');
    fireEvent.click(repeat);
    expect(useAlertStore.getState().alerts[0].repeat).toBe('every');
    expect(screen.getByTestId('alert-repeat').textContent).toBe('Every time');
    fireEvent.click(crossing);
    expect(useAlertStore.getState().alerts[0].crossing).toBe('up');
    fireEvent.click(screen.getByTestId('alert-crossing'));
    expect(useAlertStore.getState().alerts[0].crossing).toBe('down');
    fireEvent.click(screen.getByTestId('alert-crossing'));
    expect(useAlertStore.getState().alerts[0].crossing).toBe('both');
  });

  it('says the price has to go the other side first when the direction needs it', () => {
    useAlertStore.getState().addAlert('EURUSD', 1.09, undefined, 'bid', { crossing: 'up' });
    render(<AlertsPanel />);
    expect(screen.getByTestId('alert-to-go').textContent).toBe('↓ dip below first');
  });

  it('a repeating alert stays active, shows its count and lists each firing under Fired', () => {
    useAlertStore.getState().addAlert('EURUSD', 1.1, 1.09, 'bid', { repeat: 'every' });
    act(() => useAlertStore.getState().evaluatePrice('EURUSD', 1.101));
    render(<AlertsPanel />);
    const active = screen.getByRole('region', { name: 'Active alerts' });
    const fired = screen.getByRole('region', { name: 'Fired alerts' });
    expect(within(active).getAllByTestId('alert-row')).toHaveLength(1);
    expect(within(active).getByTestId('alert-repeat').textContent).toBe('Every time · 1×');
    expect(within(fired).getAllByTestId('alert-row')).toHaveLength(1);
    expect(within(fired).getByText('↻')).toBeInTheDocument();
  });
});

describe('AlertsPanel - alert price follows the live price, with + and −', () => {
  const input = () => document.querySelector('input[name="alertPrice"]') as HTMLInputElement;

  beforeEach(() => {
    cleanup();
    useAlertStore.setState({
      alerts: [],
      defaultSide: 'bid',
      defaultRepeat: 'once',
      defaultCrossing: 'both',
      prefilledPrice: null,
      prefilledEpic: null,
      chartEpics: { '0': 'AAPL' },
    });
    useWorkspaceStore.setState({ selectedId: null, tickers: {}, groups: {}, groupTickers: {} });
    usePriceStore.setState({ prices: {} });
    usePriceStore.getState().updatePrice('AAPL', 250.1, 250.3, 1);
  });

  it('shows the live bid until the user changes it, and keeps up with new ticks', () => {
    render(<AlertsPanel />);
    expect(input().value).toMatch(/^250\.1/);
    act(() => usePriceStore.getState().updatePrice('AAPL', 251.4, 251.6, 2));
    expect(input().value).toMatch(/^251\.4/);
    expect(screen.getByRole('button', { name: 'Create alert' })).toBeEnabled();
  });

  it('follows the ask when the alert watches the ask', () => {
    render(<AlertsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(input().value).toMatch(/^250\.3/);
  });

  it('two clicks on + set the price $2 above the bid, and it stops following', () => {
    render(<AlertsPanel />);
    const plus = screen.getByRole('button', { name: 'Raise the alert price' });
    fireEvent.click(plus);
    fireEvent.click(plus);
    expect(parseFloat(input().value)).toBeCloseTo(252.1, 6);
    act(() => usePriceStore.getState().updatePrice('AAPL', 260, 260.2, 3));
    expect(parseFloat(input().value)).toBeCloseTo(252.1, 6);
    fireEvent.click(screen.getByRole('button', { name: 'Lower the alert price' }));
    expect(parseFloat(input().value)).toBeCloseTo(251.1, 6);
    fireEvent.click(screen.getByRole('button', { name: 'Create alert' }));
    expect(useAlertStore.getState().alerts[0].targetPrice).toBeCloseTo(251.1, 6);
  });

  it('creating without touching uses the live bid, then the box follows the live price again', () => {
    render(<AlertsPanel />);
    fireEvent.change(input(), { target: { value: '255' } });
    act(() => usePriceStore.getState().updatePrice('AAPL', 250.5, 250.7, 2));
    expect(input().value).toBe('255');
    fireEvent.click(screen.getByRole('button', { name: 'Create alert' }));
    expect(useAlertStore.getState().alerts[0].targetPrice).toBe(255);
    expect(input().value).toMatch(/^250\.5/);
    fireEvent.click(screen.getByRole('button', { name: 'Create alert' }));
    expect(useAlertStore.getState().alerts[1].targetPrice).toBeCloseTo(250.5, 6);
  });

  it('steps 0.001 (10 pips) on a forex price', () => {
    useAlertStore.setState({ chartEpics: { '0': 'EURUSD' } });
    usePriceStore.getState().updatePrice('EURUSD', 1.09512, 1.09522, 1);
    render(<AlertsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Raise the alert price' }));
    expect(parseFloat(input().value)).toBeCloseTo(1.09612, 8);
  });
});

describe('AlertsPanel: candle-close alerts', () => {
  beforeEach(() => {
    cleanup();
    useAlertStore.setState({ alerts: [], prefilledPrice: null, prefilledEpic: null, chartEpics: {}, defaultSide: 'bid', defaultTrigger: 'touch' });
    useWorkspaceStore.setState({ selectedId: '1', tickers: { '1': 'AAPL' }, timeframes: { '1': '5min' }, groups: {}, groupTickers: {} });
    usePriceStore.setState({ prices: {} });
  });

  it("Candle close makes an alert on the selected chart's timeframe and tags its row", () => {
    render(<AlertsPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Candle close' }));
    expect(screen.getByText('Fires on (5m)')).toBeInTheDocument();
    createAt('200');
    const [alert] = useAlertStore.getState().alerts;
    expect(alert.trigger).toBe('close');
    expect(alert.timeframe).toBe('5min');
    expect(screen.getByTestId('alert-trigger')).toHaveTextContent('Close 5m');
  });

  it('Touch (the default) makes a normal alert with no close tag', () => {
    render(<AlertsPanel />);
    createAt('200');
    expect(useAlertStore.getState().alerts[0].trigger).toBeUndefined();
    expect(screen.queryByTestId('alert-trigger')).toBeNull();
  });
});
