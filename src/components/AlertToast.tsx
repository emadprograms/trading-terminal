import React, { useEffect, useRef, useState } from 'react';
import { ALERT_TRIGGERED_EVENT, type AlertTriggeredDetail } from '../store/useAlertStore';
import { useInstrumentStore, selectPrecision } from '../store/useInstrumentStore';
import { formatLevel } from '../lib/pricePrecision';

const TOAST_MS = 5000;

export function formatAlertMessage({ alert, currentPrice, direction }: AlertTriggeredDetail): string {
  const verb = direction === 'down' ? 'crossed below' : 'crossed above';
  const precision = selectPrecision(useInstrumentStore.getState(), alert.epic, currentPrice);
  return `${alert.epic} ${verb} ${formatLevel(alert.targetPrice, precision)} (bid ${currentPrice.toFixed(precision)})`;
}

interface ToastItem {
  id: number;
  message: string;
}

let nextToastId = 0;

export const AlertToast: React.FC = () => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  // One AudioContext for the lifetime of the toast host (browsers cap the number of contexts).
  const audioCtxRef = useRef<AudioContext | null>(null);
  const timersRef = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());

  useEffect(() => {
    const timers = timersRef.current;

    const beep = () => {
      try {
        const Ctor: typeof AudioContext | undefined = window.AudioContext || (window as any).webkitAudioContext;
        if (!Ctor) return;
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new Ctor();
        }
        const ctx = audioCtxRef.current;
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        const oscillator = ctx.createOscillator();
        const gainNode = ctx.createGain();
        oscillator.connect(gainNode);
        gainNode.connect(ctx.destination);
        oscillator.type = 'sine';
        oscillator.frequency.value = 880; // A5
        gainNode.gain.setValueAtTime(0.1, ctx.currentTime);
        oscillator.onended = () => {
          oscillator.disconnect();
          gainNode.disconnect();
        };
        oscillator.start();
        oscillator.stop(ctx.currentTime + 0.2); // beep for 0.2s
      } catch (err) {
        console.error('Audio playback failed', err);
      }
    };

    const handleAlertTriggered = (e: Event) => {
      const detail = (e as CustomEvent<AlertTriggeredDetail>).detail;
      if (!detail?.alert) return;
      const id = ++nextToastId;
      setToasts((prev) => [...prev, { id, message: formatAlertMessage(detail) }]);
      beep();
      const timer = setTimeout(() => {
        timers.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, TOAST_MS);
      timers.set(id, timer);
    };

    window.addEventListener(ALERT_TRIGGERED_EVENT, handleAlertTriggered);
    return () => {
      window.removeEventListener(ALERT_TRIGGERED_EVENT, handleAlertTriggered);
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
      const ctx = audioCtxRef.current;
      audioCtxRef.current = null;
      if (ctx && ctx.state !== 'closed') ctx.close().catch(() => {});
    };
  }, []);

  if (toasts.length === 0) return null;

  // Styled in index.css (.alert-toast-stack): fixed over the charts, so it never takes a
  // column in the app's flex row. The project has no Tailwind; utility class names do nothing here.

  return (
    <div className="alert-toast-stack" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} role="status" className="alert-toast">
          {t.message}
        </div>
      ))}
    </div>
  );
};
