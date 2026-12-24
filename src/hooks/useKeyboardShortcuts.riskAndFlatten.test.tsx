import { renderHook } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useKeyboardShortcuts } from './useKeyboardShortcuts';
import { useTradeStore } from '../store/useTradeStore';
import { useSettingsStore, DEFAULT_SIZING_RULES } from '../store/useSettingsStore';
import { useSessionStore } from '../store/useSessionStore';

vi.mock('../store/useTradeStore', () => ({ useTradeStore: { getState: vi.fn() } }));
vi.mock('../store/usePriceStore', () => ({
  usePriceStore: { getState: () => ({ prices: new Proxy({}, { get: () => ({ bid: 199.9, ask: 200, timestamp: 0, receivedAt: Date.now() }) }) }) },
}));
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), promise: vi.fn(), success: vi.fn() } }));
import { toast } from 'sonner';

const press = (init: KeyboardEventInit) => window.dispatchEvent(new KeyboardEvent('keydown', { altKey: true, ...init }));

describe('hotkeys: dollar-risk size, LIVE limit, flatten all', () => {
  const placeOrder = vi.fn();
  const flattenAll = vi.fn();
  const flattenEverything = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    placeOrder.mockResolvedValue('deal');
    flattenEverything.mockResolvedValue({ status: 'DONE', message: 'ok' });
    flattenAll.mockResolvedValue({ status: 'DONE', message: 'Closed 2 positions.' });
    (useTradeStore.getState as any).mockReturnValue({ placeOrder, flattenAll, flattenEverything, positions: [{ dealId: 'a' }, { dealId: 'b' }] });
    useSettingsStore.setState({
      orderSettings: { AAPL: { tradeSize: 3, stopDistance: 2, takeProfitDistance: 0, guaranteedStop: false, stopOn: true, targetOn: false } },
      bracketDefaults: { startWith: 'none', stopPercent: 0.5, rewardRisk: 2 },
      sizingRules: { ...DEFAULT_SIZING_RULES, byRisk: true, riskDollars: 50 },
    } as any);
    useSessionStore.setState({ environment: 'DEMO' } as any);
    renderHook(() => useKeyboardShortcuts({
      chartContainerRef: { current: { matches: () => false, contains: () => false } } as any,
      onUpdateDrawings: vi.fn(), ticker: 'AAPL', setShowEth: vi.fn(), isSelected: true, onNavigateWatchlist: vi.fn(),
    }));
  });

  it('Alt+Q buys the shares for the dollar risk; Alt+W half of that; Shift doubles the stop and halves the shares', () => {
    press({ key: 'q', code: 'KeyQ' });
    expect(placeOrder).toHaveBeenLastCalledWith(expect.objectContaining({ size: 25, stopDistance: 2 }));
    press({ key: 'w', code: 'KeyW' });
    expect(placeOrder).toHaveBeenLastCalledWith(expect.objectContaining({ size: 12 }));
    press({ key: 'Q', code: 'KeyQ', shiftKey: true });
    expect(placeOrder).toHaveBeenLastCalledWith(expect.objectContaining({ size: 12, stopDistance: 4 }));
  });

  it('on LIVE, a hotkey order over the limit is refused', () => {
    useSessionStore.setState({ environment: 'LIVE' } as any);
    useSettingsStore.setState({ sizingRules: { byRisk: true, riskDollars: 50, liveMaxShares: 0, liveMaxValue: 4000 } } as any);
    press({ key: 'q', code: 'KeyQ' }); // 25 x 200 = 5000
    expect(placeOrder).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/over your LIVE limit of \$4000/));
  });

  it('Alt+Shift+F closes every open position', () => {
    press({ key: 'F', code: 'KeyF', shiftKey: true });
    expect(flattenAll).toHaveBeenCalledWith({ notify: false });
    expect(flattenEverything).not.toHaveBeenCalled();
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('Alt+Shift+X flattens everything, orders included; Alt+X and Ctrl+Alt+Shift+X do nothing', () => {
    press({ key: 'x', code: 'KeyX' });
    press({ key: 'X', code: 'KeyX', shiftKey: true, ctrlKey: true });
    expect(flattenEverything).not.toHaveBeenCalled();
    press({ key: '˛', code: 'KeyX', shiftKey: true }); // what macOS types
    expect(flattenEverything).toHaveBeenCalledTimes(1);
    expect(flattenEverything).toHaveBeenCalledWith({ notify: false });
    expect(flattenAll).not.toHaveBeenCalled();
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('Alt+F alone does nothing', () => {
    press({ key: 'f', code: 'KeyF' });
    expect(flattenAll).not.toHaveBeenCalled();
  });
});
