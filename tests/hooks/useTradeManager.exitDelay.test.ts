import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useTradeManager } from '../../src/hooks/useTradeManager';
import { useTradeStore } from '../../src/store/useTradeStore';
import type { Position } from '../../src/types/trade';

/**
 * Regression tests for issue (7) of chart-execution-markers:
 * - badges of the previous symbol must not survive a ticker switch
 * - the 500ms anti-flicker exit delay must be measured from when the item disappeared,
 *   not restarted by every new positions/pendingOrders array.
 */

const pos = (dealId: string, epic: string): Position => ({
  dealId, epic, size: 1, entryPrice: 100, direction: 'BUY', timestamp: 0,
});

function setup(ticker: string) {
  const base = {
    ticker,
    timeframe: '5min' as const,
    showEth: false,
    chartData: [],
    chartContainerRef: { current: document.createElement('div') } as any,
    chartRef: { current: null } as any,
    priceSeriesRef: { current: null } as any,
    tradePluginRef: { current: { setItems: vi.fn(), setHoveredExecutions: vi.fn(), registerBadgeRef: vi.fn() } } as any,
    pluginVersion: 1,
  };
  return { base, ...renderHook((p: typeof base) => useTradeManager(p), { initialProps: base }) };
}

const positionIds = (markers: any[]) => markers.filter(m => m.type === 'POSITION').map(m => m.id);

beforeEach(() => {
  vi.useFakeTimers();
  useTradeStore.setState({ executions: [], positions: [], pendingOrders: {} } as any);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useTradeManager badge exit delay (issue 7)', () => {
  it('drops the previous ticker position markers immediately on ticker switch', () => {
    useTradeStore.setState({ positions: [pos('A1', 'AAPL')] } as any);
    const { base, result, rerender } = setup('AAPL');
    expect(positionIds(result.current.markers)).toEqual(['A1']);

    rerender({ ...base, ticker: 'MSFT' });

    expect(positionIds(result.current.markers)).toEqual([]);
  });

  it('keeps the anti-flicker hold for a position that just disappeared', () => {
    useTradeStore.setState({ positions: [pos('A1', 'AAPL')] } as any);
    const { result } = setup('AAPL');

    act(() => { useTradeStore.setState({ positions: [] } as any); });
    expect(positionIds(result.current.markers)).toEqual(['A1']);

    act(() => { vi.advanceTimersByTime(499); });
    expect(positionIds(result.current.markers)).toEqual(['A1']);

    act(() => { vi.advanceTimersByTime(2); });
    expect(positionIds(result.current.markers)).toEqual([]);
  });

  it('clears a closed position 500ms after it disappeared even while positions keep updating', () => {
    useTradeStore.setState({ positions: [pos('A1', 'AAPL'), pos('M1', 'MSFT')] } as any);
    const { result } = setup('AAPL');

    // AAPL position closes; MSFT position keeps receiving updates every 200ms
    act(() => { useTradeStore.setState({ positions: [pos('M1', 'MSFT')] } as any); });
    for (let i = 0; i < 3; i++) {
      act(() => { vi.advanceTimersByTime(200); });
      act(() => { useTradeStore.setState({ positions: [{ ...pos('M1', 'MSFT'), currentPrice: 100 + i }] } as any); });
    }

    // 600ms after the AAPL position disappeared
    expect(positionIds(result.current.markers)).toEqual([]);
  });

  it('shows a replacement leg immediately and does not resurrect the old one', () => {
    useTradeStore.setState({ positions: [pos('A1', 'AAPL')] } as any);
    const { result } = setup('AAPL');

    act(() => { useTradeStore.setState({ positions: [] } as any); });
    act(() => { vi.advanceTimersByTime(100); });
    act(() => { useTradeStore.setState({ positions: [pos('A2', 'AAPL')] } as any); });
    expect(positionIds(result.current.markers)).toEqual(['A2']);

    act(() => { useTradeStore.setState({ positions: [] } as any); });
    expect(positionIds(result.current.markers)).toEqual(['A2']);
    act(() => { vi.advanceTimersByTime(500); });
    expect(positionIds(result.current.markers)).toEqual([]);
  });
});
