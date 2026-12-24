import React, { useEffect, useRef, useState } from 'react';
import { useBreakevenStatus } from '../hooks/useBreakevenServer';
import { useSessionStore } from '../store/useSessionStore';
import { DEFAULT_BREAKEVEN_AT_R, useSettingsStore } from '../store/useSettingsStore';

/**
 * Settings > Orders > Move the stop to breakeven by itself. The profit is saved when the field is
 * left (or on Enter), not on every key: typing "1.5" must not act at 1 on the way.
 */
export const AutoBreakevenSetting: React.FC = () => {
  const on = useSettingsStore((s) => !!s.bracketDefaults?.autoBreakeven);
  const saved = useSettingsStore((s) => s.bracketDefaults?.breakevenAtR ?? DEFAULT_BREAKEVEN_AT_R);
  const update = useSettingsStore((s) => s.updateBracketDefaults);
  const isDemo = useSessionStore((s) => s.environment === 'DEMO');
  const problem = useBreakevenStatus((s) => s.problem);
  const serverOn = useBreakevenStatus((s) => s.serverOn);
  const warning = !isDemo || serverOn === null ? null
    : on && !serverOn ? 'The server on your Mac does not have this setting yet, so nothing is moved on DEMO.'
    : !on && serverOn ? 'It is on in the setup saved on your Mac, so stops are being moved on DEMO. Reload this page to see and change it.'
    : on && problem ? `Not working now: ${problem}.` : null;
  const [text, setText] = useState(String(saved));
  useEffect(() => setText(String(saved)), [saved]);

  const save = () => {
    const typed = Number(text);
    const next = Number.isFinite(typed) && typed > 0 ? typed : saved;
    setText(String(next));
    if (next !== saved) update({ breakevenAtR: next });
  };
  // Clicking outside closes the menu before the field loses focus: save then too.
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => () => saveRef.current(), []);

  return (
    <div className="settings-group" role="group" aria-labelledby="settings-auto-breakeven">
      <span className="settings-group-title" id="settings-auto-breakeven">Automatic breakeven</span>
      <div className="settings-seg" role="radiogroup" aria-labelledby="settings-auto-breakeven">
        <button type="button" role="radio" aria-checked={!on} className={!on ? 'active' : ''} onClick={() => update({ autoBreakeven: false })}>Off</button>
        <button type="button" role="radio" aria-checked={on} className={on ? 'active' : ''} onClick={() => update({ autoBreakeven: true })}>On</button>
      </div>
      {on && (
        <label className="settings-field">
          <span>Move the stop after a profit of (x the risk)</span>
          <input type="number" min={0.1} step={0.5} value={text} onChange={(e) => setText(e.target.value)}
            onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
        </label>
      )}
      <p className="settings-note">
        {on
          ? 'Once a trade is up this many times the risk of its first stop, the stop goes to your entry price, once per trade. It covers every open position with a stop, but not trailing stops. On DEMO the server on your Mac does it, also with this page closed. On LIVE it works only while this page is open.'
          : 'The stop stays where it is until you press Alt+B or drag it.'}
      </p>
      {warning && <p className="settings-note" role="alert" style={{ color: 'var(--accent-red)' }}>{warning}</p>}
    </div>
  );
};
