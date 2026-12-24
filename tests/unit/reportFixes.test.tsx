/** Fixes from the test report of 24 December 2026, and automatic breakeven. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({ toast: { error: vi.fn(), dismiss: vi.fn(), success: vi.fn(), info: vi.fn(), warning: vi.fn(), promise: vi.fn() } }));

import { toast } from 'sonner';
import { AutoBreakevenSetting } from '../../src/components/AutoBreakevenSetting';
import { OrderPanel } from '../../src/components/OrderPanel';
import breakevenHandler from '../../api/breakeven';
import { MAX_TRIES, sharedBreakeven } from '../../scripts/breakeven-ledger';
import { useAutoBreakeven } from '../../src/hooks/useAutoBreakeven';
import { ASK_EVERY_MS, useBreakevenServer, useBreakevenStatus } from '../../src/hooks/useBreakevenServer';
import { breakevenDue, firstStopDistance } from '../../src/lib/autoBreakeven';
import { DEFAULT_BRACKET_DEFAULTS, levelOnWrongSide, STALE_QUOTE_MS, ticketProblem } from '../../src/lib/orderTicket';
import { wsManager } from '../../src/lib/ws-manager';
import { useJournalStore } from '../../src/store/useJournalStore';
import { usePriceStore } from '../../src/store/usePriceStore';
import { useSessionStore } from '../../src/store/useSessionStore';
import { useSettingsStore } from '../../src/store/useSettingsStore';
import { useTradeStore } from '../../src/store/useTradeStore';
import { createMocks } from '../api/mocks';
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
  /** /api/breakeven as the server answers it, with the real record. */
  let dir: string;
  let served: ReturnType<typeof vi.fn>;
  let status: { on: boolean; problem: string | null };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tt-be-'));
    vi.stubEnv('TERMINAL_STATE_DIR', dir);
    status = { on: true, problem: null };
    sharedBreakeven().status = () => status;
    served = vi.fn(async (url: string, init: any = {}) => {
      const { req, res } = createMocks({ method: init.method, url, headers: init.headers && { 'content-type': 'application/json' }, body: init.body });
      await breakevenHandler(req, res);
      return new Response(res.text, { status: res.statusCode });
    });
    vi.stubGlobal('fetch', served);
  });
  afterEach(() => {
    cleanup();
    useSessionStore.setState({ environment: 'DEMO', isAuthenticated: false, selectedAccountId: null });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  const posts = () => served.mock.calls.filter(([, init]) => init?.body).map(([, init]) => JSON.parse(init.body));

  const price = (bid: number) => usePriceStore.getState().updatePrice('NVDA', bid, bid + 0.1, Date.now());
  const tick = (ms = 1_000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const setUp = (move: any, { on = true, environment = 'LIVE' as 'LIVE' | 'DEMO' } = {}) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.spyOn(wsManager, 'subscribe').mockImplementation(() => {});
    vi.spyOn(wsManager, 'unsubscribe').mockImplementation(() => {});
    useSessionStore.setState({ environment, isAuthenticated: true, selectedAccountId: 'ACC1' });
    useJournalStore.setState({ risks: {}, trades: {} });
    useTradeStore.setState({ positions: [buy()], executions: [fill()], moveStopToBreakeven: move });
    useSettingsStore.setState({ bracketDefaults: { ...DEFAULT_BRACKET_DEFAULTS, ...(on ? { autoBreakeven: true, breakevenAtR: 1 } : {}) } });
    price(101);
    return renderHook(() => useAutoBreakeven());
  };
  const moved = () => vi.fn(async () => ({ status: 'DONE', message: 'NVDA: stop moved to breakeven (100).' }));

  it('is off until it is turned on', async () => {
    const move = moved();
    setUp(move, { on: false });
    price(150);
    await tick(5_000);
    expect(move).not.toHaveBeenCalled();
    expect(wsManager.subscribe).not.toHaveBeenCalled();
  });

  it('on DEMO the page never moves a stop: the server does', async () => {
    const move = moved();
    setUp(move, { environment: 'DEMO' });
    price(150);
    await tick(5_000);
    expect(move).not.toHaveBeenCalled();
    expect(posts()).toEqual([]);
  });

  it('on LIVE it moves the stop once, and leaves it alone if the trader moves it back, also after a reload', async () => {
    const move = moved();
    const page = setUp(move);
    await tick();
    expect(move).not.toHaveBeenCalled(); // up 0.5x the risk
    price(102);
    await tick();
    expect(move).toHaveBeenCalledWith('D', { notify: false });
    expect(toast.success).toHaveBeenCalledTimes(1);
    price(103);
    await tick(5_000);
    expect(move).toHaveBeenCalledTimes(1);
    page.unmount();
    renderHook(() => useAutoBreakeven());
    price(103);
    await tick(5_000);
    expect(move).toHaveBeenCalledTimes(1);
  });

  it('two LIVE pages: only one moves the stop', async () => {
    const move = moved();
    setUp(move);
    renderHook(() => useAutoBreakeven());
    price(102);
    await tick(3_000);
    expect(move).toHaveBeenCalledTimes(1);
  });

  it('a stop put at breakeven by hand and moved back again stays back', async () => {
    const move = moved();
    setUp(move);
    useTradeStore.setState({ positions: [buy({ stopLevel: 100 })] });
    await tick(2_000);
    useTradeStore.setState({ positions: [buy({ stopLevel: 97 })] });
    price(105);
    await tick(5_000);
    expect(move).not.toHaveBeenCalled();
  });

  it('moves nothing while the server cannot be asked', async () => {
    const move = moved();
    setUp(move);
    served.mockRejectedValue(new Error('down'));
    price(102);
    await tick(5_000);
    expect(move).not.toHaveBeenCalled();
  });

  it('tries again after a while when the broker refuses, then says that it gave up', async () => {
    const move = vi.fn(async () => { throw new Error('The broker said no.'); });
    setUp(move);
    for (let i = 0; i < 200; i++) { price(102); await tick(); }
    expect(move).toHaveBeenCalledTimes(MAX_TRIES);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect((toast.error as any).mock.calls[0][0]).toContain('The broker said no.');
  });

  it('tells the server the DEMO account, never a LIVE one', async () => {
    setUp(moved(), { environment: 'DEMO' });
    renderHook(() => useBreakevenServer());
    await tick();
    expect(posts()).toEqual([{ account: 'ACC1' }]);
    act(() => useSessionStore.setState({ environment: 'LIVE', selectedAccountId: 'REAL' }));
    await tick(ASK_EVERY_MS);
    expect(posts()).toEqual([{ account: 'ACC1' }]);
  });

  it('shows what the server did since the page opened, and why it cannot', async () => {
    const sync = vi.fn(async () => {});
    sharedBreakeven().ledger.addEvent('moved', 'old news');
    setUp(moved(), { environment: 'DEMO' });
    useTradeStore.setState({ syncPositions: sync });
    renderHook(() => useBreakevenServer());
    await tick();
    expect(toast.success).not.toHaveBeenCalled();
    sharedBreakeven().ledger.addEvent('moved', 'NVDA moved');
    await tick(ASK_EVERY_MS);
    await tick(ASK_EVERY_MS);
    expect((toast.success as any).mock.calls.map(([m]: [string]) => m)).toEqual(['NVDA moved']);
    expect(sync).toHaveBeenCalledTimes(1);
    status.problem = 'no connection';
    await tick(ASK_EVERY_MS);
    await tick(ASK_EVERY_MS);
    expect(toast.error).toHaveBeenCalledTimes(1);
    useSettingsStore.setState({ bracketDefaults: { ...DEFAULT_BRACKET_DEFAULTS, autoBreakeven: true } });
    render(<AutoBreakevenSetting />);
    expect(screen.getByRole('alert')).toHaveTextContent('Not working now: no connection.');
    act(() => useSettingsStore.setState({ bracketDefaults: DEFAULT_BRACKET_DEFAULTS }));
    expect(screen.getByRole('alert')).toHaveTextContent('stops are being moved on DEMO');
    act(() => useBreakevenStatus.setState({ serverOn: false }));
    expect(screen.queryByRole('alert')).toBeNull();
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
