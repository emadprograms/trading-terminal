import React from 'react';
import { render, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import ChartUnit from '../../src/components/ChartUnit';
import ErrorBoundary from '../../src/components/ErrorBoundary';
import { usePriceStore } from '../../src/store/usePriceStore';

/**
 * Mounts the real chart card (real chart hooks, real header and trade controls),
 * with only the charting library and its plugins faked, to catch render crashes.
 */
const h = vi.hoisted(() => {
  const makeSeries = () => ({
    setData: vi.fn(),
    update: vi.fn(),
    data: vi.fn(() => []),
    applyOptions: vi.fn(),
    attachPrimitive: vi.fn(),
    createPriceLine: vi.fn(() => ({ applyOptions: vi.fn() })),
    removePriceLine: vi.fn(),
    priceScale: vi.fn(() => ({ applyOptions: vi.fn() })),
    coordinateToPrice: vi.fn(() => 100),
    priceToCoordinate: vi.fn(() => 10),
  });
  const timeScale = {
    getVisibleLogicalRange: vi.fn(() => null),
    setVisibleLogicalRange: vi.fn(),
    scrollToPosition: vi.fn(),
    options: vi.fn(() => ({ rightOffset: 15, barSpacing: 6 })),
    subscribeVisibleLogicalRangeChange: vi.fn(),
    unsubscribeVisibleLogicalRangeChange: vi.fn(),
    timeToCoordinate: vi.fn(() => 10),
    width: vi.fn(() => 1000),
  };
  const series = { price: makeSeries(), volume: makeSeries() };
  const chart = {
    timeScale: () => timeScale,
    priceScale: vi.fn(() => ({ applyOptions: vi.fn(), options: () => ({ autoScale: true }) })),
    applyOptions: vi.fn(),
    addCandlestickSeries: vi.fn(() => series.price),
    addHistogramSeries: vi.fn(() => series.volume),
    remove: vi.fn(),
    subscribeClick: vi.fn(),
    unsubscribeClick: vi.fn(),
    subscribeCrosshairMove: vi.fn(),
    unsubscribeCrosshairMove: vi.fn(),
    subscribeDblClick: vi.fn(),
    unsubscribeDblClick: vi.fn(),
  };
  return { series, chart };
});

vi.mock('lightweight-charts', () => ({ createChart: () => h.chart }));

vi.mock('../../src/hooks/chart/useChartPlugins', () => {
  const plugins = {
    shadingPluginRef: { current: null },
    vpPluginRef: { current: null },
    rayPluginRef: { current: null },
    rectPluginRef: { current: null },
    tradePluginRef: { current: null },
    updateShadingConfig: () => {},
    pluginVersion: 0,
  };
  return { useChartPlugins: () => plugins };
});

vi.mock('../../src/lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

afterEach(() => cleanup());

describe('ChartUnit mounts with the real chart hooks', () => {
  it('renders the header trade controls without a render error', async () => {
    const { container, rerender } = render(
      <ErrorBoundary><ChartUnit id={1} initialTicker="US500" initialTf="5min" onUpdateDrawings={() => {}} isMaximized={false} onToggleMaximize={() => {}} /></ErrorBoundary>
    );
    await act(async () => { usePriceStore.getState().updatePrice('US500', 5000, 5000.5, 1); });
    rerender(
      <ErrorBoundary><ChartUnit id={1} initialTicker="US500" initialTf="5min" onUpdateDrawings={() => {}} isMaximized={false} onToggleMaximize={() => {}} /></ErrorBoundary>
    );
    expect(container.textContent).not.toMatch(/Chart Error/);
    expect(container.querySelector('.chart-header .trade-controls')).not.toBeNull();
    // Price-only sell and buy buttons; the order options live in the order panel.
    expect(container.querySelectorAll('.chart-header .trade-btn')).toHaveLength(2);
    expect(container.querySelector('.chart-header .order-chip')).toBeNull();
  });
});
