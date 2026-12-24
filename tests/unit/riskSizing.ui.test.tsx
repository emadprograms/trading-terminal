import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { TradeControls } from '../../src/components/TradeControls';
import { useTradeStore } from '../../src/store/useTradeStore';
import { usePriceStore } from '../../src/store/usePriceStore';
import { useSettingsStore, DEFAULT_SIZING_RULES } from '../../src/store/useSettingsStore';
import { useSessionStore } from '../../src/store/useSessionStore';

vi.mock('../../src/store/useTradeStore', () => ({ useTradeStore: vi.fn() }));
vi.mock('../../src/store/usePriceStore', () => ({ usePriceStore: vi.fn() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), promise: vi.fn(), success: vi.fn() } }));
import { toast } from 'sonner';

describe('chart buttons: dollar-risk sizing and LIVE limits', () => {
  const placeOrder = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    placeOrder.mockResolvedValue(undefined);
    (useTradeStore as any).mockImplementation((sel: any) => sel({ executingOperations: new Set(), placeOrder }));
    (usePriceStore as any).mockImplementation((sel: any) => sel({ prices: { AAPL: { bid: 199, ask: 200, receivedAt: Date.now() } } }));
    // Stop of 2 points typed for AAPL, take profit 4.
    useSettingsStore.setState({
      orderSettings: { AAPL: { tradeSize: 3, stopDistance: 2, takeProfitDistance: 4, guaranteedStop: false, stopOn: true, targetOn: true } },
      bracketDefaults: { startWith: 'none', stopPercent: 0.5, rewardRisk: 2 },
      sizingRules: { ...DEFAULT_SIZING_RULES, byRisk: true, riskDollars: 50 },
    } as any);
    useSessionStore.setState({ environment: 'DEMO' } as any);
  });

  it('sends the shares for the dollar risk and shows risk and RR in the size menu', () => {
    render(<TradeControls ticker="AAPL" />);
    expect(screen.getByRole('button', { name: 'Order size 25' })).toHaveTextContent('25');
    fireEvent.click(screen.getByRole('button', { name: /^Buy/ }));
    expect(placeOrder).toHaveBeenCalledWith(expect.objectContaining({ size: 25, stopDistance: 2, profitDistance: 4 }));

    fireEvent.click(screen.getByRole('button', { name: 'Order size 25' }));
    expect(screen.getByTestId('chart-risk-summary')).toHaveTextContent('Risk $50.00 · Reward $100.00 · RR 2.0');
    expect(screen.getByLabelText('Risk per trade ($)')).toHaveValue(50);
    expect(screen.getByTestId('risk-size-shares')).toHaveTextContent('= 25 shares at this stop');
  });

  it('on LIVE, an order over the share limit is refused and nothing is sent', () => {
    useSessionStore.setState({ environment: 'LIVE' } as any);
    useSettingsStore.setState({ sizingRules: { byRisk: false, riskDollars: 0, liveMaxShares: 2, liveMaxValue: 0 } } as any);
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(screen.getByRole('button', { name: /^Buy/ }));
    expect(placeOrder).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/over your LIVE limit of 2 shares/));
  });

  it('the same limits do nothing on DEMO', () => {
    useSettingsStore.setState({ sizingRules: { byRisk: false, riskDollars: 0, liveMaxShares: 2, liveMaxValue: 0 } } as any);
    render(<TradeControls ticker="AAPL" />);
    fireEvent.click(screen.getByRole('button', { name: /^Buy/ }));
    expect(placeOrder).toHaveBeenCalledWith(expect.objectContaining({ size: 3 }));
  });
});
