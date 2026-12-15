import { describe, it, expect } from 'vitest';
import type { Coordinate, Time } from 'lightweight-charts';
import { buildShadingSpans, isLightBackground } from '../../src/lib/SessionShading';

type Kind = 'PRE' | 'RTH' | 'POST' | 'OTHER';
const bars = (types: Kind[], spacing = 10) =>
  types.map((type, i) => ({ time: i as Time, x: (i * spacing + 5) as Coordinate, type }));

describe('buildShadingSpans', () => {
  it('merges consecutive bars of one session into a single span (no per-bar blocks)', () => {
    const spans = buildShadingSpans(bars(['PRE', 'PRE', 'PRE', 'RTH', 'RTH']), 10);
    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({ type: 'PRE', left: 0, right: 30, fadeRight: true, blendRight: false });
  });

  it('never shades regular hours', () => {
    expect(buildShadingSpans(bars(['RTH', 'RTH']), 10)).toEqual([]);
  });

  it('crossfades between two shaded sessions that touch', () => {
    const spans = buildShadingSpans(bars(['OTHER', 'OTHER', 'PRE', 'PRE']), 10);
    expect(spans.map(s => s.type)).toEqual(['OTHER', 'PRE']);
    expect(spans[0]).toMatchObject({ fadeRight: true, blendRight: true });
    expect(spans[1]).toMatchObject({ fadeLeft: true, blendLeft: true });
  });

  it('does not fade an edge where the session carries on past the visible range', () => {
    const [span] = buildShadingSpans(bars(['POST', 'POST']), 10, 'POST', 'POST');
    expect(span).toMatchObject({ fadeLeft: false, fadeRight: false });
  });

  it('fades the edge next to regular hours just off screen', () => {
    const [span] = buildShadingSpans(bars(['POST', 'POST']), 10, 'RTH', 'OTHER');
    expect(span).toMatchObject({ fadeLeft: true, blendLeft: false, fadeRight: true, blendRight: true });
  });
});

describe('isLightBackground', () => {
  it('treats the light theme background as light', () => {
    expect(isLightBackground('#cccccc')).toBe(true);
    expect(isLightBackground('#fff')).toBe(true);
    expect(isLightBackground('rgb(204, 204, 204)')).toBe(true);
  });
  it('treats dark, transparent or unknown backgrounds as dark', () => {
    expect(isLightBackground('transparent')).toBe(false);
    expect(isLightBackground('#131722')).toBe(false);
    expect(isLightBackground('rgba(255, 255, 255, 0)')).toBe(false);
    expect(isLightBackground(undefined)).toBe(false);
  });
});
