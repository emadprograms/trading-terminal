import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OrderHistory } from './OrderHistory';
import { journalCsv, journalStats, plannedRisk } from '../lib/journal';
import { startJournal, useJournalStore } from '../store/useJournalStore';
import { useInstrumentDetailsStore } from '../store/useInstrumentDetailsStore';
import { useNettingStore } from '../store/useNettingStore';
import { useSessionStore } from '../store/useSessionStore';
import { useTradeStore } from '../store/useTradeStore';
import type { Execution, Position } from '../types/trade';

const NOW = Date.parse('2026-12-22T18:00:00Z');
const fill = (dealId: string, action: 'ENTRY' | 'EXIT', price: number, at: number, over: Partial<Execution> = {}): Execution => ({
  id: `${dealId}-${action}-${at}`, dealId, epic: 'AAPL', size: 10, price, action, timestamp: at,
  direction: action === 'ENTRY' ? 'BUY' : 'SELL', source: 'history', ...over,
});
const trade = (dealId: string, entry: number, exit: number, daysAgo = 0): Execution[] => {
  const at = NOW - daysAgo * 86_400_000 - 3_600_000;
  return [fill(dealId, 'ENTRY', entry, at), fill(dealId, 'EXIT', exit, at + 60_000)];
};
const position = (over: Partial<Position> = {}): Position =>
  ({ dealId: 'A', epic: 'AAPL', size: 10, direction: 'BUY', entryPrice: 100, stopLevel: 98, timestamp: 1, ...over });
const saved = (account = 'DEMO:1') => useJournalStore.getState().trades[account] ?? {};

