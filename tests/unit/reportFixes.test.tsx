/** Fixes from the test report of 24 December 2026, and automatic breakeven. */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn(), promise: vi.fn() } }));

import { toast } from 'sonner';
import { AutoBreakevenSetting } from '../../src/components/AutoBreakevenSetting';
import { OrderPanel } from '../../src/components/OrderPanel';
import { MAX_TRIES, RETRY_AFTER_MS, useAutoBreakeven } from '../../src/hooks/useAutoBreakeven';
import { breakevenDue, firstStopDistance } from '../../src/lib/autoBreakeven';
import { DEFAULT_BRACKET_DEFAULTS, levelOnWrongSide, STALE_QUOTE_MS, ticketProblem } from '../../src/lib/orderTicket';
import { wsManager } from '../../src/lib/ws-manager';
import { useJournalStore } from '../../src/store/useJournalStore';
import { usePriceStore } from '../../src/store/usePriceStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import { useTradeStore } from '../../src/store/useTradeStore';
import type { Execution, Position } from '../../src/types/trade';

const buy = (over: Partial<Position> = {}): Position => ({ dealId: 'D', epic: 'NVDA', size: 10, direction: 'BUY', entryPrice: 100, stopLevel: 98, timestamp: 1, ...over });
const fill = (over: Partial<Execution> = {}): Execution => ({ id: 'D-1', dealId: 'D', epic: 'NVDA', size: 10, price: 100, direction: 'BUY', timestamp: 1, action: 'ENTRY', stopLevel: 98, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  useTradeStore.getState().resetTradeState();
  useSettingsStore.setState({ bracketDefaults: DEFAULT_BRACKET_DEFAULTS });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a limit or stop price on the wrong side of the market', () => {
  const at = (direction: 'BUY' | 'SELL', type: 'LIMIT' | 'STOP', level: number, over = {}) => levelOnWrongSide({ direction, type, level, bid: 48_095, ask: 48_145, ...over });

  it('refuses it, in all four cases', () => {
    expect(at('BUY', 'LIMIT', 400_000)).toBe('A buy limit must be below the current price of 48145. No order was sent.');
    expect(at('SELL', 'LIMIT', 40_000)).toBe('A sell limit must be above the current price of 48095. No order was sent.');
    expect(at('BUY', 'STOP', 40_000)).toContain('A buy stop must be above');
    expect(at('SELL', 'STOP', 56_000)).toContain('A sell stop must be below');
  });

  it('lets the right side through, and a price equal to the market', () => {
    expect(at('BUY', 'LIMIT', 40_000)).toBeNull();
    expect(at('SELL', 'LIMIT', 56_000)).toBeNull();
    expect(at('BUY', 'STOP', 56_000)).toBeNull();
    expect(at('SELL', 'STOP', 40_000)).toBeNull();
    expect(at('BUY', 'LIMIT', 48_145)).toBeNull();
  });

  it('does not judge without a recent price', () => {
    expect(at('BUY', 'LIMIT', 400_000, { bid: undefined, ask: undefined })).toBeNull();
    expect(at('BUY', 'LIMIT', 400_000, { quoteReceivedAt: 0, now: STALE_QUOTE_MS + 1 })).toBeNull();
  });

  it('is what the order buttons check', () => {
    expect(ticketProblem({ epic: 'BTCUSD', direction: 'BUY', type: 'LIMIT', size: 1, level: 400_000, bid: 48_095, ask: 48_145 })).toContain('must be below');
  });
});

it('the order panel names the ATR when the stop is sized from it', () => {
  useSettingsStore.setState({ bracketDefaults: { ...DEFAULT_BRACKET_DEFAULTS, stopBy: 'atr', atrMultiple: 1.5 } });
  render(<QueryClientProvider client={new QueryClient()}><OrderPanel onCollapse={() => {}} /></QueryClientProvider>);
  expect(screen.getByLabelText('Stop loss (points)')).toHaveAttribute('placeholder', 'Auto 1.5x ATR');
  act(() => useSettingsStore.setState({ bracketDefaults: DEFAULT_BRACKET_DEFAULTS }));
  expect(screen.getByLabelText('Stop loss (points)')).toHaveAttribute('placeholder', 'Auto 0.5%');
});

it('the market session name opens to the right, where there is room for all of it', () => {
  const rule = readFileSync(resolve(__dirname, '../../src/index.css'), 'utf8').match(/\.market-session-label \{([^}]*)\}/)![1];
  expect(rule).toMatch(/left:\s*100%/);
  expect(rule).not.toMatch(/right:/);
});

