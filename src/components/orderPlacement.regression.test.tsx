// Regression tests for order placement, run against the real stores with a fake broker.
// Each one pins a problem found by probing the order paths (see the PR that added this file).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';

vi.mock('sonner', () => {
  const toast: any = vi.fn();
  toast.success = vi.fn(); toast.error = vi.fn(); toast.warning = vi.fn(); toast.info = vi.fn();
  toast.promise = vi.fn((p: Promise<any>) => { p?.catch?.(() => {}); });
  return { toast };
});

vi.mock('../services/trade', () => ({
  tradeApi: {
    placeMarketOrder: vi.fn(),
    placeLimitOrder: vi.fn(),
    getConfirmation: vi.fn(),
    fetchPositions: vi.fn().mockResolvedValue([]),
    fetchWorkingOrders: vi.fn().mockResolvedValue([]),
    fetchActivityHistoryRange: vi.fn().mockResolvedValue([]),
    fetchLivePositions: vi.fn().mockResolvedValue([]),
  },
}));

import { tradeApi } from '../services/trade';
import { useTradeStore, ORDER_CONFIRM_POLL_DELAYS } from '../store/useTradeStore';
import { usePriceStore } from '../store/usePriceStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { useAlertStore } from '../store/useAlertStore';
import { OrderPanel } from './OrderPanel';
import { TradeControls } from './TradeControls';
import { ONE_CLICK_GUARD_MS, STALE_QUOTE_MS } from '../lib/orderTicket';
import { toast } from 'sonner';

/** Quotes as the price stream delivers them; `age` makes one look that many ms old. */
const quote = (prices: Record<string, [number, number, number?]>) =>
  usePriceStore.setState({
    prices: Object.fromEntries(Object.entries(prices).map(([e, [bid, ask, age]]) =>
      [e, { bid, ask, timestamp: Date.now(), receivedAt: Date.now() - (age ?? 0) }])),
  });

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const marketCalls = () => vi.mocked(tradeApi.placeMarketOrder).mock.calls.map(([p]) => p as any);

beforeEach(() => {
  vi.clearAllMocks();
  useTradeStore.getState().resetTradeState();
  useSettingsStore.setState({ orderSettings: {}, orderPanelOpen: true, bracketDefaults: { startWith: 'none', stopPercent: 0.5, rewardRisk: 2 } } as any);
  useAlertStore.setState({ chartEpics: { '0': 'AAPL', '1': 'NVDA' } } as any);
  useWorkspaceStore.setState({ selectedId: '0' } as any);
  vi.mocked(tradeApi.placeMarketOrder).mockResolvedValue('ref_m');
  vi.mocked(tradeApi.placeLimitOrder).mockResolvedValue('ref_w');
  vi.mocked(tradeApi.getConfirmation).mockResolvedValue({ dealReference: 'ref_m', dealStatus: 'ACCEPTED', status: 'OPEN', dealId: 'D1', level: 101, affectedDeals: [{ dealId: 'D1', status: 'OPENED' }] } as any);
});

afterEach(() => { vi.useRealTimers(); });

describe('order panel: switching charts', () => {
  it('does not carry one symbol\'s stop-order price to another chart', async () => {
    quote({ AAPL: [199.9, 200], NVDA: [139.9, 140] });
    render(<OrderPanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    fireEvent.change(screen.getByLabelText(/Stop price/), { target: { value: '205' } });
    act(() => { useWorkspaceStore.setState({ selectedId: '1' } as any); });

    expect(screen.getByText('NVDA')).toBeInTheDocument();
    // The panel starts fresh for NVDA: market buy, no stop price box holding 205.
    expect(screen.queryByLabelText(/Stop price/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Buy 1 NVDA MKT$/ }));
    await act(async () => { await flush(); });
    expect(tradeApi.placeLimitOrder).not.toHaveBeenCalled();
    expect(marketCalls()).toEqual([expect.objectContaining({ epic: 'NVDA', direction: 'BUY' })]);
  });
});

