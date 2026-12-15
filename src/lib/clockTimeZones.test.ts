import { describe, it, expect } from 'vitest';
import { CLOCK_TIME_ZONES, LOCAL_TIME_ZONE, normalizeClockTimeZone, resolveClockTimeZone } from './clockTimeZones';

describe('clock time zones', () => {
  it('every listed zone except the computer one is a real IANA zone', () => {
    for (const z of CLOCK_TIME_ZONES) {
      if (z.value === LOCAL_TIME_ZONE) continue;
      expect(() => new Intl.DateTimeFormat('en-US', { timeZone: z.value })).not.toThrow();
      expect(z.tag).not.toBe('');
    }
  });

  it('falls back to Bahrain for an unknown saved choice', () => {
    expect(normalizeClockTimeZone('Mars/Olympus')).toBe('Asia/Bahrain');
    expect(normalizeClockTimeZone(undefined)).toBe('Asia/Bahrain');
    expect(normalizeClockTimeZone('Europe/London')).toBe('Europe/London');
  });

  it("follows the computer's own time zone for the local choice", () => {
    const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const { timeZone, tag } = resolveClockTimeZone(LOCAL_TIME_ZONE);
    expect(timeZone).toBe(own);
    expect(tag.length).toBeGreaterThan(0);
  });
});
