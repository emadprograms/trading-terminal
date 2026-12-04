import React from 'react';
import { render, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import ChartUnit from '../../src/components/ChartUnit';
import { useWorkspaceStore } from '../../src/store/useWorkspaceStore';

/**
 * ChartUnit handed useChartLifecycle a new `{ rays: [], rects: [] }` and a new
 * onFocus function on every render, defeating every dependency comparison on them.
 */

const h = vi.hoisted(() => ({
  lifecycleParams: [] as any[],
  data: {
    ticker: 'AAPL',
    timeframe: '5min',
    showEth: false,
    setShowEth: () => {},
    setTicker: () => {},
    setTimeframe: () => {},
    chartData: [],
    boundaryTime: null,
    localMasterData: [],
    isLoadingHistory: false,
    pendingHistoryPrependRef: { current: null },
    stitchingError: null,
  },
}));

vi.mock('../../src/hooks/useChartData', () => ({ useChartData: () => h.data }));
vi.mock('../../src/hooks/useChartLifecycle', () => ({
  useChartLifecycle: (params: any) => {
    h.lifecycleParams.push(params);
    return { tradePluginRef: { current: null }, pluginVersion: 0, isViewModified: false, resetView: () => {}, isHydrated: false };
  },
}));
vi.mock('../../src/hooks/useTradeManager', () => ({ useTradeManager: () => ({ markers: [] }) }));
vi.mock('../../src/hooks/chart/useChartAlerts', () => ({ useChartAlerts: () => {} }));
vi.mock('../../src/components/ChartHeader', () => ({ ChartHeader: () => null }));
vi.mock('../../src/components/ChartCanvas', () => ({ ChartCanvas: () => null }));
vi.mock('../../src/components/TradeControls', () => ({ TradeControls: () => null }));
vi.mock('../../src/lib/ws-manager', () => ({ wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() } }));

const noop = () => {};

const unit = (props: Partial<React.ComponentProps<typeof ChartUnit>> = {}) => (
  <ChartUnit
    id={3}
    initialTicker="AAPL"
    initialTf="5min"
    initialEth={false}
    onToggleMaximize={noop}
    isMaximized={false}
    allDrawings={{}}
    onUpdateDrawings={noop}
    onTimeframeChange={noop}
    groupColor="none"
    {...props}
  />
);

const latest = () => h.lifecycleParams[h.lifecycleParams.length - 1];

describe('ChartUnit props for useChartLifecycle', () => {
  beforeEach(() => {
    h.lifecycleParams.length = 0;
    useWorkspaceStore.setState({ selectedId: null });
  });

  afterEach(() => cleanup());

  it('passes the same empty drawings object on every render', () => {
    const { rerender } = render(unit());
    const first = latest().drawings;

    rerender(unit({ isMaximized: true }));
    rerender(unit({ allDrawings: { MSFT: { rays: [], rects: [] } } }));

    expect(h.lifecycleParams.length).toBeGreaterThan(2);
    expect(latest().drawings).toBe(first);
    expect(first).toEqual({ rays: [], rects: [] });
  });

  it('still passes the drawings stored for the ticker', () => {
    const stored = { rays: [{ price: 1, time: 1 as any }], rects: [] };
    render(unit({ allDrawings: { AAPL: stored } }));
    expect(latest().drawings).toBe(stored);
  });

  it('keeps onFocus stable across renders and it still selects this chart', () => {
    const { rerender } = render(unit());
    const first = latest().onFocus;

    rerender(unit({ isMaximized: true }));
    act(() => latest().onFocus());

    expect(latest().onFocus).toBe(first);
    expect(useWorkspaceStore.getState().selectedId).toBe('3');
  });
});
