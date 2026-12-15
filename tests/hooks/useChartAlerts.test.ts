import { renderHook } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../src/lib/ws-manager', () => ({
  wsManager: { subscribe: vi.fn(), unsubscribe: vi.fn() },
}));

import { useChartAlerts } from '../../src/hooks/chart/useChartAlerts';
import { useAlertStore, type Alert } from '../../src/store/useAlertStore';

const alert = (over: Partial<Alert>): Alert => ({
  id: '1',
  epic: 'AAPL',
  targetPrice: 150,
  createdAt: 1,
  lastPrice: 140,
  triggered: false,
  ...over,
});

describe('useChartAlerts', () => {
  let mockSeries: any;
  let mockLine: any;
  let priceSeriesRef: any;

  beforeEach(() => {
    vi.clearAllMocks();
    useAlertStore.setState({ alerts: [] });

    mockLine = { applyOptions: vi.fn() };
    mockSeries = {
      createPriceLine: vi.fn().mockReturnValue(mockLine),
      removePriceLine: vi.fn(),
    };
    priceSeriesRef = { current: mockSeries };
  });

  it('creates lines for active alerts', () => {
    useAlertStore.setState({ alerts: [alert({})] });
    renderHook(() => useChartAlerts({ ticker: 'AAPL', priceSeriesRef }));

    // Dull orange at half opacity, 2px with long dashes (LargeDashed); solid axis label.
    expect(mockSeries.createPriceLine).toHaveBeenCalledWith(expect.objectContaining({
      price: 150,
      color: 'rgba(176, 109, 42, 0.5)',
      axisLabelColor: '#b06d2a',
      lineWidth: 2,
      lineStyle: 3,
    }));
  });

  it('does not create lines for triggered alerts or other tickers', () => {
    useAlertStore.setState({
      alerts: [
        alert({ id: '1', triggered: true }),
        alert({ id: '2', epic: 'MSFT', targetPrice: 250 }),
      ]
    });
    renderHook(() => useChartAlerts({ ticker: 'AAPL', priceSeriesRef }));
    expect(mockSeries.createPriceLine).not.toHaveBeenCalled();
  });

  it('updates existing lines when alert price changes (store subscribe)', () => {
    renderHook(() => useChartAlerts({ ticker: 'AAPL', priceSeriesRef }));

    useAlertStore.setState({ alerts: [alert({})] });
    expect(mockSeries.createPriceLine).toHaveBeenCalledTimes(1);

    useAlertStore.setState({ alerts: [alert({ targetPrice: 160 })] });
    expect(mockLine.applyOptions).toHaveBeenCalledWith({ price: 160 });
    expect(mockSeries.createPriceLine).toHaveBeenCalledTimes(1); // Not created again
  });

  it('does not touch lines on store updates that leave the level unchanged (per-tick lastPrice updates)', () => {
    useAlertStore.setState({ alerts: [alert({})] });
    renderHook(() => useChartAlerts({ ticker: 'AAPL', priceSeriesRef }));

    for (let p = 141; p < 145; p++) {
      useAlertStore.setState({ alerts: [alert({ lastPrice: p })] });
    }
    expect(mockSeries.createPriceLine).toHaveBeenCalledTimes(1);
    expect(mockLine.applyOptions).not.toHaveBeenCalled();
    expect(mockSeries.removePriceLine).not.toHaveBeenCalled();
  });

  it('removes lines when alerts are triggered', () => {
    useAlertStore.setState({ alerts: [alert({})] });
    renderHook(() => useChartAlerts({ ticker: 'AAPL', priceSeriesRef }));

    useAlertStore.setState({ alerts: [alert({ triggered: true })] });
    expect(mockSeries.removePriceLine).toHaveBeenCalledWith(mockLine);
  });

  it('removes the line when the alert is deleted', () => {
    useAlertStore.setState({ alerts: [alert({})] });
    renderHook(() => useChartAlerts({ ticker: 'AAPL', priceSeriesRef }));

    useAlertStore.getState().removeAlert('1');
    expect(mockSeries.removePriceLine).toHaveBeenCalledWith(mockLine);
  });

  it('clears all lines on unmount', () => {
    useAlertStore.setState({ alerts: [alert({})] });
    const { unmount } = renderHook(() => useChartAlerts({ ticker: 'AAPL', priceSeriesRef }));
    unmount();
    expect(mockSeries.removePriceLine).toHaveBeenCalledWith(mockLine);
  });

  it('clears all lines on ticker change', () => {
    useAlertStore.setState({ alerts: [alert({})] });
    const { rerender } = renderHook(
      (props) => useChartAlerts(props),
      { initialProps: { ticker: 'AAPL', priceSeriesRef } }
    );
    rerender({ ticker: 'MSFT', priceSeriesRef });
    expect(mockSeries.removePriceLine).toHaveBeenCalledWith(mockLine);
  });

  it('does not rebuild lines when an unrelated prop such as the theme changes', () => {
    useAlertStore.setState({ alerts: [alert({})] });
    const { rerender } = renderHook(
      (props: any) => useChartAlerts(props),
      { initialProps: { ticker: 'AAPL', priceSeriesRef, theme: 'dark' } as any }
    );
    rerender({ ticker: 'AAPL', priceSeriesRef, theme: 'light' } as any);
    expect(mockSeries.removePriceLine).not.toHaveBeenCalled();
    expect(mockSeries.createPriceLine).toHaveBeenCalledTimes(1);
  });

  it('draws existing alerts once the series becomes ready, without waiting for a store change', () => {
    useAlertStore.setState({ alerts: [alert({})] });
    const lateRef: any = { current: null };
    const { rerender } = renderHook(
      (props: any) => useChartAlerts(props),
      { initialProps: { ticker: 'AAPL', priceSeriesRef: lateRef, isReady: false } as any }
    );
    expect(mockSeries.createPriceLine).not.toHaveBeenCalled();

    lateRef.current = mockSeries;
    rerender({ ticker: 'AAPL', priceSeriesRef: lateRef, isReady: true } as any);
    expect(mockSeries.createPriceLine).toHaveBeenCalledTimes(1);
  });
});