describe('guaranteed stop', () => {
  it('turns off with the stop loss, so the one-click buttons keep working', async () => {
    quote({ AAPL: [199.9, 200] });
    useSettingsStore.getState().updateOrderSettings('AAPL', { stopDistance: 1, guaranteedStop: true, stopOn: true });
    render(<><OrderPanel /><TradeControls ticker="AAPL" /></>);
    fireEvent.click(screen.getByRole('button', { name: 'SL 1.00' }));

    expect(useSettingsStore.getState().orderSettings.AAPL.guaranteedStop).toBe(false);
    expect(screen.getByRole('checkbox', { name: /Guaranteed stop/ })).not.toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: /^Buy 1 at/ }));
    await act(async () => { await flush(); });
    expect(marketCalls()).toEqual([expect.objectContaining({ epic: 'AAPL', direction: 'BUY' })]);
    expect(marketCalls()[0]).not.toHaveProperty('guaranteedStop');
  });

  it('an old saved GSL flag with no stop is ignored by the buttons instead of blocking them', async () => {
    quote({ AAPL: [199.9, 200] });
    useSettingsStore.getState().updateOrderSettings('AAPL', { stopDistance: 0, guaranteedStop: true });
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(screen.getByRole('button', { name: /^Buy 1 at/ }));
    await act(async () => { await flush(); });
    expect(marketCalls()).toHaveLength(1);
  });
});

describe('order confirmation speed', () => {
  it('asks the broker for the verdict within a fraction of a second, and stops once it has it', async () => {
    vi.useFakeTimers();
    quote({ AAPL: [100, 101] });
    await useTradeStore.getState().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', type: 'MARKET', bid: 100, ofr: 101 });
    await vi.advanceTimersByTimeAsync(ORDER_CONFIRM_POLL_DELAYS[0] + 10);
    expect(tradeApi.getConfirmation).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tradeApi.getConfirmation).toHaveBeenCalledTimes(1);
  });

  it('keeps asking, then gives up, while the broker has no verdict yet', async () => {
    vi.useFakeTimers();
    vi.mocked(tradeApi.getConfirmation).mockRejectedValue(new Error('404 not found yet'));
    await useTradeStore.getState().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', type: 'MARKET', bid: 100, ofr: 101 });
    await vi.advanceTimersByTimeAsync(ORDER_CONFIRM_POLL_DELAYS.reduce((a, b) => a + b, 0) + 1000);
    // One read as soon as the order is answered, then one after each back-off step.
    expect(tradeApi.getConfirmation).toHaveBeenCalledTimes(ORDER_CONFIRM_POLL_DELAYS.length + 1);
    expect(useTradeStore.getState().watchdogTimers).toEqual({});
  });
});

describe('market orders send the stop and target as distances', () => {
  it('lets the broker measure them from the real fill', async () => {
    useSettingsStore.getState().updateOrderSettings('AAPL', { tradeSize: 3, stopDistance: 1, takeProfitDistance: 2, stopOn: true, targetOn: true });
    quote({ AAPL: [100, 100.2] });
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(screen.getByRole('button', { name: /^Buy 3 at/ }));
    await act(async () => { await flush(); });
    const sent = marketCalls()[0];
    expect(sent).toMatchObject({ epic: 'AAPL', size: 3, direction: 'BUY', stopDistance: 1, profitDistance: 2 });
    expect(sent).not.toHaveProperty('stopLevel');
    expect(sent).not.toHaveProperty('profitLevel');
  });

  it('a working order still sends levels measured from its own price', async () => {
    quote({ AAPL: [100, 101] });
    await useTradeStore.getState().placeOrder({
      epic: 'AAPL', size: 1, direction: 'BUY', type: 'LIMIT', level: 99, stopDistance: 2, profitLevel: 104, bid: 100, ofr: 101,
    });
    expect(vi.mocked(tradeApi.placeLimitOrder).mock.calls[0][0]).toMatchObject({ level: 99, stopLevel: 97, profitLevel: 104 });
  });
});

