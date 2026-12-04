import { useInstrumentDetailsStore } from '../../src/store/useInstrumentDetailsStore';
import type { InstrumentDetails } from '../../src/lib/instrumentClass';

/** `instrument` fields of Capital.com's market details, as the app keeps them. */

/** Opening hours with the same intervals Monday to Friday, in UTC. */
export const weekdayHours = (...intervals: string[]) => ({
  mon: intervals, tue: intervals, wed: intervals, thu: intervals, fri: intervals, sat: [], sun: [],
  zone: 'UTC',
});

export const US_SHARE: InstrumentDetails = { type: 'SHARES', currency: 'USD', openingHours: weekdayHours('13:30 - 20:00') };
export const UK_SHARE: InstrumentDetails = { type: 'SHARES', currency: 'GBP', openingHours: weekdayHours('07:00 - 15:30') };
export const FX = (currency: string): InstrumentDetails => ({
  type: 'CURRENCIES', currency, openingHours: weekdayHours('00:00 - 21:00', '21:05 - 00:00'),
});
export const COMMODITY: InstrumentDetails = {
  type: 'COMMODITIES', currency: 'USD', openingHours: weekdayHours('00:00 - 21:00', '22:00 - 00:00'),
};
export const INDEX = (currency: string): InstrumentDetails => ({
  type: 'INDICES', currency, openingHours: weekdayHours('00:00 - 21:00', '22:00 - 00:00'),
});

/** Marks epics as already identified US shares, as after their market details arrived. */
export function seedUsShares(...epics: string[]) {
  useInstrumentDetailsStore.setState(state => ({
    details: { ...state.details, ...Object.fromEntries(epics.map(epic => [epic, US_SHARE])) },
  }));
}
