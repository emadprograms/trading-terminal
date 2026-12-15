import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { Clock } from './Clock';

describe('Clock', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('uses the app font, bold, with even-width digits', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T15:00:00Z')); // 10:00 New York, away from the open
    render(<Clock />);
    const clock = screen.getByTestId('clock');
    expect(clock.style.fontFamily).toBe('inherit');
    expect(clock.style.fontVariantNumeric).toBe('tabular-nums');
    expect(clock.style.fontWeight).toBe('600');
  });

  it('is bolder still in the last minutes before the open', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T14:27:00Z')); // 9:27 New York
    render(<Clock />);
    expect(screen.getByTestId('clock').style.fontWeight).toBe('700');
  });
});
