import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';

vi.mock('../../src/lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

import { barReader, lastBarIndex, seriesIndexRange } from '../../src/lib/seriesBars';
import { ChartAlertCloseButtons } from '../../src/components/ChartAlertCloseButtons';
import { useAlertStore } from '../../src/store/useAlertStore';

/** Bars at logical indexes 0..n-1, answering like lightweight-charts' series API. */
function fakeSeries(n: number) {
  const bars = Array.from({ length: n }, (_, i) => ({ time: 1000 + i * 60, open: i, high: i, low: i, close: i }));
  return {
    data: vi.fn(() => bars.map((b) => ({ ...b }))),
    dataByIndex: vi.fn((i: number) => (bars[i] ? { ...bars[i] } : null)),
    barsInLogicalRange: vi.fn((range: { from: number; to: number }) =>
      n === 0 ? null : { barsBefore: range.from - 0, barsAfter: n - 1 - range.to }),
  };
}

describe('series reads without copying every bar', () => {
  it('finds the last bar index and reads bars by index, never calling data()', () => {
    const series = fakeSeries(5000);
    expect(lastBarIndex(series as any)).toBe(4999);
    expect(seriesIndexRange(series as any)).toEqual({ first: 0, last: 4999 });
    const { bar, range } = barReader(series as any);
    expect(range).toEqual({ first: 0, last: 4999 });
    expect(bar(10)?.time).toBe(1600);
    expect(bar(5000)).toBeNull();
    expect(series.data).not.toHaveBeenCalled();
  });

  it('is empty for an empty series', () => {
    expect(lastBarIndex(fakeSeries(0) as any)).toBeNull();
  });

  it('falls back to data() for a series without index reads', () => {
    const series = { data: () => [{ time: 1 }, { time: 2 }] };
    expect(lastBarIndex(series as any)).toBe(1);
    expect(barReader(series as any).bar(1)?.time).toBe(2);
  });
});

describe('alert tabs follow chart paints instead of a 60 fps loop', () => {
  beforeEach(() => {
    cleanup();
    document.body.innerHTML = '';
    useAlertStore.setState({ alerts: [] });
  });

  it('re-places tabs after a chart paint and runs no animation loop', async () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame');
    let primitive: { updateAllViews: () => void } | null = null;
    let offset = 0;
    const series = {
      priceToCoordinate: (price: number) => 1000 - price * 100 + offset,
      attachPrimitive: vi.fn((p) => { primitive = p; }),
      detachPrimitive: vi.fn(),
    };
    act(() => {
      useAlertStore.getState().addAlert('EURUSD', 5, 4);
    });
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientHeight', { value: 600 });
    document.body.appendChild(container);
    const { unmount } = render(
      <ChartAlertCloseButtons
        chartContainerRef={{ current: container }}
        priceSeriesRef={{ current: series as any }}
        chartRef={{ current: { priceScale: () => ({ width: () => 64 }) } as any }}
        ticker="EURUSD"
      />,
      { container },
    );
    const tab = container.querySelector('[data-testid="alert-line-marker"]') as HTMLDivElement;
    expect(tab.style.top).toBe('492px');
    expect(series.attachPrimitive).toHaveBeenCalledTimes(1);
    expect(raf).not.toHaveBeenCalled();

    // The chart rescales and paints: the tab moves with it.
    offset = 20;
    primitive!.updateAllViews();
    await Promise.resolve();
    expect(tab.style.top).toBe('512px');

    unmount();
    expect(series.detachPrimitive).toHaveBeenCalledWith(primitive);
    raf.mockRestore();
  });
});
