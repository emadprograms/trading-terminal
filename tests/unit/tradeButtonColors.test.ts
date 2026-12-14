import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// jsdom can't compute :hover styles, so the colours are checked in the stylesheet itself.
const css = readFileSync(resolve(__dirname, '../../src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Merged declarations of every top-level rule whose selector list includes `selector`. */
function rule(selector: string): Record<string, string> {
  const decls: Record<string, string> = {};
  const re = /([^{}@]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(css))) {
    if (!m[1].split(',').map(s => s.trim()).includes(selector)) continue;
    for (const part of m[2].split(';')) {
      const i = part.indexOf(':');
      if (i > 0) decls[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
  }
  return decls;
}

const vars = rule('.trade-btn');
const resolveVar = (value: string) => value.replace(/var\((--[\w-]+)\)/, (_, name) => vars[name] ?? `missing ${name}`);

/** [r, g, b] for a #rrggbb colour; throws for anything see-through. */
function rgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`expected a solid #rrggbb colour, got ${hex}`);
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}
const brightness = ([r, g, b]: number[]) => 0.299 * r + 0.587 * g + 0.114 * b;

describe.each(['sell', 'buy'] as const)('%s price button', (side) => {
  const rest = rule(`.trade-btn.${side}`);
  const hover = rule(`.trade-btn.${side}:hover:not(:disabled)`);
  const restBg = rgb(resolveVar(rest.background));
  const hoverBg = rgb(resolveVar(hover.background));

  it('has a solid fill at rest, not a near-transparent one', () => {
    expect(() => rgb(resolveVar(rest.background))).not.toThrow();
    expect(brightness(restBg)).toBeGreaterThan(40);
  });

  it(`is ${side === 'sell' ? 'red' : 'green'} at rest`, () => {
    const channel = side === 'sell' ? restBg[0] : restBg[1];
    expect(channel).toBe(Math.max(...restBg));
  });

  it('is dull at rest and clearly brighter on hover', () => {
    expect(brightness(hoverBg)).toBeGreaterThan(brightness(restBg) * 1.5);
  });

  it(`is the bright ${side} colour on hover`, () => {
    expect(resolveVar(hover.background)).toBe(side === 'sell' ? '#f23645' : '#22ab94');
    expect(resolveVar(hover['border-color'])).toBe(resolveVar(hover.background));
  });

  it('also lights up when reached with the keyboard', () => {
    expect(rule(`.trade-btn.${side}:focus-visible`).background).toBe(hover.background);
  });

  it('shows a visible border at rest', () => {
    expect(() => rgb(resolveVar(rest['border-color']))).not.toThrow();
  });
});

it('still dims a button while an order for that symbol is running', () => {
  expect(rule('.trade-btn:disabled').opacity).toBe('0.55');
});
