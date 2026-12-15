import { useEffect, useRef } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useSettingsStore } from '../store/useSettingsStore';
import { useTradeStore } from '../store/useTradeStore';

export const SIZE_PRESETS = [1, 2, 5, 10];
/** The executingOperations keys (useTradeStore) that belong to one symbol. */
const SYMBOL_OPERATIONS = ['placeOrder', 'flattenSymbol', 'flattenHalf'];

/**
 * The order size for one symbol: a - / + stepper around a typed value, then the 1, 2, 5, 10
 * presets and Clear (back to 1). Used by the order panel and the chart's size button, which share the size
 * saved for the symbol, so a change in one shows in the other at once.
 *
 * Preset clicks in a row add up: 10, 10, 10 gives 30, and 10 then 5 gives 15.
 * The first click of a run sets the size, so the run starts fresh after the size was typed,
 * stepped or cleared, after an order or flatten on this symbol, and on another chart.
 */
export function SizeEditor({ epic, inputId, autoFocus }: { epic: string; inputId: string; autoFocus?: boolean }) {
  const size = useSettingsStore((s) => (epic ? s.orderSettings[epic]?.tradeSize : undefined)) ?? 1;
  const updateSettings = useSettingsStore((s) => s.updateOrderSettings);
  const save = (tradeSize: number) => { if (epic) updateSettings(epic, { tradeSize }); };
  // Exact keys: a substring test would let US5000 reset US500.
  const isPlacing = useTradeStore((s) => !!epic && SYMBOL_OPERATIONS.some((name) => s.executingOperations?.has(`${name}_${epic}`)));

  const presetRun = useRef<number | null>(null);
  // A new symbol starts a new run.
  useEffect(() => { presetRun.current = null; }, [epic]);
  useEffect(() => { if (isPlacing) presetRun.current = null; }, [isPlacing]);
  const addPreset = (n: number) => {
    const next = presetRun.current !== null && presetRun.current === size ? +(size + n).toFixed(4) : n;
    presetRun.current = next;
    save(next);
  };

  return (
    <>
      <div className="order-stepper">
        <button type="button" aria-label="Decrease size" onClick={() => save(Math.max(0, +(size - 1).toFixed(4)))}><Minus size={14} aria-hidden="true" /></button>
        <input id={inputId} type="number" min={0} value={size} autoFocus={autoFocus} onChange={(e) => save(Number(e.target.value))} />
        <button type="button" aria-label="Increase size" onClick={() => save(+(size + 1).toFixed(4))}><Plus size={14} aria-hidden="true" /></button>
      </div>
      <div className="order-presets" role="group" aria-label="Size presets">
        {SIZE_PRESETS.map((n) => (
          <button key={n} type="button" className={size === n ? 'active' : ''} onClick={() => addPreset(n)}>{n}</button>
        ))}
        <button type="button" className="order-presets-clear" aria-label="Clear size" onClick={() => { presetRun.current = null; save(1); }}>Clear</button>
      </div>
    </>
  );
}