describe('when a trade is far enough in profit', () => {
  it('measures the risk from the first stop, not from one moved closer', () => {
    expect(firstStopDistance(buy({ stopLevel: 99.5 }), [fill()])).toBe(2);
    expect(firstStopDistance(buy({ direction: 'SELL', stopLevel: 103 }), [fill({ direction: 'SELL', stopLevel: 103 })])).toBe(3);
    expect(firstStopDistance(buy(), [], 20)).toBe(2); // the journal's note: $20 on 10 shares
    expect(firstStopDistance(buy(), [])).toBeNull();
  });

  it('uses the price that closes the trade', () => {
    const now = 1_000;
    expect(breakevenDue(buy(), 2, 1, { bid: 101.99, ask: 102.5, receivedAt: now }, now)).toBe(false);
    expect(breakevenDue(buy(), 2, 1, { bid: 102, ask: 102.5, receivedAt: now }, now)).toBe(true);
    expect(breakevenDue(buy({ direction: 'SELL', stopLevel: 102 }), 2, 1, { bid: 97.5, ask: 98, receivedAt: now }, now)).toBe(true);
    expect(breakevenDue(buy(), 2, 1.5, { bid: 102, ask: 102.5, receivedAt: now }, now)).toBe(false);
  });

  it('never acts on an old price, or on a trade without a stop', () => {
    expect(breakevenDue(buy(), 2, 1, { bid: 110, ask: 110, receivedAt: 0 }, STALE_QUOTE_MS + 1)).toBe(false);
    expect(breakevenDue(buy({ stopLevel: undefined }), 2, 1, { bid: 110, ask: 110 }, 1)).toBe(false);
  });
});

describe('automatic breakeven', () => {
  const price = (bid: number) => usePriceStore.getState().updatePrice('NVDA', bid, bid + 0.1, Date.now());
  const tick = (ms = 1_000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const setUp = (move: any, on = true) => {
    vi.useFakeTimers();
    vi.spyOn(wsManager, 'subscribe').mockImplementation(() => {});
    vi.spyOn(wsManager, 'unsubscribe').mockImplementation(() => {});
    useJournalStore.setState({ risks: {}, trades: {} });
    useTradeStore.setState({ positions: [buy()], executions: [fill()], moveStopToBreakeven: move });
    useSettingsStore.setState({ bracketDefaults: { ...DEFAULT_BRACKET_DEFAULTS, ...(on ? { autoBreakeven: true, breakevenAtR: 1 } : {}) } });
    price(101);
    return renderHook(() => useAutoBreakeven());
  };

  it('is off until it is turned on', async () => {
    const move = vi.fn(async () => ({ status: 'DONE', message: 'moved' }));
    setUp(move, false);
    price(150);
    await tick(5_000);
    expect(move).not.toHaveBeenCalled();
    expect(wsManager.subscribe).not.toHaveBeenCalled();
  });

  it('moves the stop once, and leaves it alone if the trader moves it back', async () => {
    const move = vi.fn(async () => ({ status: 'DONE', message: 'NVDA: stop moved to breakeven (100).' }));
    setUp(move);
    await tick();
    expect(move).not.toHaveBeenCalled(); // up 0.5x the risk
    price(102);
    await tick();
    expect(move).toHaveBeenCalledWith('D', { notify: false });
    expect(toast.success).toHaveBeenCalledTimes(1);
    price(103);
    await tick(5_000);
    expect(move).toHaveBeenCalledTimes(1);
  });

  it('tries again after a while when the broker refuses, then says that it gave up', async () => {
    const move = vi.fn(async () => { throw new Error('The broker said no.'); });
    setUp(move);
    for (let i = 0; i < MAX_TRIES + 2; i++) { price(102); await tick(); price(102); await tick(RETRY_AFTER_MS); }
    expect(move).toHaveBeenCalledTimes(MAX_TRIES);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect((toast.error as any).mock.calls[0][0]).toContain('The broker said no.');
  });

  it('is turned on in Settings, and saves the profit when the field is left', () => {
    render(<AutoBreakevenSetting />);
    expect(screen.queryByRole('spinbutton')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'On' }));
    const field = screen.getByLabelText('Move the stop after a profit of (x the risk)');
    expect(field).toHaveValue(1);
    fireEvent.change(field, { target: { value: '2.5' } });
    expect(useSettingsStore.getState().bracketDefaults.breakevenAtR).toBeUndefined();
    fireEvent.blur(field);
    expect(useSettingsStore.getState().bracketDefaults).toMatchObject({ autoBreakeven: true, breakevenAtR: 2.5 });
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.blur(field);
    expect(useSettingsStore.getState().bracketDefaults.breakevenAtR).toBe(2.5); // an empty field changes nothing
  });
});
