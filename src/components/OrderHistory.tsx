import React, { useEffect, useMemo, useState } from 'react';
import { Clock, Download } from 'lucide-react';
import { useTradeStore } from '../store/useTradeStore';
import { useNettingStore } from '../store/useNettingStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { useCurrencyLookup } from '../hooks/useInstrumentCurrency';
import { formatCost, formatPnl } from '../lib/accountMetrics';
import { inPeriod, journalCsv, journalStats, resultInR, type JournalPeriod, type JournalTrade } from '../lib/journal';
import { useJournalStore } from '../store/useJournalStore';
import { useSessionStore } from '../store/useSessionStore';
import type { Trade } from '../utils/nettingEngine';

const PERIODS: { value: JournalPeriod; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
];
/** Rows drawn at once; the totals and the export always cover every trade of the period. */
const MAX_ROWS = 200;
const NO_TRADES: Record<string, JournalTrade> = {};

function Note({ trade }: { trade: JournalTrade }) {
  const setNote = useJournalStore((s) => s.setNote);
  const [text, setText] = useState(trade.note ?? '');
  useEffect(() => setText(trade.note ?? ''), [trade.note]);
  return (
    <input
      className="journal-note"
      aria-label={`Note on ${trade.epic}`}
      placeholder="Add a note"
      value={text}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => setNote(trade.dealId, text)}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
    />
  );
}

/** "+1.50R" */
const signedR = (r: number): string => `${r < 0 ? '' : '+'}${r.toFixed(2)}R`;

