import React from 'react';
import { render, screen, act, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { OrderHistory } from '../../src/components/OrderHistory';
import { TradeBadge } from '../../src/components/TradeBadge';
import { useTradeStore } from '../../src/store/useTradeStore';
import { useNettingStore } from '../../src/store/useNettingStore';
import { usePriceStore } from '../../src/store/usePriceStore';
import { useSessionStore } from '../../src/store/useSessionStore';
import type { ChartMarker } from '../../src/lib/TradePlugin';
import { formatPnl } from '../../src/lib/accountMetrics';
import { server } from '../setup';
import { FX, UK_SHARE, US_SHARE, authenticate, loadMarketDetails, marketDetailsHandler } from '../helpers/market-details';

/**
 * P&L computed from price differences is in the instrument's own currency (not
 * the account's). Losses used to lose their minus sign in the order history, and
 * "$" / "USD" were printed for every instrument.
 */

const trade = (epic: string, realizedPnL: number) => ({
  epic, direction: 'BUY', status: 'CLOSED', openTime: '2026-03-02T15:00:00.000Z',
  closeTime: '2026-03-02T16:00:00.000Z', totalSize: 0, maxSize: 1, realizedPnL,
});

const showHistory = (...trades: ReturnType<typeof trade>[]) => {
  render(<OrderHistory />);
  act(() => { useNettingStore.setState({ trades: trades as any }); });
};

/** The P&L figure next to the epic name on its history card. */
const historyPnl = (epic: string) => screen.getByText(epic).nextElementSibling!.textContent;

beforeEach(() => {
  useTradeStore.setState({ executions: [] });
  useNettingStore.setState({ trades: [] });
  usePriceStore.setState({ prices: {} });
  useSessionStore.getState().clearTokens();
});
afterEach(() => cleanup());

describe('order history P&L', () => {
  it('shows the sign and no currency when the instrument currency is unknown', () => {
    showHistory(trade('NOINFO1', -24.383), trade('NOINFO2', 12.5), trade('NOINFO3', 0));

    expect(historyPnl('NOINFO1')).toBe('-24.38');
    expect(historyPnl('NOINFO2')).toBe('+12.50');
    expect(historyPnl('NOINFO3')).toBe('+0.00');
  });

  it('names the instrument currency', async () => {
    await loadMarketDetails({ HGBP: UK_SHARE, HUSD: US_SHARE, HJPY: FX('JPY') });

    showHistory(trade('HGBP', -3.5), trade('HUSD', 12.5), trade('HJPY', -1234.6));

    expect(historyPnl('HGBP')).toBe('-£3.50');
    expect(historyPnl('HUSD')).toBe('+$12.50');
    expect(historyPnl('HJPY')).toBe('-¥1,235');
  });

  it('asks for the market details of the instruments it lists', async () => {
    server.use(marketDetailsHandler({ HASK: UK_SHARE }));
    authenticate();

    showHistory(trade('HASK', -1));

    await waitFor(() => expect(historyPnl('HASK')).toBe('-£1.00'));
  });
});

describe('trade badge P&L', () => {
  const position = (epic: string, price: number, size: number): ChartMarker => ({
    id: 'p', epic, price, direction: 'BUY', size, type: 'POSITION', hasSL: true, hasTP: true,
  });
  const badge = (marker: ChartMarker, bid?: number) => {
    const { container } = render(<TradeBadge marker={marker} badgeRef={{ current: null }} />);
    if (bid !== undefined) act(() => usePriceStore.getState().updatePrice(marker.epic, bid, bid + 0.01, 1));
    return () => container.querySelector('.trade-badge-tv')!.children[1].textContent;
  };

  it('shows the sign and no currency when the instrument currency is unknown', () => {
    expect(badge(position('NOINFO4', 100, 10), 99.5)()).toBe('-5.00');
  });

  it('labels the instrument currency with its own number of decimals', async () => {
    await loadMarketDetails({ BGBP: UK_SHARE, BJPY: FX('JPY') });

    expect(badge(position('BGBP', 100, 10), 99.5)()).toBe('-5.00 GBP');
    expect(badge(position('BJPY', 150, 1000), 151.2346)()).toBe('+1,235 JPY');
  });

  it('does not show a small gain or loss as zero', async () => {
    await loadMarketDetails({ BFX: FX('USD') });

    expect(badge(position('BFX', 1.1, 1), 1.1003)()).toBe('+0.00030 USD');
  });

  it('formats the outcome of a stop loss the same way', async () => {
    await loadMarketDetails({ BCHF: FX('CHF') });
    const stop: ChartMarker = {
      id: 'p_SL', epic: 'BCHF', price: 95, parentPrice: 100, direction: 'SELL', size: 3, type: 'ORDER', label: 'SL',
    };

    expect(badge(stop)()).toBe('-15.00 CHF');
  });
});

describe('formatPnl boundaries', () => {
  it('treats floating-point noise as zero but keeps a real small result', () => {
    expect(formatPnl(-2.8e-11, 'USD')).toBe('+$0.00');
    expect(formatPnl(-0.00001, 'USD')).toBe('-$0.000010');
    expect(formatPnl(0.005, 'USD')).toBe('+$0.01');
    expect(formatPnl(-0.4, 'JPY', 'code')).toBe('-0.40 JPY');
  });

  it('follows the currency decimals and names non-ISO codes after the number', () => {
    expect(formatPnl(-1.5, 'KWD', 'code')).toBe('-1.500 KWD');
    expect(formatPnl(-1.5, 'NOTACODE')).toBe('-1.50 NOTACODE');
    expect(formatPnl(1234.5)).toBe('+1,234.50');
  });
});
