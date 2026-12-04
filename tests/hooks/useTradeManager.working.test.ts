import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useTradeManager } from '../../src/hooks/useTradeManager';
import { useTradeStore } from '../../src/store/useTradeStore';

/** A resting (WORKING) LIMIT/STOP order must keep its line on the chart. */
describe('useTradeManager - WORKING orders', () => {
  beforeEach(() => {
    useTradeStore.getState().resetTradeState();
  });

  it('draws a marker for a WORKING order and none for a rejected one', () => {
    const base = { epic: 'AAPL', size: 1, direction: 'BUY', type: 'LIMIT', timestamp: Date.now() };
    useTradeStore.setState({
      pendingOrders: {
        REF: { ...base, dealReference: 'REF', status: 'WORKING', level: 95, dealId: 'wo-1', workingOrderId: 'wo-1' },
        BAD: { ...base, dealReference: 'BAD', status: 'REJECTED', level: 90 },
      } as any,
    });

    const { result } = renderHook(() =>
      useTradeManager({
        ticker: 'AAPL',
        timeframe: '1min',
        showEth: true,
        chartData: [],
        chartContainerRef: { current: document.createElement('div') } as any,
        chartRef: { current: null } as any,
        priceSeriesRef: { current: null } as any,
        tradePluginRef: { current: { setItems: () => {}, setHoveredExecutions: () => {}, registerBadgeRef: () => {} } } as any,
        pluginVersion: 0,
      }),
    );

    const prices = result.current.markers.map((m: any) => m.price);
    expect(prices).toContain(95);
    expect(prices).not.toContain(90);
  });
});