export const OrderHistory: React.FC = () => {
  const executions = useTradeStore(state => state.executions);
  const recent = useNettingStore(state => state.trades);
  const account = useSessionStore(state => `${state.environment}:${state.selectedAccountId ?? ''}`);
  const journal = useJournalStore(state => state.trades[account]) ?? NO_TRADES;
  const [period, setPeriod] = useState<JournalPeriod>('all');

  const closed = useMemo(() => {
    const now = Date.now();
    return Object.values(journal)
      .filter(t => inPeriod(t.closeTime, period, now))
      .sort((a, b) => b.closeTime.localeCompare(a.closeTime));
  }, [journal, period]);
  // Open trades first, then the journal, newest first.
  const trades = useMemo(() => [
    ...recent.filter(t => t.status !== 'CLOSED' || !t.dealId || !journal[t.dealId]).slice().reverse(),
    ...closed.slice(0, MAX_ROWS).map((t): Trade & { journal: JournalTrade } => ({
      dealId: t.dealId, epic: t.epic, direction: t.direction, totalSize: 0, maxSize: t.size,
      openTime: t.openTime, closeTime: t.closeTime, status: 'CLOSED', realizedPnL: t.pnl, journal: t,
    })),
  ], [recent, journal, closed]);
  const syncFromExecutions = useNettingStore(state => state.syncFromExecutions);
  // Realized P&L here is price difference x size: in each instrument's currency.
  const epics = useMemo(() => [...new Set([...trades, ...closed].map(trade => trade.epic))], [trades, closed]);
  const currencyOf = useCurrencyLookup(epics);
  const stats = journalStats(closed, currencyOf);

  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([journalCsv(closed, currencyOf)], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `trades-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  useEffect(() => {
    if (executions && executions.length > 0) {
      syncFromExecutions(executions);
    }
  }, [executions, syncFromExecutions]);

  const handleTradeClick = (trade: any) => {
    // We want the chart to load the new ticker, THEN scroll.
    const wsStore = useWorkspaceStore.getState();
    const targetId = wsStore.selectedId || '0';
    wsStore.setTicker(targetId, trade.epic);
    
    useTradeStore.setState({ 
      pendingNavigation: { openTime: trade.openTime, closeTime: trade.closeTime, epic: trade.epic }
    });

    window.dispatchEvent(new CustomEvent('chart-navigate', { detail: trade }));
  };

  const formatTime = (isoString: string) => {
    if (!isoString) return '---';
    const time = new Date(isoString);
    const clock = time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    // The journal goes back further than today.
    return time.toDateString() === new Date().toDateString() ? clock : `${time.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${clock}`;
  };

  const money = (pick: (m: (typeof stats.money)[number]) => number | null) =>
    stats.money.map(m => [pick(m), m.currency] as const).filter(([v]) => v !== null).map(([v, c]) => formatPnl(v!, c)).join(', ') || '---';

  return (
    <div className="order-history" style={{
      display: 'flex', flexDirection: 'column', gap: '20px',
      padding: '12px', color: '#fff', fontSize: '13px',
      overflowY: 'auto', flex: 1
    }}>
      <section>
        <div style={{
          display: 'flex', alignItems: 'center', gap: '8px',
          marginBottom: '10px', color: '#94a3b8', textTransform: 'uppercase',
          fontSize: '11px', fontWeight: '700', letterSpacing: '0.05em'
        }}>
          <Clock size={14} />
          <span>Order History ({trades.length})</span>
          <select aria-label="Journal period" className="journal-period" value={period} onChange={(e) => setPeriod(e.target.value as JournalPeriod)}>
            {PERIODS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
          <button type="button" className="journal-export" onClick={exportCsv} disabled={closed.length === 0} title="Save the closed trades of this period as a CSV file">
            <Download size={12} aria-hidden="true" /> CSV
          </button>
        </div>
        {stats.trades > 0 && (
          <dl className="journal-stats" aria-label="Journal totals">
            <div><dt>Closed trades</dt><dd>{stats.trades}</dd></div>
            <div><dt>Total</dt><dd>{money(m => m.total)}</dd></div>
            <div><dt>Win rate</dt><dd>{Math.round(stats.winRate! * 100)}% ({stats.wins} of {stats.trades})</dd></div>
            <div><dt>Average win</dt><dd>{money(m => m.averageWin)}</dd></div>
            <div><dt>Average loss</dt><dd>{money(m => m.averageLoss)}</dd></div>
            <div title="Result divided by the risk of the first stop, over the trades that had one">
              <dt>Average R</dt>
              <dd>{stats.averageR === null ? '---' : `${signedR(stats.averageR)}${stats.tradesWithR < stats.trades ? ` (over ${stats.tradesWithR})` : ''}`}</dd>
            </div>
            <div title="What the spread cost, from Capital.com's one-minute prices. It is already in the total: do not take it off again.">
              <dt>Spread paid</dt>
              <dd>{stats.tradesWithSpread === 0 ? 'not known yet' : `${stats.money.filter(m => m.spreadCost !== null).map(m => formatCost(m.spreadCost!, m.currency)).join(', ')}${stats.tradesWithSpread < stats.trades ? ` (known for ${stats.tradesWithSpread} of ${stats.trades})` : ''}`}</dd>
            </div>
          </dl>
        )}
        
        {trades.length === 0 ? (
          <div style={{ color: '#475569', fontStyle: 'italic', padding: '8px' }}>No order history</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1px', background: '#334155' }}>
            {trades.map((trade, idx) => {
              const key = (trade as any).id || `${trade.epic}-${trade.openTime}-${idx}`;
              const isClosed = trade.status === 'CLOSED';
              const entry = (trade as { journal?: JournalTrade }).journal;
              const r = entry ? resultInR(entry) : null;
              const pnlColor = trade.realizedPnL !== undefined && trade.realizedPnL >= 0 ? '#26a69a' : '#ef5350';

              return (
                <div key={key} onClick={() => handleTradeClick(trade)} style={{
                  background: '#0f172a', padding: '8px 12px', display: 'flex',
                  flexDirection: 'column', gap: '4px', cursor: isClosed ? 'pointer' : 'default',
                  opacity: isClosed ? 1 : 0.8
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontWeight: '600' }}>{trade.epic}</span>
                    <span style={{ color: pnlColor, fontWeight: '700' }}>
                      {trade.realizedPnL !== undefined ? formatPnl(trade.realizedPnL, currencyOf(trade.epic)) : '---'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#94a3b8' }}>
                    <span>
                      <span style={{ color: trade.direction === 'BUY' ? '#26a69a' : '#ef5350', fontWeight: '600' }}>{trade.direction}</span> {trade.maxSize || trade.totalSize}
                    </span>
                    <span>{r !== null ? `${signedR(r)} · ` : ''}{trade.status}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: '#64748b' }}>
                    <span>Open: {formatTime(trade.openTime)}</span>
                    {trade.closeTime && <span>Close: {formatTime(trade.closeTime)}</span>}
                  </div>
                  {entry && (
                    <div style={{ fontSize: '10px', color: '#64748b' }} title="Already in the result above. Missing when Capital.com has no prices for that minute, or for about a minute after the close.">
                      Spread paid: {entry.spreadCost === undefined ? 'not known' : formatCost(entry.spreadCost, currencyOf(trade.epic))}
                    </div>
                  )}
                  {entry && <Note trade={entry} />}
                </div>
              );
            })}
          </div>
        )}
        {closed.length > MAX_ROWS && (
          <div style={{ color: '#64748b', padding: '8px', fontSize: '11px' }}>
            Showing the latest {MAX_ROWS} of {closed.length}. The totals and the CSV cover all of them.
          </div>
        )}
      </section>
    </div>
  );
};
