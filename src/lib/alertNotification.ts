/**
 * Desktop notifications for price alerts, so an alert reaches the user when the
 * terminal's tab is in the background or another window has focus.
 */

const supported = (): boolean => typeof window !== 'undefined' && 'Notification' in window;

/**
 * Ask the browser for permission to show notifications, once, while it has not been
 * answered. Call it from a click or key press: browsers ignore or hide the prompt otherwise.
 */
export function askNotificationPermission(): void {
  if (!supported() || Notification.permission !== 'default') return;
  try {
    const result = Notification.requestPermission();
    if (result && typeof (result as Promise<NotificationPermission>).catch === 'function') {
      (result as Promise<NotificationPermission>).catch(() => {});
    }
  } catch {
    // Old browsers take a callback and throw on the promise form; nothing to do.
  }
}

/** True when the user can't see the terminal: hidden tab, minimised, or another window focused. */
function pageOutOfView(): boolean {
  if (document.visibilityState === 'hidden') return true;
  return typeof document.hasFocus === 'function' && !document.hasFocus();
}

/**
 * Show a desktop notification for a fired alert, when permission is granted and the
 * terminal is out of view (in view, the toast and chime already cover it).
 * Clicking it brings the terminal to the front.
 */
export function showAlertNotification(message: string, alertId: string): Notification | null {
  if (!supported() || Notification.permission !== 'granted' || !pageOutOfView()) return null;
  try {
    const n = new Notification('Price alert', { body: message, tag: `price-alert-${alertId}` });
    n.onclick = () => {
      window.focus();
      n.close();
    };
    return n;
  } catch {
    return null;
  }
}
