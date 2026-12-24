import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render } from '@testing-library/react';
import { ChartHeader } from '../../src/components/ChartHeader';

// jsdom has no layout, so the one-line rule is checked in the stylesheet itself.
const css = readFileSync(resolve(__dirname, '../../src/index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Declarations of every top-level rule whose selector list includes `selector` exactly. */
function declarations(selector: string, source = css): Record<string, string>[] {
  const found: Record<string, string>[] = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = rule.exec(source))) {
    const selectors = m[1].split(',').map(s => s.trim());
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

/** Bodies of `@container chart-card (max-width: Npx) { ... }`, keyed by N. */
function containerBlocks(): Record<number, string> {
  const blocks: Record<number, string> = {};
  const start = /@container\s+chart-card\s*\(max-width:\s*(\d+)px\)\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = start.exec(css))) {
    let depth = 1;
    let i = start.lastIndex;
    for (; i < css.length && depth > 0; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
    }
    blocks[Number(m[1])] = css.slice(start.lastIndex, i - 1);
  }
  return blocks;
}

describe('chart header stays on one line', () => {
  it.each(['.chart-header', '.chart-controls', '.chart-actions', '.trade-controls'])('%s never wraps', (selector) => {
    const rules = declarations(selector);
    expect(rules.length).toBeGreaterThan(0);
    for (const decls of rules) {
      if ('flex-wrap' in decls) expect(decls['flex-wrap']).toBe('nowrap');
    }
    expect(rules.some(d => d['flex-wrap'] === 'nowrap')).toBe(true);
  });

  it('no rule anywhere lets the header or its parts wrap', () => {
    const parts = ['.chart-header', '.chart-controls', '.chart-actions', '.chart-trade', '.trade-controls', '.trade-ticket'];
    for (const block of [css, ...Object.values(containerBlocks())]) {
      for (const part of parts) {
        for (const decls of declarations(part, block)) {
          expect(decls['flex-wrap'] ?? 'nowrap').toBe('nowrap');
        }
      }
    }
  });

  it('keeps header text from breaking onto a second line', () => {
    expect(declarations('.chart-header')[0]['white-space']).toBe('nowrap');
  });

  it('measures each chart card so the header can compact by the chart\'s own width', () => {
    expect(declarations('.chart-card')[0]['container']).toBe('chart-card / inline-size');
  });

  it('is a compact 32px bar of borderless 24px controls', () => {
    expect(declarations('.chart-header')[0].height).toBe('32px');
    const ctl = declarations('.chart-header .custom-select')[0];
    expect(ctl.height).toBe('24px');
    expect(ctl.background).toBe('transparent');
    expect(ctl.border).toBe('1px solid transparent');
    expect(declarations('.chart-header .custom-select.icon-only')[0].width).toBe('24px');
    expect(declarations('.trade-btn').some(d => d.height === '24px')).toBe(true);
  });

  it('only tightens further when the chart is very narrow', () => {
    const blocks = containerBlocks();
    expect(Object.keys(blocks).map(Number).sort((a, b) => b - a)).toEqual([580, 500, 480, 440, 390]);
    // No room for the Indicators button: the gear menu opens its list.
    expect(declarations('.indicator-control > .custom-select', blocks[480])[0].display).toBe('none');
    expect(declarations('.trade-spread', blocks[500])[0].display).toBe('none');
    expect(declarations('.trade-btn', blocks[580])[0]['min-width']).toBe('0');
    expect(declarations('.chart-header .header-divider', blocks[580])[0].display).toBe('none');
    // The symbol and timeframe give up their reserved 64px, or TP / SL slides over the gear.
    expect(declarations('.chart-header .custom-select', blocks[580])[0]['min-width']).toBe('0');
    expect(declarations('.trade-bracket.is-on', blocks[440])[0].overflow).toBe('hidden');
    // Only a set TP / SL is shortened: the "No SL" warning always shows in full.
    expect(declarations('.trade-bracket', blocks[440])).toHaveLength(0);
  });

  it('gives a long size such as 0.0001 its room, so TP / SL stays off the gear', () => {
    const blocks = containerBlocks();
    expect(declarations('.has-long-size .trade-bracket.is-on', blocks[580])[0].overflow).toBe('hidden');
    expect(declarations('.has-long-size .trade-size', blocks[500])[0]['font-size']).toBe('0.68rem');
    expect(declarations('.trade-controls.has-long-size', blocks[440])[0].gap).toBe('2px');
    // The "No SL" warning is made tighter, never cut.
    expect(declarations('.has-long-size .trade-bracket', blocks[440])[0].overflow).toBeUndefined();
  });

  it('never hides the symbol, the timeframe, the prices or the maximize button', () => {
    for (const block of Object.values(containerBlocks())) {
      for (const sel of ['.header-ticker', '.trade-btn-price', '.trade-btn', '.btn-icon', '.chart-header .btn-icon', '.chart-header .custom-select']) {
        for (const decls of declarations(sel, block)) expect(decls.display).not.toBe('none');
      }
    }
  });
});

describe('ChartHeader is compact by default', () => {
  const props = {
    ticker: 'US500', setTicker: vi.fn(), timeframe: '5min' as any, setTimeframe: vi.fn(),
    showEth: false, setShowEth: vi.fn(), showVP: false, setShowVP: vi.fn(),
    isDrawingMode: false, setIsDrawingMode: vi.fn(), drawType: 'ray' as any, setDrawType: vi.fn(),
    groupColor: 'none' as any, onUpdateDrawings: vi.fn(), isMaximized: false, onToggleMaximize: vi.fn(),
  };

  it('has no extra icons, chevrons or Group word, and keeps the symbol tagged', () => {
    const { container } = render(<ChartHeader {...props} tradeControls={<span className="probe" />} />);
    expect(container.querySelectorAll('.header-optional-icon')).toHaveLength(0);
    expect(container.querySelectorAll('.header-chevron')).toHaveLength(0);
    expect(container.querySelector('.header-group-label')).toBeNull();
    expect(container.querySelector('.header-ticker')).toHaveTextContent('US500');
  });

  it('keeps the Group picker named for hover and screen readers', () => {
    const { container } = render(<ChartHeader {...props} />);
    expect(container.querySelector('.group-select')).toHaveAttribute('title', 'Group');
    expect(container.querySelector('.group-select')).toHaveAttribute('aria-label', 'Group: none');
  });

  it('puts the trade buttons between the chart controls and the actions, all in one row', () => {
    const { container } = render(<ChartHeader {...props} tradeControls={<span className="probe" />} />);
    const header = container.querySelector('.chart-header')!;
    expect(Array.from(header.children).map(c => c.className)).toEqual(['chart-controls', 'chart-trade', 'chart-actions']);
    expect(header.querySelector('.chart-trade .probe')).not.toBeNull();
  });
});
