import React, { useEffect, useRef, useState } from 'react';
import { ALERT_TRIGGERED_EVENT, alertSide, alertTrigger, timeframeLabel, type AlertTriggeredDetail } from '../store/useAlertStore';
import { useInstrumentStore, selectPrecision } from '../store/useInstrumentStore';
import { formatLevel } from '../lib/pricePrecision';
import { askNotificationPermission, showAlertNotification } from '../lib/alertNotification';

const TOAST_MS = 5000;

/** Gain of the alert chime (0 to 1). */
export const ALERT_VOLUME = 0.35;
/** The alert chime: two rising notes. `at` and `dur` are in seconds. */
export const ALERT_CHIME = [
  { freq: 880, at: 0, dur: 0.18 },
  { freq: 1320, at: 0.2, dur: 0.28 },
] as const;

export function formatAlertMessage({ alert, currentPrice, direction }: AlertTriggeredDetail): string {
  const verb = direction === 'down' ? 'crossed below' : 'crossed above';
  const precision = selectPrecision(useInstrumentStore.getState(), alert.epic, currentPrice);
  if (alertTrigger(alert) === 'close') {
    // e.g. "AAPL 5m candle closed above 180.00 (close 180.12, bid)".
    const closed = direction === 'down' ? 'closed below' : 'closed above';
    return `${alert.epic} ${timeframeLabel(alert.timeframe)} candle ${closed} ${formatLevel(alert.targetPrice, precision)} (close ${currentPrice.toFixed(precision)}, ${alertSide(alert)})`;
  }
  // Names the price that fired it, e.g. "EURUSD ask crossed above 1.1000 (now 1.1002)".
  return `${alert.epic} ${alertSide(alert)} ${verb} ${formatLevel(alert.targetPrice, precision)} (now ${currentPrice.toFixed(precision)})`;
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

    const getCtx = (): AudioContext | null => {
      const Ctor: typeof AudioContext | undefined = window.AudioContext || (window as any).webkitAudioContext;
      if (!Ctor) return null;
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new Ctor();
      }
      return audioCtxRef.current;
    };

    // The first gesture also asks once for permission to show desktop notifications.
    // Browsers keep audio muted until the page gets a click or key press. An alert fires
    // from a price tick, not a gesture, so a context first made then stays silent. Make and
    // resume it on the user's first gesture instead, so it is already running when an alert
    // fires. Listeners come off once the context is running.
    const unlockEvents = ['pointerdown', 'keydown', 'touchstart'] as const;
    const removeUnlock = () => unlockEvents.forEach((t) => window.removeEventListener(t, unlock, true));
    function unlock() {
      askNotificationPermission();
      try {
        const ctx = getCtx();
        if (!ctx) return removeUnlock();
        if (ctx.state === 'running') return removeUnlock();
        ctx.resume().then(() => { if (ctx.state === 'running') removeUnlock(); }).catch(() => {});
      } catch {
        removeUnlock();
      }
    }
    unlockEvents.forEach((t) => window.addEventListener(t, unlock, true));

    const playChime = (ctx: AudioContext) => {
      // Two rising notes, about half a second in all, loud enough to hear over other audio.
      ALERT_CHIME.forEach(({ freq, at, dur }) => {
        const start = ctx.currentTime + at;
        const oscillator = ctx.createOscillator();
        const gainNode = ctx.createGain();
        oscillator.connect(gainNode);
        gainNode.connect(ctx.destination);
        oscillator.type = 'sine';
        oscillator.frequency.value = freq;
        // Short fade in and out so the notes don't click.
        gainNode.gain.setValueAtTime(0, start);
        gainNode.gain.linearRampToValueAtTime(ALERT_VOLUME, start + 0.01);
        gainNode.gain.setValueAtTime(ALERT_VOLUME, start + dur - 0.05);
        gainNode.gain.linearRampToValueAtTime(0, start + dur);
        oscillator.onended = () => {
          oscillator.disconnect();
          gainNode.disconnect();
        };
        oscillator.start(start);
        oscillator.stop(start + dur);
      });
    };

    const beep = () => {
      try {
        const ctx = getCtx();
        if (!ctx) return;
        if (ctx.state === 'running') {
          playChime(ctx);
        } else {
          // Schedule only once the clock runs, so the notes aren't queued at a frozen time.
          ctx.resume().then(() => { if (ctx.state === 'running') playChime(ctx); }).catch(() => {});
        }
      } catch (err) {
        console.error('Audio playback failed', err);
      }
    };

    const handleAlertTriggered = (e: Event) => {
      const detail = (e as CustomEvent<AlertTriggeredDetail>).detail;
      if (!detail?.alert) return;
      const id = ++nextToastId;
      const message = formatAlertMessage(detail);
      setToasts((prev) => [...prev, { id, message }]);
      beep();
      showAlertNotification(message, String(detail.alert.id));
      const timer = setTimeout(() => {
        timers.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, TOAST_MS);
      timers.set(id, timer);
    };

    window.addEventListener(ALERT_TRIGGERED_EVENT, handleAlertTriggered);
    return () => {
      window.removeEventListener(ALERT_TRIGGERED_EVENT, handleAlertTriggered);
      removeUnlock();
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
