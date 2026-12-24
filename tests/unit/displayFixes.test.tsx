import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { http, HttpResponse } from 'msw';
import { fireEvent, render, renderHook, screen } from '@testing-library/react';
import { server } from '../setup';
import { authenticate } from '../helpers/market-details';
import { makeBars, makeEnv, T0 } from '../helpers/primitive-env';
import { useChartDrawings } from '../../src/hooks/chart/useChartDrawings';
import { TradeControls } from '../../src/components/TradeControls';
import { OrderPanel } from '../../src/components/OrderPanel';
import { usePriceStore } from '../../src/store/usePriceStore';
import { useInstrumentStore } from '../../src/store/useInstrumentStore';
import { useTradeStore } from '../../src/store/useTradeStore';
import { useSettingsStore, DEFAULT_SIZING_RULES } from '../../src/store/useSettingsStore';
import { useAlertStore } from '../../src/store/useAlertStore';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), promise: vi.fn(), success: vi.fn() } }));
vi.mock('../../src/hooks/useSelectedChartEpic', () => ({ useSelectedChartEpic: () => 'QUIET' }));
import { toast } from 'sonner';

describe('double-click right of the last candle', () => {
  function setup() {
    const { chart, series } = makeEnv(makeBars(20)) as any;
    series.coordinateToPrice = (y: number) => 200 - (y / 400) * 100; // 150 sits at y 200
    let dblClick: (param: any) => void = () => {};
    Object.assign(chart, {
      subscribeClick: vi.fn(), unsubscribeClick: vi.fn(), subscribeCrosshairMove: vi.fn(), unsubscribeCrosshairMove: vi.fn(),
      subscribeDblClick: (fn: any) => { dblClick = fn; }, unsubscribeDblClick: vi.fn(),
    });
    const onUpdateDrawings = vi.fn();
    renderHook(() => useChartDrawings({
      chartRef: { current: chart }, priceSeriesRef: { current: series }, chartContainerRef: { current: document.createElement('div') },
      isDrawingMode: false, drawType: 'ray', rectAnchor: null, setRectAnchor: vi.fn(), ghostPoint: null, setGhostPoint: vi.fn(),
      drawings: { rays: [{ price: 150, time: T0 as any }], rects: [] }, ticker: 'AAPL', onUpdateDrawings,
    } as any));
    return { dblClick: (y: number) => dblClick({ point: { x: 5000, y } }), onUpdateDrawings }; // no time: empty space
  }

  it('removes the ray running through the empty space', () => {
    const { dblClick, onUpdateDrawings } = setup();
    dblClick(200);
    expect(onUpdateDrawings).toHaveBeenCalledWith('AAPL', 'rays', []);
  });

  it('does nothing away from the line', () => {
    const { dblClick, onUpdateDrawings } = setup();
    dblClick(260);
    expect(onUpdateDrawings).not.toHaveBeenCalled();
  });
});

describe('last known price of a quiet symbol', () => {
  const placeOrder = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    placeOrder.mockResolvedValue(undefined);
    usePriceStore.setState({ prices: {}, lastKnown: { QUIET: { bid: 343.02, ask: 343.38 } } });
    useInstrumentStore.setState({ declared: { QUIET: 2 } });
    useTradeStore.setState({ placeOrder, positions: [], executingOperations: new Set() } as any);
    useSettingsStore.setState({ orderSettings: {}, sizingRules: DEFAULT_SIZING_RULES } as any);
  });

  it('comes with the market details, and never lands among the live quotes', async () => {
    usePriceStore.setState({ prices: {}, lastKnown: {} });
    server.use(http.get('*/api/market/v1/markets', () => HttpResponse.json({ marketDetails: [
      { instrument: { epic: 'SNAPA' }, snapshot: { decimalPlacesFactor: 2, bid: 10.1, offer: 10.2 } },
      { instrument: { epic: 'SNAPB' }, snapshot: { decimalPlacesFactor: 2, bid: null, offer: 0 } },
    ] })));
    authenticate();
    useInstrumentStore.getState().requestDetails(['SNAPA', 'SNAPB']);
    await vi.waitFor(() => expect(usePriceStore.getState().lastKnown).toEqual({ SNAPA: { bid: 10.1, ask: 10.2 } }));
    expect(usePriceStore.getState().prices).toEqual({});
  });

  it('shows dimmed on the chart buttons, which still refuse to send an order', () => {
    render(<TradeControls ticker="QUIET" />);
    const buy = screen.getByRole('button', { name: 'Buy 1 at 343.38' });
    expect(buy.querySelector('.is-last-known')).not.toBeNull();
    fireEvent.click(buy);
    fireEvent.click(screen.getByRole('button', { name: 'Sell 1 at 343.02' }));
    expect(placeOrder).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Waiting for a live price.');
  });

  it('gives way to the first live quote', () => {
    usePriceStore.getState().updatePrice('QUIET', 344, 344.4, Date.now());
    render(<TradeControls ticker="QUIET" />);
    const buy = screen.getByRole('button', { name: 'Buy 1 at 344.40' });
    expect(buy.querySelector('.is-last-known')).toBeNull();
    fireEvent.click(buy);
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });

  it('shows in the order panel with the market order still blocked', () => {
    render(<OrderPanel {...({ onCollapse: vi.fn() } as any)} />);
    expect(screen.getByText('343.38')).toHaveClass('is-last-known');
    expect(screen.getByRole('status')).toHaveTextContent('Waiting for a live price.');
    expect(screen.getByRole('button', { name: 'Buy 1 QUIET MKT' })).toBeDisabled();
  });

  it('never fires an alert', () => {
    useAlertStore.setState({ alerts: [] });
    useAlertStore.getState().addAlert('QUIET', 340);
    const before = useAlertStore.getState().alerts;
    usePriceStore.getState().setLastKnown({ QUIET: { bid: 330, ask: 330.2 } });
    usePriceStore.getState().setLastKnown({ QUIET: { bid: 350, ask: 350.2 } });
    expect(before).toHaveLength(1);
    expect(useAlertStore.getState().alerts).toBe(before);
  });
});

describe('menus hold their contents', () => {
  const css = readFileSync(resolve(__dirname, '../../src/index.css'), 'utf8');
  it('the size menu lets its Risk / Reward line wrap', () => {
    expect(css).toMatch(/\.trade-size-menu \{[^}]*white-space: normal;/);
  });
  it('the two-column settings rows can shrink to the menu', () => {
    expect(css).toMatch(/\.settings-row \{[^}]*minmax\(0, 1fr\)/);
  });
});
