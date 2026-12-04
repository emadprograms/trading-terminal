import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useTradeManager } from '../../src/hooks/useTradeManager';
import { useTradeStore } from '../../src/store/useTradeStore';

// Mock useTradeStore
vi.mock('../../src/store/useTradeStore', () => ({
  useTradeStore: vi.fn(),
}));

describe('useTradeManager - Markers', () => {
  it('should calculate the exact correct timestamp and price for EXECUTION markers', () => {
    // 1. Mock execution data: Trade executed at timestamp 1700000050 (Unix seconds)
    // In milliseconds, that's 1700000050000 (2023-11-14 22:14:10 UTC)
    const mockExecutionTimeMs = 1700000050000;

    // We mock the Zustand store to return a specific execution
    (useTradeStore as unknown as any).mockImplementation((selector: any) => {
      const state = {
        positions: [],
        pendingOrders: {},
        executions: [
          {
            id: 'exec-1',
            epic: 'AAPL',
            price: 150.5,
            direction: 'BUY',
            size: 10,
            timestamp: mockExecutionTimeMs,
          }
        ],
      };
      return selector(state);
    });

    // 2. Chart data: three 1-minute candles (Unix seconds). The series holds the same bars.
    const mockChartData = [
      { time: 1699999920, open: 150, high: 151, low: 149, close: 150 }, // Bar 0
      { time: 1699999980, open: 150, high: 151, low: 149, close: 150 }, // Bar 1
      { time: 1700000040, open: 150, high: 152, low: 148, close: 150 }, // Bar 2 (22:14:00 - 22:14:59)
    ];
    const series = {
      data: () => mockChartData,
      dataByIndex: (i: number) => mockChartData[Math.min(i, mockChartData.length - 1)] ?? null,
      subscribeDataChanged: vi.fn(),
      unsubscribeDataChanged: vi.fn(),
    };

    const mockRefs = {
      ticker: 'AAPL',
      timeframe: '1min' as const,
      showEth: true, // 22:14 UTC is post-market for AAPL
      chartData: mockChartData as any,
      chartContainerRef: { current: document.createElement('div') } as any,
      chartRef: { current: null } as any,
      priceSeriesRef: { current: series } as any,
      tradePluginRef: { current: { setItems: vi.fn(), setHoveredExecutions: vi.fn(), registerBadgeRef: vi.fn() } } as any,
      pluginVersion: 0,
    };

    // 3. Render hook
    const { result } = renderHook(() => useTradeManager(mockRefs));

    // 4. Find the EXECUTION marker
    const markers = result.current.markers;
    const executionMarker = markers.find(m => m.type === 'EXECUTION');

    expect(executionMarker).toBeDefined();

    // 5. The fill at 22:14:10 belongs to the 1-minute candle that starts at 22:14:00 (1700000040).
    // The marker's time must be exactly that bar time so it attaches to that candle on the chart,
    // and the arrow anchors come from that bar.
    expect(executionMarker?.time).toBe(1700000040);
    expect(executionMarker?.price).toBe(150.5);
    expect(executionMarker?.candleLow).toBe(148);
    expect(executionMarker?.candleHigh).toBe(152);
  });
});