describe('trade journal', () => {
  let stop = () => {};
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    useTradeStore.getState().resetTradeState();
    useNettingStore.setState({ trades: [] });
    useJournalStore.setState({ trades: {}, risks: {} });
    useSessionStore.setState({ environment: 'DEMO', selectedAccountId: '1', isAuthenticated: false });
    useInstrumentDetailsStore.setState({ details: { AAPL: { type: 'SHARES', currency: 'USD' }, DE40: { type: 'INDICES', currency: 'EUR' } } });
    stop = startJournal();
  });
  afterEach(() => { stop(); cleanup(); vi.useRealTimers(); });

  it('keeps the risk of the first stop, even after the stop moves to breakeven', () => {
    useTradeStore.setState({ positions: [position()] });
    useTradeStore.setState({ positions: [position({ stopLevel: 100 })] });
    useTradeStore.setState({ positions: [], executions: trade('A', 100, 105) });
    expect(saved().A).toMatchObject({ pnl: 50, plannedRisk: 20, entryPrice: 100, exitPrice: 105, size: 10 });
    expect(useJournalStore.getState().risks['DEMO:1']).toEqual({});
  });

  it("uses the stop in the broker's history when the app was closed", () => {
    const [entry, exit] = trade('B', 100, 95);
    useTradeStore.setState({ executions: [{ ...entry, stopLevel: 95 }, exit] });
    expect(saved().B).toMatchObject({ pnl: -50, plannedRisk: 50 });
  });

  it('has no planned risk without a stop on the losing side', () => {
    expect(plannedRisk({ direction: 'BUY', entryPrice: 100, size: 1 })).toBeNull();
    expect(plannedRisk({ direction: 'BUY', entryPrice: 100, size: 1, stopLevel: 100 })).toBeNull();
    expect(plannedRisk({ direction: 'SELL', entryPrice: 100, size: 2, stopLevel: 101 })).toBe(2);
    expect(plannedRisk({ direction: 'SELL', entryPrice: 100, size: 2, stopLevel: 99 })).toBeNull();
  });

  it('a corrected fill updates the trade once and never loses the note', () => {
    useTradeStore.setState({ executions: trade('A', 100, 105) });
    useJournalStore.getState().setNote('A', ' OP held ');
    const [entry, exit] = trade('A', 100, 105);
    useTradeStore.setState({ executions: [entry, { ...exit, price: 104 }] });
    expect(saved().A).toMatchObject({ pnl: 40, note: 'OP held' });
    const before = saved();
    useTradeStore.setState({ executions: [entry, { ...exit, price: 104 }] });
    expect(saved()).toBe(before); // nothing new: nothing written
  });

  it('keeps old trades when the history window moves on, and keeps accounts apart', () => {
    useTradeStore.setState({ executions: trade('OLD', 100, 101) });
    useTradeStore.getState().resetTradeState();
    useSessionStore.setState({ environment: 'LIVE', selectedAccountId: '2' });
    useTradeStore.setState({ executions: trade('NEW', 100, 90) });
    expect(Object.keys(saved())).toEqual(['OLD']);
    expect(Object.keys(saved('LIVE:2'))).toEqual(['NEW']);
  });

  it('shows the totals for the period and saves a note', () => {
    render(<OrderHistory />);
    act(() => {
      useTradeStore.setState({ positions: [position()] });
      useTradeStore.setState({ positions: [], executions: [...trade('A', 100, 104), ...trade('B', 100, 98), ...trade('C', 100, 106, 10)] });
    });
    const totals = () => screen.getByLabelText('Journal totals').textContent;
    expect(totals()).toBe('Closed trades3Total+$80.00Win rate67% (2 of 3)Average win+$50.00Average loss-$20.00Average R+2.00R (over 1)Spread paidnot known yet');
    fireEvent.change(screen.getByLabelText('Journal period'), { target: { value: '7d' } });
    expect(totals()).toContain('Closed trades2Total+$20.00Win rate50% (1 of 2)');
    expect(screen.getByText(/\+2\.00R · CLOSED/)).toBeInTheDocument();

    const note = screen.getAllByLabelText('Note on AAPL')[0];
    fireEvent.click(note); // does not jump the chart
    expect(useTradeStore.getState().pendingNavigation).toBeNull();
    fireEvent.change(note, { target: { value: 'chased it' } });
    fireEvent.blur(note);
    expect(Object.values(saved()).map(t => t.note).filter(Boolean)).toEqual(['chased it']);
  });

  it('shows an open trade first, once, without a note field', () => {
    render(<OrderHistory />);
    act(() => useTradeStore.setState({ executions: [...trade('A', 100, 104), fill('O', 'ENTRY', 100, NOW - 1000, { epic: 'NVDA' })] }));
    expect(screen.getAllByText(/^(AAPL|NVDA)$/).map(e => e.textContent)).toEqual(['NVDA', 'AAPL']);
    expect(screen.getAllByPlaceholderText('Add a note')).toHaveLength(1);
  });

  it('never adds amounts in different currencies', () => {
    const base = { direction: 'BUY' as const, size: 1, openTime: '', closeTime: '' };
    const stats = journalStats(
      [{ ...base, dealId: '1', epic: 'AAPL', pnl: 10 }, { ...base, dealId: '2', epic: 'DE40', pnl: -4 }, { ...base, dealId: '3', epic: 'AAPL', pnl: 0 }],
      (epic) => (epic === 'DE40' ? 'EUR' : 'USD'));
    expect(stats.money).toEqual([
      { currency: 'USD', total: 10, averageWin: 10, averageLoss: null, spreadCost: null },
      { currency: 'EUR', total: -4, averageWin: null, averageLoss: -4, spreadCost: null },
    ]);
    expect(stats.winRate).toBeCloseTo(1 / 3);
    expect(journalStats([], () => 'USD')).toMatchObject({ winRate: null, averageR: null, money: [] });
  });

  it('exports a CSV that opens as a table, with notes as plain text', () => {
    const csv = journalCsv([{
      dealId: 'A', epic: 'AAPL', direction: 'SELL', size: 10, openTime: '2026-12-22T14:31:05.000Z', closeTime: '2026-12-22T15:00:00.000Z',
      entryPrice: 100, exitPrice: 98.1, pnl: 19.000000000000057, plannedRisk: 10, note: '=HYPERLINK("x"), "late"',
    }], () => 'USD');
    expect(csv.split('\r\n')).toEqual([
      'Opened (New York),Closed (New York),Symbol,Side,Size,Entry,Exit,P&L,Spread paid (in P&L),Currency,Planned risk,R,Note',
      `2026-12-22 09:31:05,2026-12-22 10:00:00,AAPL,Sell,10,100,98.1,19,,USD,10,1.9,"'=HYPERLINK(""x""), ""late"""`,
      '',
    ]);
  });

  it('the CSV button saves the trades of the chosen period', async () => {
    const blobs: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => { blobs.push(b); return 'blob:x'; }, revokeObjectURL: () => {} }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<OrderHistory />);
    const button = screen.getByRole('button', { name: /CSV/ });
    expect(button).toBeDisabled();
    act(() => useTradeStore.setState({ executions: [...trade('A', 100, 104), ...trade('C', 100, 106, 10)] }));
    fireEvent.change(screen.getByLabelText('Journal period'), { target: { value: 'today' } });
    fireEvent.click(button);
    expect(click).toHaveBeenCalledTimes(1);
    expect(blobs[0].size).toBeGreaterThan(0);
    expect(within(document.body).getAllByPlaceholderText('Add a note')).toHaveLength(1);
    vi.unstubAllGlobals();
  });
});