describe('double-click on a one-click button', () => {
  it('sends one order when the second click lands after the broker already answered', async () => {
    quote({ AAPL: [100, 101] });
    render(<TradeControls ticker="AAPL" />);
    const buy = screen.getByRole('button', { name: /^Buy 1 at/ });
    fireEvent.click(buy);
    await act(async () => { await flush(); });
    fireEvent.click(buy);
    await act(async () => { await flush(); });
    expect(marketCalls()).toHaveLength(1);
    expect(toast.info).toHaveBeenCalledWith(expect.stringMatching(/ignored/), expect.anything());
  });

  it('a deliberate second order after the guard window goes through', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    quote({ AAPL: [100, 101] });
    render(<TradeControls ticker="AAPL" />);
    const buy = screen.getByRole('button', { name: /^Buy 1 at/ });
    fireEvent.click(buy);
    await act(async () => { await flush(); });
    vi.setSystemTime(Date.now() + ONE_CLICK_GUARD_MS + 50);
    quote({ AAPL: [100, 101] });
    fireEvent.click(buy);
    await act(async () => { await flush(); });
    expect(marketCalls()).toHaveLength(2);
  });

  it('the order panel button ignores a double-click too', async () => {
    quote({ AAPL: [100, 101] });
    render(<OrderPanel />);
    const send = screen.getByRole('button', { name: /^Buy 1 AAPL MKT$/ });
    fireEvent.click(send);
    await act(async () => { await flush(); });
    fireEvent.click(send);
    await act(async () => { await flush(); });
    expect(marketCalls()).toHaveLength(1);
  });
});

describe('frozen quote after the price stream stops', () => {
  it('refuses a one-click order on a quote older than the limit', async () => {
    quote({ AAPL: [100, 101, STALE_QUOTE_MS + 30_000] });
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(screen.getByRole('button', { name: /^Buy 1 at/ }));
    await act(async () => { await flush(); });
    expect(tradeApi.placeMarketOrder).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/No price update/));
  });

  it('refuses the order panel\'s market order on a stale quote', async () => {
    quote({ AAPL: [100, 101, STALE_QUOTE_MS + 30_000] });
    render(<OrderPanel />);
    expect(screen.getByRole('button', { name: /^Buy 1 AAPL MKT$/ })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(/No price update/);
  });

  it('still trades on a quote that is a few seconds old', async () => {
    quote({ AAPL: [100, 101, 5_000] });
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(screen.getByRole('button', { name: /^Buy 1 at/ }));
    await act(async () => { await flush(); });
    expect(marketCalls()).toHaveLength(1);
  });

  it('the price store stamps each quote with its local arrival time', () => {
    const before = Date.now();
    usePriceStore.getState().updatePrice('AAPL', 100, 101, 1);
    expect(usePriceStore.getState().prices.AAPL.receivedAt).toBeGreaterThanOrEqual(before);
  });
});

