import { describe, it, expect } from 'vitest';
import { marketSession, marketSessionLabel } from './marketSession';

const at = (iso: string) => marketSession(new Date(iso));

describe('marketSession (US hours on New York time)', () => {
  it('reads winter (EST, UTC-5) hours', () => {
    expect(at('2026-12-15T08:59:00Z')).toBe('overnight'); // 3:59
    expect(at('2026-12-15T09:00:00Z')).toBe('pre'); // 4:00
    expect(at('2026-12-15T14:29:00Z')).toBe('pre'); // 9:29
    expect(at('2026-12-15T14:30:00Z')).toBe('regular'); // 9:30
    expect(at('2026-12-15T20:59:00Z')).toBe('regular'); // 15:59
    expect(at('2026-12-15T21:00:00Z')).toBe('post'); // 16:00
    expect(at('2026-12-16T00:59:00Z')).toBe('post'); // 19:59
    expect(at('2026-12-16T01:00:00Z')).toBe('overnight'); // 20:00
  });

  it('follows daylight saving (EDT, UTC-4) in summer', () => {
    expect(at('2026-07-15T13:30:00Z')).toBe('regular'); // 9:30 EDT
    expect(at('2026-07-15T13:29:00Z')).toBe('pre');
    expect(at('2026-07-15T20:00:00Z')).toBe('post'); // 16:00 EDT
    expect(at('2026-07-15T08:00:00Z')).toBe('pre'); // 4:00 EDT
  });

  it('is closed all weekend', () => {
    expect(at('2026-12-19T15:00:00Z')).toBe('closed'); // Saturday 10:00
    expect(at('2026-12-20T15:00:00Z')).toBe('closed'); // Sunday 10:00
  });

  it('is overnight from Sunday 20:00 and ends for the week on Friday 20:00', () => {
    expect(at('2026-12-21T00:59:00Z')).toBe('closed'); // Sunday 19:59
    expect(at('2026-12-21T01:00:00Z')).toBe('overnight'); // Sunday 20:00
    expect(at('2026-12-19T00:59:00Z')).toBe('post'); // Friday 19:59
    expect(at('2026-12-19T01:00:00Z')).toBe('closed'); // Friday 20:00
  });

  it('knows Christmas 2026: early close, closed until Sunday evening', () => {
    expect(at('2026-12-24T07:30:00Z')).toBe('overnight');
    expect(at('2026-12-24T17:59:00Z')).toBe('regular');
    expect(at('2026-12-24T18:00:00Z')).toBe('post'); // 13:00
    expect(at('2026-12-24T22:00:00Z')).toBe('closed'); // 17:00
    expect(at('2026-12-25T02:00:00Z')).toBe('closed'); // the night before the holiday
    expect(at('2026-12-25T15:00:00Z')).toBe('closed');
    expect(at('2026-12-28T01:00:00Z')).toBe('overnight'); // Sunday 20:00
    const label = (iso: string) => marketSessionLabel(new Date(iso));
    expect(label('2026-12-24T15:00:00Z')).toBe('Regular hours, closes early at 1 PM New York time');
    expect(label('2026-12-25T15:00:00Z')).toBe('Market closed: Christmas Day');
    expect(label('2026-12-24T19:00:00Z')).toBe('Post-market');
    expect(label('2026-12-26T15:00:00Z')).toBe('Market closed');
  });

  it('reopens overnight on the evening of a midweek holiday', () => {
    expect(at('2026-11-26T02:00:00Z')).toBe('closed'); // Wednesday evening before Thanksgiving
    expect(at('2026-11-27T02:00:00Z')).toBe('overnight'); // Thanksgiving evening
  });
});
