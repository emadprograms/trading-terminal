import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TradeControls } from './TradeControls';
import { useTradeStore } from '../store/useTradeStore';
import { usePriceStore } from '../store/usePriceStore';
import { useSettingsStore } from '../store/useSettingsStore';

vi.mock('../store/useTradeStore', () => ({
  useTradeStore: vi.fn(),
}));

vi.mock('../store/usePriceStore', () => ({
  usePriceStore: vi.fn(),
}));

describe('TradeControls (chart price buttons)', () => {
  const mockPlaceOrder = vi.fn();

  const usePrices = (prices: Record<string, { bid: number; ask: number }>) => {
    (usePriceStore as any).mockImplementation((selector: any) => selector({ prices }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockPlaceOrder.mockResolvedValue(undefined);
    useSettingsStore.setState({ orderSettings: {}, bracketDefaults: { startWith: 'none', stopPercent: 0.5, rewardRisk: 2 } } as any);
    (useTradeStore as any).mockImplementation((selector: any) => selector({
      executingOperations: new Set(),
      placeOrder: mockPlaceOrder,
    }));
    usePrices({ AAPL: { bid: 150, ask: 151 } });
  });

  const sellButton = () => screen.getByRole('button', { name: /^Sell/ });
  const buyButton = () => screen.getByRole('button', { name: /^Buy/ });

  it('shows only the bid and ask on the buttons, with no BUY or SELL words', () => {
    render(<TradeControls ticker="AAPL" />);
    expect(sellButton()).toHaveTextContent(/^150\.00$/);
    expect(buyButton()).toHaveTextContent(/^151\.00$/);
    expect(screen.queryByText('BUY')).toBeNull();
    expect(screen.queryByText('SELL')).toBeNull();
  });

  it('names each button for screen readers and hover', () => {
    render(<TradeControls ticker="AAPL" />);
    expect(sellButton()).toHaveAccessibleName('Sell 1 at 150.00');
    expect(buyButton()).toHaveAccessibleName('Buy 1 at 151.00');
  });

  it('shows the spread between the buttons', () => {
    render(<TradeControls ticker="AAPL" />);
    expect(screen.getByTitle('Spread')).toHaveTextContent('1.00');
  });

  it('keeps the bid and ask price classes the live tests and tick flash rely on', () => {
    const { container } = render(<TradeControls ticker="AAPL" />);
    expect(container.querySelector('.price-value.bid')).toHaveTextContent('150.00');
    expect(container.querySelector('.price-value.ask')).toHaveTextContent('151.00');
  });

  it('no longer has size, order menu or PnL in the chart header', () => {
    const { container } = render(<TradeControls ticker="AAPL" />);
    expect(container.querySelector('input')).toBeNull();
    expect(container.querySelector('.order-chip')).toBeNull();
    expect(container.querySelector('.pnl-chip')).toBeNull();
  });

  it('buys at market with the default size when the symbol has no saved settings', () => {
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(buyButton());
    expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
    expect(mockPlaceOrder).toHaveBeenCalledWith(expect.objectContaining({
      epic: 'AAPL',
      direction: 'BUY',
      type: 'MARKET',
      size: 1,
      level: undefined,
      stopDistance: undefined,
      profitLevel: undefined,
      guaranteedStop: false,
      bid: 150,
      ofr: 151,
    }));
  });

  it('sells at market with the size, stop, target and guaranteed stop saved in the order panel', () => {
    useSettingsStore.getState().updateOrderSettings('AAPL', {
      tradeSize: 3, stopDistance: 2, takeProfitDistance: 4, guaranteedStop: true, stopOn: true, targetOn: true,
    });
    render(<TradeControls ticker="AAPL" />);
    expect(sellButton()).toHaveAccessibleName('Sell 3 at 150.00');
    fireEvent.click(sellButton());
    expect(mockPlaceOrder).toHaveBeenCalledWith(expect.objectContaining({
      direction: 'SELL',
      type: 'MARKET',
      size: 3,
      stopDistance: 2,
      profitDistance: 4,
      guaranteedStop: true,
    }));
  });

  it('uses the settings of its own symbol, not another chart\'s', () => {
    useSettingsStore.getState().updateOrderSettings('MSFT', { tradeSize: 9 });
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(buyButton());
    expect(mockPlaceOrder).toHaveBeenCalledWith(expect.objectContaining({ epic: 'AAPL', size: 1 }));
  });

  it('sends nothing while there is no live price', () => {
    usePrices({});
    render(<TradeControls ticker="AAPL" />);
    expect(buyButton()).toHaveTextContent('---');
    fireEvent.click(buyButton());
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  it('sends nothing when the saved size is 0', () => {
    useSettingsStore.getState().updateOrderSettings('AAPL', { tradeSize: 0 });
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(sellButton());
    expect(mockPlaceOrder).not.toHaveBeenCalled();
  });

  const renderWithOperations = (ticker: string, ...operations: string[]) => {
    (useTradeStore as any).mockImplementation((selector: any) => selector({
      executingOperations: new Set(operations),
      placeOrder: mockPlaceOrder,
    }));
    render(<TradeControls ticker={ticker} />);
    return [buyButton(), sellButton()];
  };

  it.each(['placeOrder_AAPL', 'flattenSymbol_AAPL', 'flattenHalf_AAPL'])('disables buttons while %s runs', (operation) => {
    renderWithOperations('AAPL', operation).forEach(button => expect(button).toBeDisabled());
  });

  it.each([
    ['US500', 'placeOrder_US5000'],
    ['US500', 'flattenSymbol_US5000'],
    ['US500', 'flattenHalf_US5000'],
    ['US500', 'placeOrder_XUS500'],
    ['US500', 'flattenPos_US500-deal'],
    ['ALL', 'flattenALL'],
  ])('keeps %s tradable while the unrelated %s runs', (ticker, operation) => {
    renderWithOperations(ticker, operation).forEach(button => expect(button).toBeEnabled());
  });
});
