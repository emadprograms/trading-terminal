import React, { useEffect, useRef, useState } from 'react';
import { useSettingsStore } from '../store/useSettingsStore';
import { useTradeStore } from '../store/useTradeStore';
import { useDailyLossStore } from '../store/dailyLossGuard';
import { formatPnl } from '../lib/accountMetrics';

/**
 * Settings > Orders > Daily loss limit. The amount is saved when the field is left (or on Enter),
 * not on every key: typing "500" must not set a $5 limit on the way.
 */
export const DailyLossSetting: React.FC = () => {
  const saved = useSettingsStore((s) => s.sizingRules?.dailyLossLimit ?? 0);
  const update = useSettingsStore((s) => s.updateSizingRules);
  const today = useDailyLossStore((s) => s.today);
  const historyRead = useTradeStore((s) => s.recentHistoryReadAt !== null);
  const [text, setText] = useState(saved > 0 ? String(saved) : '');
  useEffect(() => setText(saved > 0 ? String(saved) : ''), [saved]);

  const save = () => {
    const amount = Number(text);
    const next = Number.isFinite(amount) && amount > 0 ? amount : 0;
    setText(next > 0 ? String(next) : '');
    if (next !== saved) update({ dailyLossLimit: next });
  };

  // Clicking outside closes the menu before the field loses focus: save then too.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => () => saveRef.current(), []);

  const missing: string[] = [];
  if (!historyRead) missing.push("today's closed trades are not read yet");
  if (today?.unknownCloses) missing.push(`${today.unknownCloses} close(s) with an unknown entry are not counted`);
  if (today?.unpricedPositions) missing.push(`${today.unpricedPositions} open position(s) have no price yet`);

  return (
    <div className="settings-group" role="group" aria-labelledby="settings-daily-loss">
      <span className="settings-group-title" id="settings-daily-loss">Daily loss limit</span>
      <label className="settings-field">
        <span>Stop new orders after losing ($)</span>
        <input
          type="number"
          min={0}
          step={50}
          value={text}
          placeholder="No limit"
          onChange={(e) => setText(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => { if (e.key === 'Enter') save(); }}
        />
      </label>
      {saved > 0 && today && (
        <p className="settings-note" data-testid="daily-loss-today">
          Today: {formatPnl(today.total, 'USD')} (closed {formatPnl(today.realized, 'USD')}, open {formatPnl(today.open, 'USD')}).
          {today.blocked ? ' New orders are blocked.' : ''}
          {missing.length ? ` Not complete: ${missing.join('; ')}.` : ''}
        </p>
      )}
      <p className="settings-note">
        Counts today's closed trades plus your open positions, on DEMO and LIVE. The spread is already in those results; overnight fees are not. At the limit new orders
        are refused until midnight New York time, even if the loss shrinks again. Closing always works. Raising the limit lifts the block.
      </p>
    </div>
  );
};
