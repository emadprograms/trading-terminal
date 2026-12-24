import React, { useState, useEffect } from 'react';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { resolveClockTimeZone } from '../lib/clockTimeZones';
import { marketSession } from '../lib/marketSession';

export const Clock: React.FC = () => {
  const [time, setTime] = useState(new Date());
  // Chosen in Settings > Appearance > Bottom bar. Bahrain unless changed.
  const clockTimeZone = useWorkspaceStore((state) => state.clockTimeZone);
  const { timeZone, tag } = resolveClockTimeZone(clockTimeZone, time);

  useEffect(() => {
    const timer = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const timeString = time.toLocaleTimeString('en-US', {
    timeZone,
    hour12: true,
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit'
  });

  // Calculate US Eastern Time for market open
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
  });
  
  const nyTimeStr = formatter.format(time);
  const timeParts = nyTimeStr.split(':');
  let nyHour = parseInt(timeParts[0], 10);
  const nyMinute = parseInt(timeParts[1]?.substring(0, 2), 10);

  let borderStyle = '1px solid transparent';
  let boxShadow = 'none';
  let color = 'var(--text-secondary)';

  // US Market opens at 9:30 AM EST, on trading days only
  const beforeOpen = marketSession(time) === 'pre';
  if (nyHour === 9 && beforeOpen) {
    if (nyMinute >= 25 && nyMinute < 29) {
      borderStyle = '1px solid rgba(239, 83, 80, 0.5)';
      boxShadow = '0 0 8px rgba(239, 83, 80, 0.3)';
      color = 'var(--text-primary)';
    } else if (nyMinute === 29) {
      borderStyle = '1px solid #ef5350';
      boxShadow = '0 0 12px rgba(239, 83, 80, 0.8)';
      color = '#ef5350';
    }
  }

  return (
    <div className="clock" data-testid="clock" style={{ 
      // The app's own sans-serif, like the tabs and account figures, with even-width digits
      // so the time doesn't jitter as the seconds change.
      fontSize: '0.85rem',
      fontFamily: 'inherit',
      fontVariantNumeric: 'tabular-nums',
      letterSpacing: '0.02em',
      color,
      padding: '1px 8px',
      whiteSpace: 'nowrap',
      display: 'flex',
      alignItems: 'center',
      border: borderStyle,
      boxShadow,
      borderRadius: '6px',
      transition: 'all 0.5s ease',
      fontWeight: (beforeOpen && nyHour === 9 && nyMinute >= 25 && nyMinute < 30) ? 700 : 600
    }}>
      {tag ? `${timeString} ${tag}` : timeString}
    </div>
  );
};
