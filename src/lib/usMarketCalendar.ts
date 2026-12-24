/**
 * US stock market holidays and early closes, worked out from the exchange's rules, so no list has
 * to be updated each year. Checked against the NYSE calendar for 2026, 2027 and 2028.
 * One-off closures (a national day of mourning, a storm) are announced days ahead and are not known.
 */

export interface MarketDay {
  kind: 'holiday' | 'early';
  /** e.g. "Christmas Day"; for an early close, what it comes before or after. */
  name: string;
}

/** Early closes end regular hours at 13:00 and after-hours at 17:00 New York time. */
export const EARLY_CLOSE_MINUTES = 13 * 60;
export const EARLY_LATE_SESSION_END_MINUTES = 17 * 60;

const DAY_MS = 86_400_000;
/** Days since 1970-01-01 of a calendar date (month 1-12). */
export const dayNumber = (year: number, month: number, day: number): number => Date.UTC(year, month - 1, day) / DAY_MS;
/** 0 Sunday to 6 Saturday. */
export const weekdayOf = (n: number): number => (((n + 4) % 7) + 7) % 7;

const nthWeekday = (year: number, month: number, weekday: number, nth: number): number => {
  const first = dayNumber(year, month, 1);
  return first + ((weekday - weekdayOf(first) + 7) % 7) + (nth - 1) * 7;
};
const lastMonday = (year: number, month: number): number => {
  const last = dayNumber(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, 1) - 1;
  return last - ((weekdayOf(last) + 6) % 7);
};
/** Easter Sunday (Gregorian, Meeus/Jones/Butcher). */
const easter = (y: number): number => {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return dayNumber(y, Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1);
};
/** Saturday holidays are observed on Friday, Sunday ones on Monday. */
const observed = (n: number): number => (weekdayOf(n) === 6 ? n - 1 : weekdayOf(n) === 0 ? n + 1 : n);

function buildYear(year: number): Map<number, MarketDay> {
  const days = new Map<number, MarketDay>();
  const holiday = (n: number, name: string) => days.set(n, { kind: 'holiday', name });
  const early = (n: number, name: string) => {
    const weekday = weekdayOf(n);
    if (weekday !== 0 && weekday !== 6 && !days.has(n)) days.set(n, { kind: 'early', name });
  };

  const newYear = dayNumber(year, 1, 1);
  // On a Saturday it is not moved to Friday: that would fall in the old year.
  if (weekdayOf(newYear) !== 6) holiday(observed(newYear), "New Year's Day");
  holiday(nthWeekday(year, 1, 1, 3), 'Martin Luther King Jr. Day');
  holiday(nthWeekday(year, 2, 1, 3), "Washington's Birthday");
  holiday(easter(year) - 2, 'Good Friday');
  holiday(lastMonday(year, 5), 'Memorial Day');
  if (year >= 2022) holiday(observed(dayNumber(year, 6, 19)), 'Juneteenth');
  const july4 = dayNumber(year, 7, 4);
  holiday(observed(july4), 'Independence Day');
  holiday(nthWeekday(year, 9, 1, 1), 'Labor Day');
  const thanksgiving = nthWeekday(year, 11, 4, 4);
  holiday(thanksgiving, 'Thanksgiving');
  const christmas = dayNumber(year, 12, 25);
  holiday(observed(christmas), 'Christmas Day');

  const isWorkday = (n: number) => weekdayOf(n) !== 0 && weekdayOf(n) !== 6;
  if (isWorkday(july4)) early(july4 - 1, 'the day before Independence Day');
  early(thanksgiving + 1, 'the day after Thanksgiving');
  if (isWorkday(christmas)) early(christmas - 1, 'Christmas Eve');
  return days;
}

const years = new Map<number, Map<number, MarketDay>>();

/** What is special about a New York calendar day (as a dayNumber), if anything. */
export function marketDay(n: number): MarketDay | undefined {
  const year = new Date(n * DAY_MS).getUTCFullYear();
  let days = years.get(year);
  if (!days) years.set(year, (days = buildYear(year)));
  return days.get(n);
}

/** A weekday on which the exchanges open. */
export const isTradingDay = (n: number): boolean =>
  weekdayOf(n) !== 0 && weekdayOf(n) !== 6 && marketDay(n)?.kind !== 'holiday';
