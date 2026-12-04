import { describe, it, expect, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useTradeManager } from '../../src/hooks/useTradeManager';
import { useTradeStore } from '../../src/store/useTradeStore';

describe('useTradeManager STRESS TESTS', () => {
  it('should handle rapid renders', () => {
    const mockRefs = {
      ticker: 'AAPL',
      chartData: [],
      chartContainerRef: { current: null } as any,
      chartRef: { current: null } as any,
      priceSeriesRef: { current: null } as any,
      tradePluginRef: { current: null } as any,
      pluginVersion: 0,
    };
    
    const { result, rerender } = renderHook(() => useTradeManager(mockRefs));
    
    for(let i=0; i<100; i++) {
      rerender();
    }
    
    expect(result.current.markers).toBeInstanceOf(Array);
  });

  it('should map many executions onto a large series synchronously and fast', () => {
    // Generate massive mock chart data (hour-aligned 1H bars starting 2020-09-13T13:00Z) and executions
    const base = 1600002000;
    const chartData = Array.from({ length: 10000 }).map((_, i) => ({
      time: base + i * 3600,
      open: 100, high: 101, low: 99, close: 100
    }));
    const series = {
      data: () => chartData,
      dataByIndex: (i: number) => chartData[Math.min(i, chartData.length - 1)] ?? null,
      subscribeDataChanged: vi.fn(),
      unsubscribeDataChanged: vi.fn(),
    };

    useTradeStore.setState({
      executions: Array.from({ length: 500 }).map((_, i) => ({
        id: `exec_${i}`,
        dealId: `deal_${i}`,
        epic: 'AAPL',
        size: 1,
        price: 100,
        direction: 'BUY',
        // 20 minutes into every 10th bar (ms)
        timestamp: (base + i * 3600 * 10 + 1200) * 1000,
        action: 'ENTRY'
      })),
      positions: [],
      pendingOrders: {}
    } as any);

    const mockRefs = {
      ticker: 'AAPL',
      timeframe: '1H' as const,
      showEth: true,
      chartData: chartData as any,
      chartContainerRef: { current: document.createElement('div') } as any,
      chartRef: { current: null } as any,
      priceSeriesRef: { current: series } as any,
      tradePluginRef: { current: { setItems: vi.fn(), setHoveredExecutions: vi.fn(), registerBadgeRef: vi.fn() } } as any,
      pluginVersion: 0,
    };

    const start = performance.now();
    const { result } = renderHook(() => useTradeManager(mockRefs));
    const renderDuration = performance.now() - start;

    // Render must be fast even if synchronous (series bars are indexed once per data change)
    expect(renderDuration).toBeLessThan(50); // Less than 50ms for initial render

    // Every execution lands exactly on its hourly bar
    const executionMarkers = result.current.markers.filter(m => m.type === 'EXECUTION');
    expect(executionMarkers.length).toBe(500);
    executionMarkers.forEach((m, i) => expect(m.time).toBe(base + i * 3600 * 10));
  });
});
