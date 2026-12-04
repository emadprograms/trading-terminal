import type { AccountBalance } from '../services/account';

/**
 * Header figures derived from a Capital.com `accounts[].balance` object.
 * A field is left undefined when the payload does not allow computing it.
 */
export interface AccountMetrics {
  /** Funds plus open P&L. */
  equity?: number;
  /** Money reserved for open positions: equity - available. */
  margin?: number;
  available?: number;
  /** equity / margin, in percent. Undefined while no margin is in use. */
  marginLevel?: number;
  profitLoss?: number;
}

/** Slack for the broker's 2-decimal money fields. */
const MONEY_EPSILON = 0.005;

const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const toCents = (value: number) => Math.round(value * 100) / 100;

export function deriveAccountMetrics(balance: Partial<AccountBalance> | null | undefined): AccountMetrics {
  const total = finite(balance?.balance);
  const funds = finite(balance?.deposit);
  const profitLoss = finite(balance?.profitLoss);
  const available = finite(balance?.available);

  // In Capital.com's payload `deposit` is the funds and `balance` = deposit + profitLoss,
  // i.e. `balance` already is the equity. Only if `balance` equals the funds alone while
  // positions carry P&L does the P&L still have to be added.
  const balanceExcludesPnl =
    total !== undefined &&
    funds !== undefined &&
    profitLoss !== undefined &&
    Math.abs(profitLoss) > MONEY_EPSILON &&
    Math.abs(total - funds) <= MONEY_EPSILON;
  const equity = balanceExcludesPnl ? toCents(total + profitLoss) : total;

  // Available = Equity - Margin. A negative result means the figures do not fit that rule.
  let margin: number | undefined;
  if (equity !== undefined && available !== undefined && equity - available > -MONEY_EPSILON) {
    margin = Math.max(0, toCents(equity - available));
  }

  const marginLevel =
    equity !== undefined && margin !== undefined && margin > 0 ? (equity / margin) * 100 : undefined;

  return { equity, margin, available, marginLevel, profitLoss };
}

/** A smaller "result" is floating-point noise left over from averaging prices. */
const PNL_NOISE = 1e-6;

/** The currency's usual number of decimals (USD 2, JPY 0); 2 when unknown. */
function currencyDecimals(currency?: string): number {
  if (currency) {
    try {
      const { maximumFractionDigits } = new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions();
      if (maximumFractionDigits !== undefined) return maximumFractionDigits;
    } catch {
      // Not an ISO 4217 code.
    }
  }
  return 2;
}

/** The currency's decimals; more only so that a non-zero result is not shown as zero. */
function pnlDecimals(size: number, base: number): number {
  if (!(size >= PNL_NOISE) || Number(size.toFixed(base)) !== 0) return base;
  return Math.ceil(-Math.log10(size)) + 1; // down to its second significant digit
}

/**
 * A profit or loss, always with its sign. `currency` is the one the figure is
 * actually in: the account's for broker figures, the instrument's for figures
 * computed from price differences. Without one, none is named.
 * Style 'symbol' reads "-£3.50", 'code' reads "-3.50 GBP".
 */
export function formatPnl(value: number, currency?: string, style: 'symbol' | 'code' = 'symbol'): string {
  const size = Math.abs(value);
  const decimals = pnlDecimals(size, currencyDecimals(currency));
  const sign = value < 0 && Number(size.toFixed(decimals)) !== 0 ? '-' : '+';
  const digits = { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
  if (currency && style === 'symbol') {
    try {
      return sign + new Intl.NumberFormat('en-US', { style: 'currency', currency, ...digits }).format(size);
    } catch {
      // Not an ISO 4217 code: name it after the number instead.
    }
  }
  const plain = sign + new Intl.NumberFormat('en-US', digits).format(size);
  return currency ? `${plain} ${currency}` : plain;
}

/** Formats in the account's currency; never assumes one the payload did not name. */
export function formatMoney(value: number, currency?: string): string {
  if (currency) {
    try {
      return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(value);
    } catch {
      // Not an ISO 4217 code: fall through to "1,234.00 CODE".
    }
  }
  const plain = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  return currency ? `${plain} ${currency}` : plain;
}
