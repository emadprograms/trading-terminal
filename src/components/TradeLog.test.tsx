import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TradeLog } from './TradeLog';
import { useTradeStore } from '../store/useTradeStore';

// Mock store
vi.mock('../store/useTradeStore', () => ({
  useTradeStore: vi.fn(),
}));

describe('TradeLog', () => {
  const mockFlatten = vi.fn();
  const mockFlattenAll = vi.fn();
  const mockCancel = vi.fn();
  const mockCancelAll = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders active positions and working orders', () => {
    (useTradeStore as any).mockImplementation((selector: any) => selector({
      positions: [{ dealId: 'd1', epic: 'AAPL', size: 1, direction: 'BUY', entryPrice: 150, timestamp: Date.now() }],
      pendingOrders: {
        'ref1': { dealReference: 'ref1', epic: 'EURUSD', size: 1000, direction: 'SELL', type: 'LIMIT', level: 1.12, status: 'PENDING', timestamp: Date.now() }
      },
      executingOperations: new Set(),
      closingDealIds: new Set(),
      flattenPosition: mockFlatten,
      flattenAll: mockFlattenAll,
      cancelWorkingOrder: mockCancel,
      cancelAllWorkingOrders: mockCancelAll,
    }));

    render(<TradeLog />);
    expect(screen.getByText('Active Positions (1)')).toBeDefined();
    expect(screen.getByText('Working Orders (1)')).toBeDefined();
    expect(screen.getByText('AAPL')).toBeDefined();
    expect(screen.getByText('EURUSD')).toBeDefined();
    expect(screen.getByText('FLATTEN')).toBeDefined();
  });

  it('lists a WORKING (accepted, resting) order under Working Orders, not under history', () => {
    (useTradeStore as any).mockImplementation((selector: any) => selector({
      positions: [],
      pendingOrders: {
        'o_ref': { dealReference: 'o_ref', dealId: 'wo-1', workingOrderId: 'wo-1', epic: 'EURUSD', size: 1000, direction: 'BUY', type: 'STOP', level: 1.15, status: 'WORKING', timestamp: Date.now() }
      },
      executingOperations: new Set(),
      closingDealIds: new Set(),
      flattenPosition: mockFlatten,
      flattenAll: mockFlattenAll,
      cancelWorkingOrder: mockCancel,
      cancelAllWorkingOrders: mockCancelAll,
    }));

    render(<TradeLog />);
    expect(screen.getByText('Working Orders (1)')).toBeDefined();
    expect(screen.getAllByText('WORKING')).toHaveLength(1); // status label in the working-order row only
    expect(screen.getByText('No history')).toBeDefined();
    fireEvent.click(screen.getByTitle('Cancel Order'));
    expect(mockCancel).toHaveBeenCalledWith('wo-1', { notify: false });
  });

  it('calls flattenPosition when FLATTEN is clicked', () => {
    (useTradeStore as any).mockImplementation((selector: any) => selector({
      positions: [{ dealId: 'd1', epic: 'AAPL', size: 1, direction: 'BUY', entryPrice: 150, timestamp: Date.now() }],
      pendingOrders: {},
      executingOperations: new Set(),
      closingDealIds: new Set(),
      flattenPosition: mockFlatten,
      flattenAll: mockFlattenAll,
      cancelWorkingOrder: mockCancel,
      cancelAllWorkingOrders: mockCancelAll,
    }));

    render(<TradeLog />);
    fireEvent.click(screen.getByText('FLATTEN'));
    expect(mockFlatten).toHaveBeenCalledWith('d1', { notify: false });
  });

  it('disables buttons when isExecuting is true', () => {
    (useTradeStore as any).mockImplementation((selector: any) => selector({
      positions: [{ dealId: 'd1', epic: 'AAPL', size: 1, direction: 'BUY', entryPrice: 150, timestamp: Date.now() }],
      pendingOrders: {},
      executingOperations: new Set(['d1']),
      closingDealIds: new Set(),
      flattenPosition: mockFlatten,
      flattenAll: mockFlattenAll,
      cancelWorkingOrder: mockCancel,
      cancelAllWorkingOrders: mockCancelAll,
    }));

    render(<TradeLog />);
    const flattenButton = screen.getByText('FLATTEN');
    expect(flattenButton).toBeDisabled();
  });

  it('shows row-level loading when dealId is in closingDealIds', () => {
    (useTradeStore as any).mockImplementation((selector: any) => selector({
      positions: [{ dealId: 'd1', epic: 'AAPL', size: 1, direction: 'BUY', entryPrice: 150, timestamp: Date.now() }],
      pendingOrders: {},
      executingOperations: new Set(['d1']),
      closingDealIds: new Set(['d1']),
      flattenPosition: mockFlatten,
      flattenAll: mockFlattenAll,
      cancelWorkingOrder: mockCancel,
      cancelAllWorkingOrders: mockCancelAll,
    }));

    render(<TradeLog />);
    expect(screen.getByText('...')).toBeDefined();
  });
});
