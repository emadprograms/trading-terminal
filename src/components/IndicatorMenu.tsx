import React, { useEffect, useRef, useState } from 'react';
import { ChartSpline } from 'lucide-react';
import { INDICATORS, MAX_LENGTH, MIN_LENGTH } from '../lib/chartIndicators';
import { useIndicatorChoices } from '../hooks/chart/useChartIndicators';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

function LengthField({ name, value, onSave }: { name: string; value: number; onSave: (length: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const save = () => {
    const next = Number(text);
    if (text.trim() === '' || !Number.isFinite(next)) setText(String(value));
    else {
      onSave(next);
      setText(String(Math.min(MAX_LENGTH, Math.max(MIN_LENGTH, Math.round(next)))));
    }
  };
  return (
    <input
      className="indicator-length"
      type="number"
      min={MIN_LENGTH}
      max={MAX_LENGTH}
      aria-label={`${name} length in candles`}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') save(); }}
    />
  );
}

/** The indicators of one chart. Stays open, so several can be switched at once. */
export function IndicatorMenu({ chartId, isOpen, setIsOpen }: { chartId: string; isOpen: boolean; setIsOpen: (open: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const choices = useIndicatorChoices(chartId);
  const setIndicator = useWorkspaceStore((s) => s.setIndicator);
  const count = INDICATORS.filter(({ key }) => choices[key].on).length;

  useEffect(() => {
    if (!isOpen) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setIsOpen(false); };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [isOpen, setIsOpen]);

  return (
    <div className="custom-dropdown-container indicator-control" ref={ref}>
      <div
        className={`custom-select icon-only ${isOpen ? 'active' : ''} ${count ? 'has-indicators' : ''}`}
        role="button"
        aria-label="Indicators"
        aria-expanded={isOpen}
        title={count ? `Indicators (${count} on)` : 'Indicators'}
        onClick={() => setIsOpen(!isOpen)}
      >
        <ChartSpline size={15} />
      </div>
      {isOpen && (
        <div className="dropdown-menu indicator-menu" role="group" aria-label="Indicators on this chart">
          <div className="dropdown-section-label">Indicators on this chart</div>
          <div className="dropdown-items">
            {INDICATORS.map(({ key, name, hint, length: standard }) => {
              const { on, length } = choices[key];
              const label = standard ? `${name} ${length}` : name;
              return (
                <div key={key} className={`dropdown-item ${on ? 'active' : ''}`} title={hint}>
                  <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={() => setIndicator(chartId, key, { on: !on })}>
                    <span className={`switch-track ${on ? 'active' : ''}`} style={{ zoom: 0.8 }}><span className="switch-thumb" /></span>
                    <span>{name}</span>
                  </button>
                  {standard && <LengthField name={label} value={length} onSave={(next) => setIndicator(chartId, key, { length: next })} />}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
