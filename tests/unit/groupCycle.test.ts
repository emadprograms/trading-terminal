import { describe, it, expect } from 'vitest';
import { nextGroupColor, GROUP_CYCLE } from '../../src/types';

describe('nextGroupColor', () => {
  it('goes none, red, blue, green, yellow, then back to none', () => {
    expect(nextGroupColor('none')).toBe('red');
    expect(nextGroupColor('red')).toBe('blue');
    expect(nextGroupColor('blue')).toBe('green');
    expect(nextGroupColor('green')).toBe('yellow');
    expect(nextGroupColor('yellow')).toBe('none');
  });

  it('comes back to the start after a full round', () => {
    let c = GROUP_CYCLE[0];
    for (let i = 0; i < GROUP_CYCLE.length; i++) c = nextGroupColor(c);
    expect(c).toBe('none');
  });
});
