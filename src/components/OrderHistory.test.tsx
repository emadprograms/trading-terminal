import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { describe, it, expect, beforeEach } from 'vitest';
import { OrderHistory } from './OrderHistory';
import { useTradeStore } from '../store/useTradeStore';
import { useNettingStore } from '../store/useNettingStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

describe('OrderHistory', () => {
  beforeEach(() => {
    useTradeStore.setState({ executions: [], pendingNavigation: null });
    useWorkspaceStore.setState({ selectedId: '1', tickers: { '1': 'TSLA' }, groups: {} });
  });

  it('clicking a trade loads its symbol into the selected chart and requests navigation to it', () => {
    const trade = {
      id: 't1',
      epic: 'AAPL',
      direction: 'BUY',
      status: 'CLOSED',
      openTime: '2026-03-02T15:00:00.000Z',
      closeTime: '2026-03-02T16:00:00.000Z',
      totalSize: 0,
      maxSize: 10,
      realizedPnL: 1,
    };
    render(<OrderHistory />);
    act(() => {
      useNettingStore.setState({ trades: [trade] as any });
    });

    fireEvent.click(screen.getByText('AAPL'));

    expect(useWorkspaceStore.getState().tickers['1']).toBe('AAPL');
    expect(useTradeStore.getState().pendingNavigation).toEqual({
      epic: 'AAPL',
      openTime: trade.openTime,
      closeTime: trade.closeTime,
    });
  });
});
