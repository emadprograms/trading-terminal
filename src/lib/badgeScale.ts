/**
 * Size of the order / SL / TP badges for a chart of a given size.
 *
 * A large chart keeps the full-size badge (scale 1). A smaller chart gets a proportionally smaller
 * badge. Once the text would become too small to read, the badge drops its text and shows only a
 * small coloured marker on the line (blue/red = order or position, yellow/orange = SL, green = TP).
 */

/** Chart size (px) at and above which badges are drawn at full size. */
export const BADGE_FULL_SIZE_WIDTH = 700;
export const BADGE_FULL_SIZE_HEIGHT = 500;

/** Below this scale the text no longer fits, so the badge becomes a small marker. */
export const BADGE_MIN_TEXT_SCALE = 0.65;

export interface BadgeScale {
  /** Multiplier applied to the badge's sizes (1 = full size). */
  scale: number;
  /** True when the chart is too small for text: show only a small marker. */
  compact: boolean;
  /** Not the selected chart: the markers are also drawn faint. */
  dimmed?: boolean;
  /** Marker only (no text), but the chart has room: draw it larger, scaled with the chart. */
  largeMarker?: boolean;
}

export const FULL_SIZE_BADGE: BadgeScale = { scale: 1, compact: false };

export function getBadgeScale(width: number, height: number): BadgeScale {
  // Not measured yet (or not laid out): keep the current full-size badge.
  if (!(width > 0) || !(height > 0)) return FULL_SIZE_BADGE;
  const scale = Math.min(1, width / BADGE_FULL_SIZE_WIDTH, height / BADGE_FULL_SIZE_HEIGHT);
  if (scale < BADGE_MIN_TEXT_SCALE) return { scale: BADGE_MIN_TEXT_SCALE, compact: true };
  return { scale: Math.round(scale * 100) / 100, compact: false };
}
