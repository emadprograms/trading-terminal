import { tradingDay } from './dailyLoss';

/** One closed trade, as kept in the journal. Prices only: overnight fees are not in the result. */
export interface JournalTrade {
  dealId: string;
  epic: string;
  direction: 'BUY' | 'SELL';
  size: number;
  /** ISO times. */
  openTime: string;
  closeTime: string;
  entryPrice?: number;
  exitPrice?: number;
  pnl: number;
  /** Money lost if the first stop had been hit: size x distance from the entry to that stop. */
  plannedRisk?: number;
  /** What the spread cost (see lib/spreadCost). Already inside `pnl`. Missing until known. */
  spreadCost?: number;
  note?: string;
}

export type JournalPeriod = 'today' | '7d' | '30d' | 'all';

/** Result in multiples of the planned risk: +2 means twice what was risked. Null without a stop. */
export const resultInR = (t: Pick<JournalTrade, 'pnl' | 'plannedRisk'>): number | null =>
  t.plannedRisk && t.plannedRisk > 0 ? t.pnl / t.plannedRisk : null;

/**
 * The risk a stop puts on a position, or null when the stop is not on the losing side (none set,
 * or already moved to breakeven, which says nothing about the plan).
 */
export function plannedRisk(p: { direction: 'BUY' | 'SELL'; entryPrice?: number; size: number; stopLevel?: number }): number | null {
  if (!p.stopLevel || !p.entryPrice || !(p.size > 0)) return null;
  const distance = p.direction === 'BUY' ? p.entryPrice - p.stopLevel : p.stopLevel - p.entryPrice;
  return distance > 1e-9 ? distance * p.size : null;
}

export function inPeriod(closeTime: string, period: JournalPeriod, now: number): boolean {
  const closed = Date.parse(closeTime);
  if (period === 'today') return tradingDay(closed) === tradingDay(now);
  if (period === '7d' || period === '30d') return now - closed <= (period === '7d' ? 7 : 30) * 86_400_000;
  return true;
}

export interface MoneyStats {
  currency: string | undefined;
  total: number;
  averageWin: number | null;
  averageLoss: number | null;
  /** Spread paid, over the trades it is known for. Null when known for none. Already in `total`. */
  spreadCost: number | null;
}

export interface JournalStats {
  trades: number;
  wins: number;
  losses: number;
  /** Wins out of all closed trades, 0 to 1. Null without trades. */
  winRate: number | null;
  /** One per currency: amounts in different currencies are never added together. */
  money: MoneyStats[];
  averageR: number | null;
  /** Trades with a planned risk, which averageR is over. */
  tradesWithR: number;
  /** Trades whose spread is known. */
  tradesWithSpread: number;
}

const mean = (values: number[]): number | null => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : null);

export function journalStats(trades: readonly JournalTrade[], currencyOf: (epic: string) => string | undefined): JournalStats {
  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl < 0);
  const rs = trades.map(resultInR).filter((r): r is number => r !== null);
  const currencies = [...new Set(trades.map((t) => currencyOf(t.epic)))];
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? wins.length / trades.length : null,
    money: currencies.map((currency) => {
      const mine = (list: readonly JournalTrade[]) => list.filter((t) => currencyOf(t.epic) === currency).map((t) => t.pnl);
      const spreads = trades.filter((t) => currencyOf(t.epic) === currency && t.spreadCost !== undefined).map((t) => t.spreadCost!);
      return {
        currency, total: mine(trades).reduce((s, v) => s + v, 0), averageWin: mean(mine(wins)), averageLoss: mean(mine(losses)),
        spreadCost: spreads.length ? spreads.reduce((s, v) => s + v, 0) : null,
      };
    }),
    averageR: mean(rs),
    tradesWithR: rs.length,
    tradesWithSpread: trades.filter((t) => t.spreadCost !== undefined).length,
  };
}

const newYorkTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

/** A CSV cell. A note starting with = + - @ is kept as text, so a spreadsheet never runs it. */
const cell = (value: string | number | undefined | null): string => {
  if (value === undefined || value === null) return '';
  if (typeof value === 'number') return String(parseFloat(value.toFixed(6)));
  const text = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function journalCsv(trades: readonly JournalTrade[], currencyOf: (epic: string) => string | undefined): string {
  const header = ['Opened (New York)', 'Closed (New York)', 'Symbol', 'Side', 'Size', 'Entry', 'Exit', 'P&L', 'Spread paid (in P&L)', 'Currency', 'Planned risk', 'R', 'Note'];
  const rows = [...trades].sort((a, b) => a.closeTime.localeCompare(b.closeTime)).map((t) => {
    const r = resultInR(t);
    return [
      newYorkTime.format(new Date(t.openTime)), newYorkTime.format(new Date(t.closeTime)), t.epic,
      t.direction === 'BUY' ? 'Buy' : 'Sell', t.size, t.entryPrice, t.exitPrice, t.pnl, t.spreadCost, currencyOf(t.epic),
      t.plannedRisk, r === null ? undefined : parseFloat(r.toFixed(2)), t.note,
    ].map(cell).join(',');
  });
  return [header.join(','), ...rows].join('\r\n') + '\r\n';
}
