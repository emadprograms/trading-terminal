import { describe, it, expect } from 'vitest';
import { getSessionType, getTzForTicker } from '../../src/lib/timezones';
import { getBucketTime, isRthTick } from '../../src/lib/live-bars';
import { buildExecutionMarkers, indexSeriesBars, isExecutionInDisplayedSession } from '../../src/lib/executionMarkers';
import { SessionShadingPlugin } from '../../src/lib/SessionShading';
import type { Execution } from '../../src/types/trade';
import { COMMODITY, FX, INDEX, UK_SHARE, US_SHARE, loadMarketDetails, weekdayHours } from '../helpers/market-details';

/**
 * Regression tests for instrument-session-classification: US session rules used
 * to apply to every epic not spelled like a USD pair, so FX crosses, indices and
 * commodities lost their live candles and fill markers outside US hours. They
 * apply only to instruments the broker's market details identify as US shares.
 */

const ms = (iso: string) => Date.parse(iso);
const sec = (iso: string) => Date.parse(iso) / 1000;

// 2024-06-03 is a Monday in EDT (UTC-4): US regular session = 13:30-20:00 UTC.
const NIGHT = '2024-06-03T02:00:00Z';
const PRE = '2024-06-03T11:00:00Z';
const RTH = '2024-06-03T15:00:00Z';
const POST = '2024-06-03T20:30:00Z';

const expectAroundTheClock = (epic: string) => {
  expect(getTzForTicker(epic), epic).toBe('UTC');
  for (const at of [NIGHT, PRE, RTH, POST]) {
    expect(getSessionType(sec(at), epic), `${epic} ${at}`).toBe('RTH');
    expect(isRthTick(ms(at), epic, '5min'), `${epic} ${at}`).toBe(true);
    expect(isExecutionInDisplayedSession(ms(at), epic, '5min', false), `${epic} ${at}`).toBe(true);
  }
  // Daily bars roll at 00:00 UTC.
  expect(getBucketTime(ms('2026-12-04T00:30:00Z'), '1D', epic)).toBe(sec('2026-12-04T00:00:00Z'));
};

const expectUsSessions = (epic: string) => {
  expect(getTzForTicker(epic), epic).toBe('America/New_York');
  expect(getSessionType(sec(PRE), epic)).toBe('PRE');
  expect(isRthTick(ms(RTH), epic, '5min')).toBe(true);
  expect(isRthTick(ms(POST), epic, '5min')).toBe(false);
  expect(isExecutionInDisplayedSession(ms(PRE), epic, '5min', false)).toBe(false);
  expect(getBucketTime(ms('2026-12-04T00:30:00Z'), '1D', epic)).toBe(sec('2026-12-03T00:00:00Z'));
};

describe('instrument without market details (safe default)', () => {
  it.each(['EURGBP', 'GBPJPY', 'DE40', 'UK100', 'GOLD', 'OIL_CRUDE', 'US100', 'J225', 'SOMETHINGNEW'])(
    '%s is never session-filtered',
    epic => expectAroundTheClock(epic),
  );

  it('keeps an execution marker outside US hours on an RTH-only chart', () => {
    const fill: Execution = {
      id: 'f1', dealId: 'f1', epic: 'DE40', size: 1, price: 100, direction: 'BUY', timestamp: ms(NIGHT), action: 'ENTRY',
    };
    const bars = indexSeriesBars([{ time: sec(NIGHT), open: 100, high: 101, low: 99, close: 100 }]);
    expect(buildExecutionMarkers([fill], { ticker: 'DE40', timeframe: '5min', showEth: false, bars })).toHaveLength(1);
  });
});

describe('classification from the broker market details', () => {
  it('applies US sessions to US shares and ETFs (AAPL, SPY, QQQ)', async () => {
    await loadMarketDetails({
      AAPL: US_SHARE,
      SPY: US_SHARE,
      // Extended hours are still a US listing.
      QQQ: { ...US_SHARE, openingHours: weekdayHours('08:00 - 00:00') },
    });
    ['AAPL', 'SPY', 'QQQ'].forEach(expectUsSessions);
  });

  it('identifies a US share from type and currency when no opening hours are given', async () => {
    await loadMarketDetails({ NOHOURS: { type: 'SHARES', currency: 'USD' } });
    expectUsSessions('NOHOURS');
  });

  it('applies US sessions to a share whose spelling the old heuristic took for a pair', async () => {
    await loadMarketDetails({ USDP: US_SHARE });
    expectUsSessions('USDP');
  });

  it('does not apply US sessions to anything else', async () => {
    const others = {
      VOD: UK_SHARE,
      // USD-quoted, but listed in London: closed during the US afternoon.
      VUSD: { type: 'SHARES', currency: 'USD', openingHours: weekdayHours('07:00 - 15:30') },
      // Asian listing quoted in USD.
      SGUSDCO: { type: 'SHARES', currency: 'USD', openingHours: weekdayHours('01:00 - 09:00') },
      SILVER: COMMODITY,
      US500: INDEX('USD'),
      NL25: INDEX('EUR'),
      CHFNOK: FX('NOK'),
      NOTYPE: { currency: 'USD', openingHours: US_SHARE.openingHours },
      NOCCY: { type: 'SHARES', openingHours: US_SHARE.openingHours },
    };
    await loadMarketDetails(others);
    Object.keys(others).forEach(expectAroundTheClock);
  });
});

describe('session shading', () => {
  it('classifies bars for a US chart whatever epic is loaded', () => {
    const times = [sec(PRE), sec(RTH), sec(POST)];
    const plugin = new SessionShadingPlugin('5min', true);
    plugin.attached({
      chart: {
        timeScale: () => ({
          getVisibleLogicalRange: () => ({ from: 0, to: 3 }),
          width: () => 600,
          options: () => ({ barSpacing: 6 }),
          timeToCoordinate: () => 1,
        }),
        applyOptions: () => {},
      },
      series: { data: () => times.map(time => ({ time })) },
      requestUpdate: () => {},
    } as any);

    expect(plugin._getViewData()?.bars.map(b => b.type)).toEqual(['PRE', 'RTH', 'POST']);
  });
});
