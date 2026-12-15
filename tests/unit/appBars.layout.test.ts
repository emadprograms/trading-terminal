import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// jsdom has no layout, so the bar rules are checked in the stylesheets themselves.
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const css = strip(readFileSync(resolve(__dirname, '../../src/index.css'), 'utf8'));
// AccountHeader keeps its styles in a <style>{`...`}</style> block; take just that CSS.
const accountHeaderSrc = readFileSync(resolve(__dirname, '../../src/components/AccountHeader.tsx'), 'utf8');
const accountHeaderCss = strip(accountHeaderSrc.match(/<style>\{`([\s\S]*?)`\}<\/style>/)?.[1] ?? '');
const alertToastSrc = readFileSync(resolve(__dirname, '../../src/components/AlertToast.tsx'), 'utf8');

/** Declarations of every top-level rule whose selector list includes `selector` exactly. */
function declarations(selector: string, source = css): Record<string, string>[] {
  const found: Record<string, string>[] = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = rule.exec(source))) {
    const selectors = m[1].split(',').map((s) => s.trim());
    if (!selectors.includes(selector)) continue;
    const decls: Record<string, string> = {};
    for (const part of m[2].split(';')) {
      const i = part.indexOf(':');
      if (i > 0) decls[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    found.push(decls);
  }
  return found;
}

const merged = (selector: string, source = css) => Object.assign({}, ...declarations(selector, source));

describe('the bottom bar stays on one line', () => {
  it.each(['.bottom-bar', '.bottom-bar-tabs'])('%s never wraps', (selector) => {
    const rules = declarations(selector);
    expect(rules.length).toBeGreaterThan(0);
    for (const decls of rules) {
      if ('flex-wrap' in decls) expect(decls['flex-wrap']).toBe('nowrap');
    }
    expect(rules.some((d) => d['flex-wrap'] === 'nowrap')).toBe(true);
  });

  it('the account figures never wrap', () => {
    expect(merged('.account-header', accountHeaderCss)['flex-wrap']).toBe('nowrap');
    expect(merged('.metrics', accountHeaderCss)['flex-wrap']).toBe('nowrap');
  });

  it('the charts fill the space between the bars instead of a fixed height', () => {
    const ws = merged('.workspace');
    expect(ws.flex).toBe('1');
    expect(ws['min-height']).toBe('0');
    expect(ws.height).toBeUndefined();
  });

  it('the open panel takes its own space under the charts instead of covering them', () => {
    const panel = merged('.bottom-panel');
    expect(panel.position).not.toBe('absolute');
    expect(panel.position).not.toBe('fixed');
    expect(panel['flex-shrink']).toBe('0');
    expect(declarations('.bottom-drawer')).toHaveLength(0);
    const body = merged('.bottom-panel-body');
    expect(body.flex).toBe('1');
    expect(body['min-height']).toBe('0');
  });

  it('there is no top bar', () => {
    expect(declarations('.terminal-header')).toHaveLength(0);
    expect(declarations('.top-bar-controls')).toHaveLength(0);
  });

  it('the chart layout list and settings menu float over the page beside the left bar', () => {
    expect(merged('.layout-picker-menu').position).toBe('fixed');
    expect(merged('.settings-menu').position).toBe('fixed');
    expect(merged('.left-rail')['justify-content']).toBe('flex-end');
  });

  it('the clock stays centered: both sides of the bottom bar grow equally', () => {
    expect(merged('.bottom-bar-tabs').flex).toBe('1 1 0');
    expect(merged('.bottom-bar-right').flex).toBe('1 1 0');
    expect(merged('.bottom-bar-right')['justify-content']).toBe('flex-end');
    expect(merged('.bottom-bar-center').flex).toBe('0 0 auto');
    expect(declarations('.bottom-bar-clock')).toHaveLength(0);
  });

  it('the account figures use the same type as the bottom tabs, on one line', () => {
    const header = merged('.account-header', accountHeaderCss);
    expect(header['font-size']).toBe(merged('.bottom-tab')['font-size']);
    expect(header['font-family']).toBe('inherit');
    expect(accountHeaderCss).not.toMatch(/JetBrains Mono/);
    expect(merged('.metric', accountHeaderCss)['flex-direction']).toBeUndefined();
  });

  it('the market session name shows on hover beside the dot, inside the bar (a pop-up above it would be clipped)', () => {
    expect(merged('.bottom-bar').overflow).toBe('hidden');
    const hidden = merged('.market-session-label');
    expect(hidden.opacity).toBe('0');
    expect(hidden.right).toBe('100%');
    expect(hidden.top).toBe('50%');
    const shown = merged('.market-session:hover .market-session-label');
    expect(shown.opacity).toBe('1');
  });

  it('the market session dot has a colour for each session and stays still', () => {
    expect(merged('.market-session.session-pre')['--session-color']).toBe('#f5c542');
    expect(merged('.market-session.session-regular')['--session-color']).toBe('var(--accent-green)');
    expect(merged('.market-session.session-post')['--session-color']).toBe('#42a5f5');
    expect(merged('.market-session.session-closed')['--session-color']).toBe('#5f6670');
    expect(merged('.market-session-dot').animation).toBeUndefined();
    expect(declarations('.connection-dot')).toHaveLength(0);
  });

  it('has no left sidebar styles left', () => {
    expect(declarations('.sidebar')).toHaveLength(0);
  });
});

describe('price alert pop-up', () => {
  it('floats over the page, so it never becomes a column of the layout', () => {
    const stack = merged('.alert-toast-stack');
    expect(stack.position).toBe('fixed');
    expect(stack['pointer-events']).toBe('none');
  });

  it('uses only class names the stylesheet defines (the project has no Tailwind)', () => {
    const classNames = Array.from(alertToastSrc.matchAll(/className="([^"]+)"/g)).flatMap((m) => m[1].split(/\s+/));
    expect(classNames.length).toBeGreaterThan(0);
    for (const name of classNames) {
      expect(declarations(`.${name}`).length, `.${name} has no rule in index.css`).toBeGreaterThan(0);
    }
  });
});

describe('right rail', () => {
  it('writes Order and Watchlist down the rail, like the old Order label', () => {
    expect(merged('.right-rail-tab')['writing-mode']).toBe('vertical-rl');
    expect(merged('.right-rail').width).toBe('36px');
  });

  it('keeps the right side from being squeezed by the charts', () => {
    expect(merged('.right-dock')['flex-shrink']).toBe('0');
    expect(merged('.right-rail')['flex-shrink']).toBe('0');
  });
});
