import { describe, it, expect, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useSelectedChartEpic } from './useSelectedChartEpic';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { useAlertStore } from '../store/useAlertStore';

describe('useSelectedChartEpic', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ selectedId: null, tickers: {}, groups: {}, groupTickers: {} } as any);
    useAlertStore.setState({ chartEpics: {} } as any);
  });

  it('is empty when no chart has a symbol', () => {
    const { result } = renderHook(() => useSelectedChartEpic());
    expect(result.current).toBe('');
  });

  it('uses chart 0 when no chart is selected', () => {
    useWorkspaceStore.setState({ tickers: { '0': 'US500', '1': 'GOLD' } } as any);
    const { result } = renderHook(() => useSelectedChartEpic());
    expect(result.current).toBe('US500');
  });

  it('follows the selected chart', () => {
    useWorkspaceStore.setState({ tickers: { '0': 'US500', '1': 'GOLD' } } as any);
    const { result } = renderHook(() => useSelectedChartEpic());
    act(() => { useWorkspaceStore.setState({ selectedId: '1' } as any); });
    expect(result.current).toBe('GOLD');
  });

  it('uses the group symbol when the chart is in a linked group', () => {
    useWorkspaceStore.setState({ selectedId: '1', tickers: { '1': 'GOLD' }, groups: { '1': 'red' }, groupTickers: { red: 'EURUSD' } } as any);
    const { result } = renderHook(() => useSelectedChartEpic());
    expect(result.current).toBe('EURUSD');
  });

  it('prefers the symbol the chart itself reported', () => {
    useWorkspaceStore.setState({ selectedId: '1', tickers: { '1': 'GOLD' } } as any);
    useAlertStore.setState({ chartEpics: { '1': 'SILVER' } } as any);
    const { result } = renderHook(() => useSelectedChartEpic());
    expect(result.current).toBe('SILVER');
  });
});
