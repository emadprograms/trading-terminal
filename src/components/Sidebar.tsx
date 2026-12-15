import React from 'react';
import { Activity } from 'lucide-react';

// Watchlist, order history, alerts and the trade log live in the bottom bar (BottomBar.tsx).
// The left dock keeps the logo and the chart layout picker.

interface SidebarProps {
  dbStatus: string;
  isDbLoaded: boolean;
  handleFileUpload: (e: React.ChangeEvent<HTMLInputElement>) => void;
  layoutMode: string;
  setLayoutMode: (mode: string) => void;
}

const LAYOUTS = [
  { id: '1', class: 'l1' },
  { id: '2v', class: 'l2v' },
  { id: '2h', class: 'l2h' },
  { id: '3', class: 'l3' },
  { id: '3b', class: 'l3b' },
  { id: '3l', class: 'l3l' },
  { id: '3r', class: 'l3r' },
  { id: '3h', class: 'l3h' },
  { id: '3v', class: 'l3v' },
  { id: '4', class: 'l4' }
];

export const Sidebar: React.FC<SidebarProps> = ({ layoutMode, setLayoutMode }) => {
  return (
    <aside className="sidebar">
      <div className="logo" title="Trading Terminal">
        <Activity size={24} color="var(--accent-green)" />
      </div>

      <div style={{ flex: 1 }}></div>

      <div className="layout-selector" style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '0 4px', marginBottom: 'auto', alignItems: 'center' }}>
        {LAYOUTS.map(l => (
          <div 
            key={l.id} 
            className={`layout-icon ${l.class} ${layoutMode === l.id ? 'active' : ''}`}
            onClick={() => setLayoutMode(l.id)}
            title={`Layout ${l.id.toUpperCase()}`}
          >
            {l.id === '1' && <div />}
            {l.id === '2v' && <><div/><div/></>}
            {l.id === '2h' && <><div/><div/></>}
            {l.id.startsWith('3') && <><div/><div/><div/></>}
            {l.id === '4' && <><div/><div/><div/><div/></>}
          </div>
        ))}
      </div>
    </aside>
  );
};
