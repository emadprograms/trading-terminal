import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { OrderPanel } from './OrderPanel';
import { useTradeStore } from '../store/useTradeStore';
import { usePriceStore } from '../store/usePriceStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { useSelectedChartEpic } from '../hooks/useSelectedChartEpic';

vi.mock('../store/useTradeStore', () => ({ useTradeStore: vi.fn() }));
vi.mock('../store/usePriceStore', () => ({ usePriceStore: vi.fn() }));
vi.mock('../hooks/useSelectedChartEpic', () => ({ useSelectedChartEpic: vi.fn() }));

const mockPlaceOrder = vi.fn();

function setTrade(state: { positions?: any[]; executingOperations?: Set<string> } = {}) {
  (useTradeStore as any).mockImplementation((selector: any) => selector({
    executingOperations: state.executingOperations ?? new Set(),
    positions: state.positions ?? [],
    placeOrder: mockPlaceOrder,
  }));
}

function setPrices(prices: Record<string, { bid: number; ask: number }>) {
  (usePriceStore as any).mockImplementation((selector: any) => selector({ prices }));
}

const submit = () => screen.getByRole('button', { name: /^(Buy|Sell) .* (MKT|LMT|STP)$|^Placing/ });
const field = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

describe('OrderPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPlaceOrder.mockResolvedValue(undefined);
    useSettingsStore.setState({ orderSettings: {}, orderPanelOpen: true, bracketDefaults: { startWith: 'none', stopPercent: 0.5, rewardRisk: 2 } } as any);
    (useSelectedChartEpic as any).mockReturnValue('US500');
    setPrices({ US500: { bid: 100, ask: 101 } });
    setTrade();
  });

  describe('collapsing', () => {
    it('is open by default and names the selected chart\'s symbol', () => {
      render(<OrderPanel />);
      expect(screen.getByRole('complementary', { name: 'Order panel' })).toBeInTheDocument();
      expect(screen.getByText('US500')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Collapse order panel' })).toHaveAttribute('aria-expanded', 'true');
    });

    it('collapses to a thin strip and opens again', () => {
      const { container } = render(<OrderPanel />);
      fireEvent.click(screen.getByRole('button', { name: 'Collapse order panel' }));
      expect(container.querySelector('.order-panel.is-collapsed')).not.toBeNull();
      expect(screen.queryByRole('group', { name: 'Order type' })).toBeNull();
      const open = screen.getByRole('button', { name: 'Open order panel' });
      expect(open).toHaveAttribute('aria-expanded', 'false');
      fireEvent.click(open);
      expect(screen.getByRole('group', { name: 'Order type' })).toBeInTheDocument();
    });

    it('remembers being collapsed in settings', () => {
      render(<OrderPanel />);
      fireEvent.click(screen.getByRole('button', { name: 'Collapse order panel' }));
      expect(useSettingsStore.getState().orderPanelOpen).toBe(false);
    });

    it('starts collapsed when it was left collapsed', () => {
      useSettingsStore.setState({ orderPanelOpen: false });
      render(<OrderPanel />);
      expect(screen.getByRole('button', { name: 'Open order panel' })).toBeInTheDocument();
    });
  });

  describe('side and prices', () => {
    it('shows bid on Sell, ask on Buy and the spread', () => {
      render(<OrderPanel />);
      const sides = screen.getByRole('group', { name: 'Side' });
      expect(within(sides).getByRole('button', { name: /Sell/ })).toHaveTextContent('100.00');
      expect(within(sides).getByRole('button', { name: /Buy/ })).toHaveTextContent('101.00');
      expect(screen.getByText('Spread 1.00')).toBeInTheDocument();
    });

    it('starts on Buy and switches to Sell', () => {
      render(<OrderPanel />);
      const sides = screen.getByRole('group', { name: 'Side' });
      expect(within(sides).getByRole('button', { name: /Buy/ })).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(within(sides).getByRole('button', { name: /Sell/ }));
      expect(within(sides).getByRole('button', { name: /Sell/ })).toHaveAttribute('aria-pressed', 'true');
      expect(submit()).toHaveTextContent('Sell 1 US500 MKT');
    });
  });

  describe('order type', () => {
    it('has no price field for a market order', () => {
      render(<OrderPanel />);
      expect(screen.queryByLabelText(/Limit price|Stop price/)).toBeNull();
    });

    it('starts a buy limit at the ask', () => {
      render(<OrderPanel />);
      fireEvent.click(screen.getByRole('button', { name: 'Limit' }));
      expect(field(/Limit price/).value).toBe('101.00');
      expect(submit()).toHaveTextContent('Buy 1 US500 LMT');
    });

    it('starts a sell stop at the bid', () => {
      render(<OrderPanel />);
      fireEvent.click(screen.getByRole('button', { name: /Sell/ }));
      fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
      expect(field(/Stop price/).value).toBe('100.00');
    });

    it('places a limit order at the price typed in', () => {
      render(<OrderPanel />);
      fireEvent.click(screen.getByRole('button', { name: 'Limit' }));
      fireEvent.change(field(/Limit price/), { target: { value: '99.5' } });
      fireEvent.click(submit());
      expect(mockPlaceOrder).toHaveBeenCalledWith(expect.objectContaining({
        epic: 'US500', direction: 'BUY', type: 'LIMIT', level: 99.5, size: 1,
      }));
    });

    it('will not send a limit order with no price', () => {
      render(<OrderPanel />);
      fireEvent.click(screen.getByRole('button', { name: 'Limit' }));
      fireEvent.change(field(/Limit price/), { target: { value: '' } });
      expect(screen.getByText('Set a price for the order.')).toBeInTheDocument();
      expect(submit()).toBeDisabled();
    });
  });

  describe('size', () => {
    it('steps the size up and down and saves it for the symbol', () => {
      render(<OrderPanel />);
      fireEvent.click(screen.getByRole('button', { name: 'Increase size' }));
      fireEvent.click(screen.getByRole('button', { name: 'Increase size' }));
      expect(field(/^Size$/).value).toBe('3');
      fireEvent.click(screen.getByRole('button', { name: 'Decrease size' }));
      expect(useSettingsStore.getState().orderSettings.US500.tradeSize).toBe(2);
    });

    it('does not step below 0', () => {
      render(<OrderPanel />);
      fireEvent.click(screen.getByRole('button', { name: 'Decrease size' }));
      fireEvent.click(screen.getByRole('button', { name: 'Decrease size' }));
      expect(field(/^Size$/).value).toBe('0');
      expect(screen.getByText('Set a size above 0.')).toBeInTheDocument();
      expect(submit()).toBeDisabled();
    });

    it('sets the size from a preset', () => {
      render(<OrderPanel />);
      fireEvent.click(within(screen.getByRole('group', { name: 'Size presets' })).getByRole('button', { name: '5' }));
      expect(field(/^Size$/).value).toBe('5');
      expect(submit()).toHaveTextContent('Buy 5 US500 MKT');
    });

    const preset = (name: string) => fireEvent.click(within(screen.getByRole('group', { name: 'Size presets' })).getByRole('button', { name }));

    it('adds up presets clicked in a row', () => {
      render(<OrderPanel />);
      preset('10');
      expect(field(/^Size$/).value).toBe('10');
      preset('10');
      expect(field(/^Size$/).value).toBe('20');
      preset('10');
      expect(field(/^Size$/).value).toBe('30');
    });

    it('adds a different preset to the run', () => {
      render(<OrderPanel />);
      preset('10');
      preset('5');
      expect(field(/^Size$/).value).toBe('15');
      expect(submit()).toHaveTextContent('Buy 15 US500 MKT');
    });

    it('starts a fresh run after the size is typed or stepped', () => {
      render(<OrderPanel />);
      preset('10');
      fireEvent.change(field(/^Size$/), { target: { value: '3' } });
      preset('5');
      expect(field(/^Size$/).value).toBe('5');
      preset('2');
      fireEvent.click(screen.getByRole('button', { name: 'Increase size' }));
      preset('1');
      expect(field(/^Size$/).value).toBe('1');
    });

    it('clears the size back to 1 so the next preset starts fresh', () => {
      render(<OrderPanel />);
      preset('10');
      preset('10');
      fireEvent.click(screen.getByRole('button', { name: 'Clear size' }));
      expect(field(/^Size$/).value).toBe('1');
      preset('5');
      expect(field(/^Size$/).value).toBe('5');
    });

    it('starts a fresh run after an order is sent', () => {
      const { rerender } = render(<OrderPanel />);
      preset('10');
      setTrade({ executingOperations: new Set(['placeOrder_US500']) });
      rerender(<OrderPanel />);
      setTrade();
      rerender(<OrderPanel />);
      preset('5');
      expect(field(/^Size$/).value).toBe('5');
    });

    it('takes a typed size', () => {
      render(<OrderPanel />);
      fireEvent.change(field(/^Size$/), { target: { value: '0.5' } });
      expect(useSettingsStore.getState().orderSettings.US500.tradeSize).toBe(0.5);
    });
  });

  describe('stop loss, take profit and guaranteed stop', () => {
    it('shows where the stop and target would sit for a buy', () => {
      render(<OrderPanel />);
      fireEvent.change(field(/Stop loss/), { target: { value: '2' } });
      fireEvent.change(field(/Take profit/), { target: { value: '5' } });
      expect(screen.getByText('Stop at 99.00')).toBeInTheDocument();
      expect(screen.getByText('Target at 106.00')).toBeInTheDocument();
    });

    it('flips them for a sell', () => {
      render(<OrderPanel />);
      fireEvent.click(screen.getByRole('button', { name: /Sell/ }));
      fireEvent.change(field(/Stop loss/), { target: { value: '2' } });
      fireEvent.change(field(/Take profit/), { target: { value: '5' } });
      expect(screen.getByText('Stop at 102.00')).toBeInTheDocument();
      expect(screen.getByText('Target at 95.00')).toBeInTheDocument();
    });

    it('saves stop and target per symbol', () => {
      render(<OrderPanel />);
      fireEvent.change(field(/Stop loss/), { target: { value: '3' } });
      fireEvent.change(field(/Take profit/), { target: { value: '7' } });
      expect(useSettingsStore.getState().orderSettings.US500).toMatchObject({ stopDistance: 3, takeProfitDistance: 7 });
    });

    it('an emptied stop field falls back to the automatic stop; the toggle turns it off', () => {
      render(<OrderPanel />);
      fireEvent.change(field(/Stop loss/), { target: { value: '3' } });
      fireEvent.change(field(/Stop loss/), { target: { value: '' } });
      expect(useSettingsStore.getState().orderSettings.US500.stopDistance).toBe(0);
      expect(screen.getByText(/^Stop at .*\(auto 0.5% \+ spread [0-9.]+\)/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('checkbox', { name: 'Use a stop' }));
      expect(screen.queryByText(/^Stop at/)).toBeNull();
    });

    it('only allows a guaranteed stop once there is a stop loss', () => {
      render(<OrderPanel />);
      const gsl = screen.getByRole('checkbox', { name: /Guaranteed stop/ });
      expect(gsl).toBeDisabled();
      fireEvent.change(field(/Stop loss/), { target: { value: '4' } });
      expect(gsl).toBeEnabled();
      fireEvent.click(gsl);
      expect(useSettingsStore.getState().orderSettings.US500.guaranteedStop).toBe(true);
    });

    it('sends a market order\'s stop and target as distances from the fill', () => {
      render(<OrderPanel />);
      fireEvent.change(field(/Stop loss/), { target: { value: '4' } });
      fireEvent.change(field(/Take profit/), { target: { value: '8' } });
      fireEvent.click(screen.getByRole('checkbox', { name: /Guaranteed stop/ }));
      fireEvent.click(submit());
      expect(mockPlaceOrder).toHaveBeenCalledWith({
        epic: 'US500', size: 1, direction: 'BUY', type: 'MARKET', level: undefined,
        stopDistance: 4, profitLevel: undefined, profitDistance: 8, guaranteedStop: true, bid: 100, ofr: 101,
      });
    });
  });

  describe('sending', () => {
    it('sends a market buy once', () => {
      render(<OrderPanel />);
      fireEvent.click(submit());
      expect(mockPlaceOrder).toHaveBeenCalledTimes(1);
      expect(mockPlaceOrder).toHaveBeenCalledWith(expect.objectContaining({ type: 'MARKET', direction: 'BUY', stopDistance: undefined, profitLevel: undefined }));
    });

    it('waits for a live price before a market order', () => {
      setPrices({});
      render(<OrderPanel />);
      expect(screen.getByText('Waiting for a live price.')).toBeInTheDocument();
      expect(submit()).toBeDisabled();
    });

    it('asks for a chart when none has a symbol', () => {
      (useSelectedChartEpic as any).mockReturnValue('');
      render(<OrderPanel />);
      expect(screen.getByText('No chart selected')).toBeInTheDocument();
      expect(screen.getByText('Select a chart to trade its symbol.')).toBeInTheDocument();
    });

    it.each(['placeOrder_US500', 'flattenSymbol_US500', 'flattenHalf_US500'])('is disabled while %s runs', (op) => {
      setTrade({ executingOperations: new Set([op]) });
      render(<OrderPanel />);
      expect(screen.getByRole('button', { name: 'Placing...' })).toBeDisabled();
    });

    it('stays usable while another symbol is busy', () => {
      setTrade({ executingOperations: new Set(['placeOrder_US5000']) });
      render(<OrderPanel />);
      expect(submit()).toBeEnabled();
    });

    it('uses the settings of the newly selected chart', () => {
      useSettingsStore.getState().updateOrderSettings('GOLD', { tradeSize: 4 });
      const { rerender } = render(<OrderPanel />);
      (useSelectedChartEpic as any).mockReturnValue('GOLD');
      setPrices({ GOLD: { bid: 2000, ask: 2001 } });
      rerender(<OrderPanel />);
      expect(submit()).toHaveTextContent('Buy 4 GOLD MKT');
    });
  });

  describe('open positions', () => {
    it('says when there are none', () => {
      render(<OrderPanel />);
      expect(screen.getByText('No open positions in US500.')).toBeInTheDocument();
    });

    it('lists this symbol\'s positions with profit and loss, and leaves others out', () => {
      setTrade({ positions: [
        { dealId: 'a', epic: 'US500', direction: 'BUY', size: 2, entryPrice: 98, timestamp: 0 },
        { dealId: 'b', epic: 'US500', direction: 'SELL', size: 1, entryPrice: 100.5, timestamp: 0 },
        { dealId: 'c', epic: 'GOLD', direction: 'BUY', size: 1, entryPrice: 1, timestamp: 0 },
      ] });
      const { container } = render(<OrderPanel />);
      const rows = container.querySelectorAll('.order-positions li');
      expect(rows).toHaveLength(2);
      // Buy 2 from 98, closes at the bid 100: +4. Sell 1 from 100.5, closes at the ask 101: -0.5.
      expect(rows[0]).toHaveTextContent('Buy 2 @ 98.00+4.00');
      expect(rows[1]).toHaveTextContent('Sell 1 @ 100.50-0.50');
      expect(container.querySelector('.order-positions-head')).toHaveTextContent('+3.50');
    });
  });
});
