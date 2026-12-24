import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bollinger, ema, macd, panelShare, resolveIndicators, rsi, sma } from '../../src/lib/chartIndicators';
import { IndicatorPlugin } from '../../src/lib/IndicatorPlugin';
import { scaleMargins } from '../../src/hooks/chart/useChartIndicators';
import { ChartHeader } from '../../src/components/ChartHeader';
import { setupParts } from '../../src/lib/setupParts';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import { useWorkspaceStore } from '../../src/store/useWorkspaceStore';

const last = <T,>(list: T[]) => list[list.length - 1];

describe('indicator maths', () => {
  it('SMA and EMA are empty until enough candles exist', () => {
    expect(sma([1, 2, 3, 4], 3)).toEqual([null, null, 2, 3]);
    // Starts at the average of the first 3, then moves half the way to each close.
    expect(ema([1, 2, 3, 5, 5], 3)).toEqual([null, null, 2, 3.5, 4.25]);
    expect(sma([1, 2], 3)).toEqual([null, null]);
  });

  it('Bollinger Bands are 2 standard deviations around the average', () => {
    const { middle, upper, lower } = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8); // mean 5, deviation 2
    expect([last(middle), last(upper), last(lower)]).toEqual([5, 9, 1]);
    expect(upper.slice(0, 7).every((v) => v === null)).toBe(true);
  });

  it('RSI smooths the way Wilder described, and stays within 0 to 100', () => {
    // Expected values worked out separately, with exact decimals.
    const prices = [44.3389, 44.0902, 44.1497, 43.6124, 44.3278, 44.8264, 45.0955, 45.4245, 45.8433, 46.0826, 45.8931, 46.0328, 45.614, 46.282, 46.282, 46.0028, 46.0328];
    const values = rsi(prices, 14);
    expect(values.slice(0, 14).every((v) => v === null)).toBe(true);
    expect(values[14]).toBeCloseTo(70.533, 3);
    expect(values[15]).toBeCloseTo(66.319, 3);
    expect(values[16]).toBeCloseTo(66.55, 3);
    expect(last(rsi([1, 2, 3, 4], 3))).toBe(100);
    expect(last(rsi([4, 3, 2, 1], 3))).toBe(0);
    expect(last(rsi([1, 1, 1, 1], 3))).toBe(50);
  });

  it('MACD is the gap between its averages, with the signal 8 candles later', () => {
    const closes = Array.from({ length: 60 }, (_, i) => 100 + i);
    const { line, signal, histogram } = macd(closes);
    expect(line.findIndex((v) => v !== null)).toBe(25);
    expect(signal.findIndex((v) => v !== null)).toBe(33);
    // On a steady climb of 1 per candle an EMA trails by (length - 1) / 2: 12.5 - 5.5.
    expect(last(line)).toBeCloseTo(7);
    expect(last(histogram)).toBeCloseTo(0);
    expect(macd([1, 2, 3])).toEqual({ line: [null, null, null], signal: [null, null, null], histogram: [null, null, null] });
  });
});

describe('choices per chart', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ indicators: {} });
    useSettingsStore.setState({ showVwap: false, showAtr: false });
  });
  afterEach(cleanup);

  it('a damaged save falls back to the defaults', () => {
    const r = resolveIndicators({ rsi: { on: 'yes', length: 'x' }, emaFast: null, smaLong: { on: true, length: 9999 } } as any);
    expect(r.rsi).toEqual({ on: false, length: 14 });
    expect(r.emaFast).toEqual({ on: false, length: 9 });
    expect(r.smaLong).toEqual({ on: true, length: 500 });
  });

  it('switches one chart only, stays open, and is part of the shared layout', () => {
    const header = (chartId: string) => (
      <ChartHeader chartId={chartId} ticker="SPY" setTicker={() => {}} timeframe="5min" setTimeframe={() => {}} showEth setShowEth={() => {}}
        showVP={false} setShowVP={() => {}} isDrawingMode={false} setIsDrawingMode={() => {}} drawType="ray" setDrawType={() => {}}
        groupColor="none" onUpdateDrawings={() => {}} isMaximized={false} onToggleMaximize={() => {}} />
    );
    render(header('2'));
    fireEvent.click(screen.getByRole('button', { name: 'Indicators' }));
    fireEvent.click(screen.getByRole('switch', { name: 'RSI 14' }));
    fireEvent.click(screen.getByRole('switch', { name: 'EMA 9' }));
    const length = screen.getByLabelText('EMA 9 length in candles');
    fireEvent.change(length, { target: { value: '12' } });
    expect(useWorkspaceStore.getState().indicators['2'].emaFast).toEqual({ on: true }); // not while typing
    fireEvent.blur(length);
    expect(screen.getByRole('switch', { name: 'EMA 12' })).toHaveAttribute('aria-checked', 'true');
    expect(useWorkspaceStore.getState().indicators).toEqual({ 2: { rsi: { on: true }, emaFast: { on: true, length: 12 } } });
    const layout = setupParts().find((p) => p.key === 'layout')!;
    expect(layout.pick()).toMatchObject({ indicators: { 2: { rsi: { on: true } } } });

    // A narrow chart opens the same list from the gear menu.
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.click(screen.getByTitle('Settings & Tools'));
    fireEvent.click(screen.getByText('Indicators...'));
    expect(screen.getByRole('switch', { name: 'RSI 14' })).toBeInTheDocument();
  });

  it('VWAP switched on for every chart before stays on until changed on a chart', () => {
    expect(resolveIndicators({}, { vwap: true }).vwap.on).toBe(true);
    expect(resolveIndicators({ vwap: { on: false } }, { vwap: true }).vwap.on).toBe(false);
  });

  it('strips take their room from the candles and the volume, without overlap', () => {
    expect(scaleMargins(0)).toEqual({ price: { top: 0.1, bottom: 0.15 }, volume: { top: 0.85, bottom: 0 } });
    for (const n of [1, 2]) {
      const { price, volume } = scaleMargins(n);
      expect(volume.bottom).toBeCloseTo(n * panelShare(n));
      expect(1 - price.bottom).toBeCloseTo(volume.top);
      expect(price.top + price.bottom).toBeLessThan(1);
    }
  });
});

