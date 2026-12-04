/**
 * How many decimals an instrument's prices need, when the broker's market
 * details have not said: from the decimals its prices use, with a floor and a
 * ceiling that depend on their magnitude.
 */

export const DEFAULT_PRECISION = 2;
export const MAX_PRECISION = 8;

/** Decimals actually used by a number, ignoring binary floating-point noise. */
export function countDecimals(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const fixed = Number(value.toPrecision(12)).toFixed(MAX_PRECISION);
  return fixed.replace(/0+$/, '').split('.')[1]?.length ?? 0;
}

/** Precision suggested by a single price; 0 when it says nothing. */
export function precisionOfPrice(price: number): number {
  const size = Math.abs(price);
  if (!Number.isFinite(size) || size === 0) return 0;
  // Prices below 10 (most FX pairs) are quoted in pips: show at least 4 decimals.
  const floor = size < 10 ? 4 : 2;
  // About 8 significant digits at most, so computed or adjusted values do not widen the axis.
  const ceiling = size < 1 ? MAX_PRECISION : Math.max(2, 7 - Math.floor(Math.log10(size)));
  return Math.min(Math.max(countDecimals(price), floor), ceiling);
}

/** A price level chosen by the user: instrument precision, but never rounding away what was typed. */
export function formatLevel(level: number, precision: number): string {
  return level.toFixed(Math.min(MAX_PRECISION, Math.max(precision, countDecimals(level))));
}

/** lightweight-charts series `priceFormat` for a precision. */
export function priceFormatFor(precision: number) {
  return { type: 'price' as const, precision, minMove: Number((10 ** -precision).toFixed(precision)) };
}
