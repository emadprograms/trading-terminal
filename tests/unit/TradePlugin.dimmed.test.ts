import { describe, it, expect, vi } from 'vitest';
import { TradePlugin } from '../../src/lib/TradePlugin';

describe('TradePlugin dimmed lines', () => {
  it('repaints only when the dimmed state changes', () => {
    const plugin = new TradePlugin();
    const requestUpdate = vi.fn();
    plugin.attached({ chart: {} as never, series: {} as never, requestUpdate } as never);
    plugin.setDimmed(true);
    plugin.setDimmed(true);
    expect(plugin._dimmed).toBe(true);
    expect(requestUpdate).toHaveBeenCalledTimes(1);
    plugin.setDimmed(false);
    expect(plugin._dimmed).toBe(false);
    expect(requestUpdate).toHaveBeenCalledTimes(2);
  });
});