describe('SL and TP toggles beside the one-click buttons', () => {
  const defaults = { startWith: 'none', stopPercent: 0.5, rewardRisk: 2 };
  beforeEach(() => { useSettingsStore.setState({ bracketDefaults: defaults } as any); });

  it('shows No SL on a symbol with no stop and the stop once one is set', () => {
    quote({ AAPL: [100, 101] });
    render(<TradeControls ticker="AAPL" />);
    expect(screen.getByRole('button', { name: 'No SL' })).toBeInTheDocument();
    act(() => { useSettingsStore.getState().updateOrderSettings('AAPL', { stopDistance: 1, stopOn: true }); });
    expect(screen.queryByText('No SL')).toBeNull();
    expect(screen.getByRole('button', { name: 'SL 1.00' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('TP sits above SL', () => {
    quote({ AAPL: [100, 101] });
    render(<TradeControls ticker="AAPL" />);
    const [first, second] = screen.getAllByRole('button').filter((b) => /SL|TP/.test(b.textContent ?? ''));
    expect(first).toHaveTextContent('No TP');
    expect(second).toHaveTextContent('No SL');
  });

  it('clicking No SL turns on a stop of 0.5% of price, sent with a one-click buy', async () => {
    quote({ AAPL: [199.9, 200.1] });
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(screen.getByRole('button', { name: 'No SL' }));
    expect(screen.getByRole('button', { name: 'SL 1.20' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Buy 1 at/ }));
    await act(async () => { await flush(); });
    expect(marketCalls()[0]).toMatchObject({ epic: 'AAPL', direction: 'BUY', stopDistance: 1.2 });
    expect(marketCalls()[0]).not.toHaveProperty('profitDistance');
  });

  it('clicking No TP turns on a target of 2x the stop, sent with a one-click sell', async () => {
    quote({ AAPL: [199.9, 200.1] });
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(screen.getByRole('button', { name: 'No SL' }));
    fireEvent.click(screen.getByRole('button', { name: 'No TP' }));
    expect(screen.getByRole('button', { name: 'TP 2.40' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Sell 1 at/ }));
    await act(async () => { await flush(); });
    expect(marketCalls()[0]).toMatchObject({ direction: 'SELL', stopDistance: 1.2, profitDistance: 2.4 });
  });

  it('clicking SL again turns the stop off, and the guaranteed stop with it', async () => {
    quote({ AAPL: [199.9, 200.1] });
    useSettingsStore.getState().updateOrderSettings('AAPL', { stopDistance: 3, guaranteedStop: true, stopOn: true });
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(screen.getByRole('button', { name: 'SL 3.00' }));
    expect(useSettingsStore.getState().orderSettings.AAPL).toMatchObject({ stopOn: false, guaranteedStop: false });
    fireEvent.click(screen.getByRole('button', { name: /^Buy 1 at/ }));
    await act(async () => { await flush(); });
    expect(marketCalls()[0]).not.toHaveProperty('stopDistance');
    // Turned back on, the saved 3 points come back.
    fireEvent.click(screen.getByRole('button', { name: 'No SL' }));
    expect(screen.getByRole('button', { name: 'SL 3.00' })).toBeInTheDocument();
  });

  it('each symbol keeps its own toggles', () => {
    quote({ AAPL: [100, 101], MSFT: [400, 400.5] });
    render(<><TradeControls ticker="AAPL" /><TradeControls ticker="MSFT" /></>);
    fireEvent.click(screen.getAllByRole('button', { name: 'No SL' })[0]);
    expect(useSettingsStore.getState().orderSettings.AAPL?.stopOn).toBe(true);
    expect(useSettingsStore.getState().orderSettings.MSFT?.stopOn).toBeUndefined();
  });

  it('a changed percent resizes the automatic stop', () => {
    quote({ AAPL: [99.9, 100.1] });
    useSettingsStore.getState().updateOrderSettings('AAPL', { stopOn: true });
    render(<TradeControls ticker="AAPL" />);
    expect(screen.getByRole('button', { name: 'SL 0.70' })).toBeInTheDocument();
    act(() => { useSettingsStore.getState().updateBracketDefaults({ stopPercent: 1 }); });
    expect(screen.getByRole('button', { name: 'SL 1.20' })).toBeInTheDocument();
  });

  it('the order panel shows the same automatic stop and sends it', async () => {
    quote({ AAPL: [199.9, 200.1] });
    useSettingsStore.getState().updateOrderSettings('AAPL', { stopOn: true, targetOn: true });
    render(<OrderPanel />);
    expect(screen.getByText(/Stop at .*\(auto 0.5% \+ spread 0.20\)/)).toBeInTheDocument();
    expect(screen.getByText(/Target at .*\(auto 2x stop\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Buy 1 AAPL MKT$/ }));
    await act(async () => { await flush(); });
    expect(marketCalls()[0]).toMatchObject({ stopDistance: 1.2, profitDistance: 2.4 });
  });
});

describe('default SL and TP from the settings menu', () => {
  it('with the default (SL and TP) every chart starts with both on, no clicks needed', async () => {
    useSettingsStore.setState({ bracketDefaults: { startWith: 'both', stopPercent: 0.5, rewardRisk: 2 } } as any);
    quote({ AAPL: [199.9, 200.1], NVDA: [139.9, 140.1] });
    render(<><TradeControls ticker="AAPL" /><TradeControls ticker="NVDA" /></>);
    expect(screen.getByRole('button', { name: 'SL 1.20' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'TP 2.40' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'SL 0.90' })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /^Buy 1 at/ })[1]);
    await act(async () => { await flush(); });
    expect(marketCalls()[0]).toMatchObject({ epic: 'NVDA', stopDistance: 0.9, profitDistance: 1.8 });
  });

  it('an empty store (first run) starts with SL and TP on', () => {
    useSettingsStore.setState({ bracketDefaults: undefined } as any);
    quote({ AAPL: [99.9, 100.1] });
    render(<TradeControls ticker="AAPL" />);
    expect(screen.getByRole('button', { name: 'SL 0.70' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'TP 1.40' })).toBeInTheDocument();
  });

  it.each([
    ['sl', 'SL 0.70', 'No TP'],
    ['tp', 'No SL', 'TP 1.40'],
    ['none', 'No SL', 'No TP'],
  ])('start with %s', (startWith, sl, tp) => {
    useSettingsStore.setState({ bracketDefaults: { startWith, stopPercent: 0.5, rewardRisk: 2 } } as any);
    quote({ AAPL: [99.9, 100.1] });
    render(<TradeControls ticker="AAPL" />);
    expect(screen.getByRole('button', { name: sl })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: tp })).toBeInTheDocument();
  });

  it('changing the default resets the on/off clicked on each symbol', () => {
    useSettingsStore.setState({ bracketDefaults: { startWith: 'both', stopPercent: 0.5, rewardRisk: 2 } } as any);
    useSettingsStore.getState().updateOrderSettings('AAPL', { stopOn: false, tradeSize: 3, stopDistance: 2 });
    useSettingsStore.getState().updateBracketDefaults({ startWith: 'sl' });
    const aapl = useSettingsStore.getState().orderSettings.AAPL;
    expect(aapl).not.toHaveProperty('stopOn');
    expect(aapl).toMatchObject({ tradeSize: 3, stopDistance: 2 });
  });
});

describe('checks that already held', () => {
  it('right symbol and size per chart', async () => {
    useSettingsStore.getState().updateOrderSettings('MSFT', { tradeSize: 7 });
    quote({ AAPL: [100, 101], MSFT: [400, 400.5] });
    render(<><TradeControls ticker="AAPL" /><TradeControls ticker="MSFT" /></>);
    fireEvent.click(screen.getByRole('button', { name: /^Sell 7 at/ }));
    await act(async () => { await flush(); });
    expect(marketCalls()[0]).toMatchObject({ epic: 'MSFT', size: 7, direction: 'SELL' });
    expect(marketCalls()[0]).not.toHaveProperty('stopDistance');
  });

  it('a working order leaves in the same tick, on the account it was placed on, and a later session change keeps it out of the new view', async () => {
    // Preparing an order awaits nothing, so no session change can slip in between the click and
    // the send (an earlier `await import()` here opened that gap and delayed every limit/stop).
    quote({ AAPL: [100, 101] });
    const p = useTradeStore.getState().placeOrder({ epic: 'AAPL', size: 1, direction: 'BUY', type: 'LIMIT', level: 99 });
    expect(tradeApi.placeLimitOrder).toHaveBeenCalledTimes(1);
    useTradeStore.getState().resetTradeState();
    const reference = await p;
    expect(useTradeStore.getState().pendingOrders[reference]).toBeUndefined();
  });
});
