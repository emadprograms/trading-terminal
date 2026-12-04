import { http, HttpResponse } from 'msw';
import { expect, vi } from 'vitest';
import { server } from '../setup';
import { useSessionStore } from '../../src/store/useSessionStore';
import { useInstrumentStore } from '../../src/store/useInstrumentStore';
import type { InstrumentDetails } from '../../src/lib/instrumentClass';

export { COMMODITY, FX, INDEX, UK_SHARE, US_SHARE, weekdayHours } from './instruments';

/**
 * Market details as Capital.com documents them for
 * `GET /api/v1/markets?epics=...` (`marketDetails[].instrument`), served through
 * MSW and loaded the way the app loads them.
 */
export function marketDetailsHandler(instruments: Record<string, InstrumentDetails>) {
  return http.get('*/api/market/v1/markets', ({ request }) => {
    const epics = (new URL(request.url).searchParams.get('epics') ?? '').split(',');
    return HttpResponse.json({
      marketDetails: epics
        .filter(epic => instruments[epic])
        .map(epic => ({
          instrument: { epic, ...instruments[epic] },
          snapshot: { decimalPlacesFactor: 2 },
        })),
    });
  });
}

export function authenticate() {
  useSessionStore.getState().setSession({ cst: 'c', securityToken: 't', environment: 'DEMO', accountId: 'A' });
}

/**
 * Loads market details for `instruments` through the real store and API client.
 * Epics are only requested once per test file, so use fresh epics per test.
 */
export async function loadMarketDetails(instruments: Record<string, InstrumentDetails>) {
  server.use(marketDetailsHandler(instruments));
  authenticate();
  useInstrumentStore.getState().requestDetails(Object.keys(instruments));
  await vi.waitFor(() => {
    const { declared } = useInstrumentStore.getState();
    for (const epic of Object.keys(instruments)) expect(declared[epic]).toBeDefined();
  });
}
