import { useSettingsStore } from '../store/useSettingsStore';

/** "Risk $50.00 · Reward $100.00 · RR 2.0" (reward and RR only with a take profit). */
export function riskSummary(r: { risk: number; reward: number; rr: number }): string {
  const parts = [`Risk $${r.risk.toFixed(2)}`];
  if (r.reward > 0) parts.push(`Reward $${r.reward.toFixed(2)}`, `RR ${r.rr.toFixed(1)}`);
  return parts.join(' · ');
}

/**
 * The dollar risk per trade (shared by every symbol) and the shares it gives on this chart.
 * Shown in place of the size controls while sizing by dollar risk is on (Settings > Orders).
 */
export function RiskSizeField({ inputId, size, minSize = 1 }: { inputId: string; size: number; minSize?: number }) {
  const riskDollars = useSettingsStore((s) => s.sizingRules?.riskDollars ?? 0);
  const update = useSettingsStore((s) => s.updateSizingRules);
  return (
    <>
      <label htmlFor={inputId}>Risk per trade ($)</label>
      <input
        id={inputId}
        type="number"
        min={0}
        step={5}
        value={riskDollars > 0 ? riskDollars : ''}
        placeholder="Set a dollar risk"
        onChange={(e) => update({ riskDollars: Math.max(0, Number(e.target.value) || 0) })}
      />
      <small className="order-hint" data-testid="risk-size-shares">
        {size > 0
          ? `= ${size} ${minSize === 1 ? 'shares' : 'units'} at this stop`
          : `Needs a stop loss and a risk of at least ${minSize === 1 ? 'one share' : `the smallest size, ${minSize}`}`}
      </small>
    </>
  );
}