describe('indicator drawing', () => {
  const setup = (closes: number[]) => {
    let onData: (scope: 'full' | 'update') => void = () => {};
    const data = vi.fn(() => closes.map((close, time) => ({ time, close })));
    const series = {
      data, dataByIndex: (i: number) => (closes[i] === undefined ? null : { close: closes[i] }),
      barsInLogicalRange: ({ to }: { to: number }) => (closes.length ? { barsBefore: 0, barsAfter: closes.length - 1 - to } : null),
      subscribeDataChanged: (f: typeof onData) => { onData = f; }, unsubscribeDataChanged: vi.fn(),
    };
    const plugin = new IndicatorPlugin();
    plugin.attached({ chart: {}, series, requestUpdate: () => {} } as any);
    return { plugin, closes, data, series, tick: (scope: 'full' | 'update' = 'update') => onData(scope) };
  };

  it('follows the live candle without reading every candle again', () => {
    const { plugin, closes, data, tick } = setup([1, 2, 3]);
    expect(plugin.paneViews()).toHaveLength(0);
    plugin.setConfig(resolveIndicators({ smaMid: { on: true, length: 2 } }), 'oled');
    expect(plugin._computed().averages.smaMid).toEqual([null, 1.5, 2.5]);
    data.mockClear();
    closes[2] = 5; tick();
    expect(plugin._computed().averages.smaMid).toEqual([null, 1.5, 3.5]);
    closes.push(7); tick();
    expect(plugin._computed().averages.smaMid).toEqual([null, 1.5, 3.5, 6]);
    expect(data).not.toHaveBeenCalled();
    closes.splice(0, 4, 10, 20); tick('full'); // another symbol
    expect(plugin._computed().averages.smaMid).toEqual([null, 15]);
    closes.splice(0, 2); tick('full');
    expect(plugin._computed().averages.smaMid).toEqual([]);
  });

  it('covers a strip from the front to the back, so the crosshair stays on top', () => {
    const { plugin } = setup(Array.from({ length: 40 }, (_, i) => 100 + i));
    plugin._chart = { timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 0, to: 39 }), logicalToCoordinate: (i: number) => i * 5, options: () => ({ barSpacing: 5 }) }) } as any;
    plugin._series!.priceFormatter = () => ({ format: (p: number) => p.toFixed(2) }) as any;
    plugin.setConfig(resolveIndicators({ rsi: { on: true }, macd: { on: true } }), 'oled');
    const drawn: string[] = [];
    const context = new Proxy({ measureText: () => ({ width: 10 }) } as any, {
      get: (t, k) => t[k] ?? ((...a: any[]) => { if (k === 'fillRect' || k === 'fillText') drawn.push(`${String(k)} ${a.join(' ')} ${t.globalCompositeOperation}`); }),
    });
    plugin._drawStrips({ context, mediaSize: { width: 200, height: 1000 } });
    expect(drawn[0]).toBe('fillText RSI 14  100.0 8 673 destination-over');
    const backgrounds = drawn.filter((d) => /^fillRect 0 \d+ 200 170 /.test(d));
    expect(backgrounds).toEqual(['fillRect 0 660 200 170 destination-over', 'fillRect 0 830 200 170 destination-over']);
    expect(drawn[drawn.length - 1]).toBe(backgrounds[1]);
  });

  it('puts nothing on the price axis that could move the BID and ASK labels', () => {
    const { plugin, series } = setup([1, 2, 3]);
    plugin.setConfig(resolveIndicators({ rsi: { on: true } }), 'oled');
    plugin.setVwap(2);
    expect('priceAxisViews' in plugin).toBe(false);
    expect(plugin.priceAxisPaneViews()).toHaveLength(1);
    plugin.setConfig(resolveIndicators({}), 'oled');
    expect(plugin.priceAxisPaneViews()).toHaveLength(0);
    expect(plugin.paneViews().length).toBeGreaterThan(0); // the VWAP value
    act(() => plugin.detached());
    expect(series.unsubscribeDataChanged).toHaveBeenCalled();
  });
});
