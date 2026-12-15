import { describe, it, expect } from 'vitest';
import { marketSession } from './marketSession';

const at = (iso: string) => marketSession(new Date(iso));

describe('marketSession (US hours on New York time)', () => {
  it('reads winter (EST, UTC-5) hours', () => {
    expect(at('2026-12-15T08:59:00Z')).toBe('closed'); // 3:59
    expect(at('2026-12-15T09:00:00Z')).toBe('pre'); // 4:00
    expect(at('2026-12-15T14:29:00Z')).toBe('pre'); // 9:29
    expect(at('2026-12-15T14:30:00Z')).toBe('regular'); // 9:30
    expect(at('2026-12-15T20:59:00Z')).toBe('regular'); // 15:59
    expect(at('2026-12-15T21:00:00Z')).toBe('post'); // 16:00
    expect(at('2026-12-16T00:59:00Z')).toBe('post'); // 19:59
    expect(at('2026-12-16T01:00:00Z')).toBe('closed'); // 20:00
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
});
