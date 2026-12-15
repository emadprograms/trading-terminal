import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';

/** Chart grid layouts. Titles ("Layout 2V" and so on) are kept stable: tests find the choices by them. */
export const LAYOUTS = [
  { id: '1', class: 'l1' },
  { id: '2v', class: 'l2v' },
  { id: '2h', class: 'l2h' },
  { id: '3', class: 'l3' },
  { id: '3b', class: 'l3b' },
  { id: '3l', class: 'l3l' },
  { id: '3r', class: 'l3r' },
  { id: '3h', class: 'l3h' },
  { id: '3v', class: 'l3v' },
  { id: '4', class: 'l4' },
];

const cellCount = (id: string) => (id === '1' ? 1 : id.startsWith('2') ? 2 : id.startsWith('3') ? 3 : 4);

const LayoutIcon: React.FC<{ id: string; active?: boolean }> = ({ id, active }) => {
  const layout = LAYOUTS.find((l) => l.id === id);
  return (
    <span className={`layout-icon ${layout?.class ?? ''} ${active ? 'active' : ''}`} aria-hidden="true">
      {Array.from({ length: cellCount(id) }).map((_, i) => (
        <span key={i} />
      ))}
    </span>
  );
};

interface ChartLayoutPickerProps {
  layoutMode: string;
  setLayoutMode: (mode: string) => void;
}

/**
 * Chart layout choice in the top bar: one button showing the current grid, which opens the list
 * of layouts. Replaces the old left sidebar, so the charts get that width back.
 */
export const ChartLayoutPicker: React.FC<ChartLayoutPickerProps> = ({ layoutMode, setLayoutMode }) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // The top bar clips anything taller than itself (overflow: hidden, and its backdrop-filter
  // traps position: fixed), so the list is rendered on <body> and placed under the button.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = buttonRef.current?.getBoundingClientRect();
      if (r) setPos({ top: r.bottom + 6, right: Math.max(4, window.innerWidth - r.right) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="layout-picker" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        className={`layout-picker-button ${open ? 'open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="Chart layout"
        aria-label="Chart layout"
        aria-haspopup="true"
        aria-expanded={open}
      >
        <LayoutIcon id={layoutMode} active />
        <ChevronDown size={12} />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            className="layout-selector layout-picker-menu"
            role="menu"
            aria-label="Chart layouts"
            style={pos ? { top: pos.top, right: pos.right } : undefined}
          >
            {LAYOUTS.map((l) => (
              <button
                key={l.id}
                type="button"
                role="menuitemradio"
                aria-checked={layoutMode === l.id}
                className={`layout-choice ${l.class} ${layoutMode === l.id ? 'active' : ''}`}
                title={`Layout ${l.id.toUpperCase()}`}
                onClick={() => {
                  setLayoutMode(l.id);
                  setOpen(false);
                }}
              >
                <LayoutIcon id={l.id} active={layoutMode === l.id} />
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
};
