import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { askNotificationPermission, showAlertNotification } from './alertNotification';

let shown: any[] = [];

class FakeNotification {
  static permission: NotificationPermission = 'default';
  static requestPermission = vi.fn(() => Promise.resolve('granted' as NotificationPermission));
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(public title: string, public options: NotificationOptions) {
    shown.push(this);
  }
}

const setVisibility = (state: 'visible' | 'hidden') =>
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });

describe('alert desktop notifications', () => {
  beforeEach(() => {
    shown = [];
    FakeNotification.permission = 'default';
    FakeNotification.requestPermission.mockClear();
    vi.stubGlobal('Notification', FakeNotification as any);
    setVisibility('visible');
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setVisibility('visible');
  });

  it('asks for permission only while it has not been answered', () => {
    askNotificationPermission();
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    FakeNotification.permission = 'denied';
    askNotificationPermission();
    FakeNotification.permission = 'granted';
    askNotificationPermission();
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('shows a notification when the tab is hidden and permission is granted', () => {
    FakeNotification.permission = 'granted';
    setVisibility('hidden');
    const n = showAlertNotification('EURUSD crossed above 1.1', 'a1') as any;
    expect(shown).toHaveLength(1);
    expect(n.title).toBe('Price alert');
    expect(n.options.body).toBe('EURUSD crossed above 1.1');
    expect(n.options.tag).toBe('price-alert-a1');
  });

  it('shows one when another window has focus', () => {
    FakeNotification.permission = 'granted';
    vi.mocked(document.hasFocus).mockReturnValue(false);
    showAlertNotification('msg', 'a1');
    expect(shown).toHaveLength(1);
  });

  it('stays quiet while the terminal is in view', () => {
    FakeNotification.permission = 'granted';
    expect(showAlertNotification('msg', 'a1')).toBeNull();
    expect(shown).toHaveLength(0);
  });

  it('stays quiet without permission', () => {
    setVisibility('hidden');
    FakeNotification.permission = 'denied';
    expect(showAlertNotification('msg', 'a1')).toBeNull();
    FakeNotification.permission = 'default';
    expect(showAlertNotification('msg', 'a1')).toBeNull();
    expect(shown).toHaveLength(0);
  });

  it('brings the terminal to the front when clicked', () => {
    FakeNotification.permission = 'granted';
    setVisibility('hidden');
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {});
    const n = showAlertNotification('msg', 'a1') as any;
    n.onclick();
    expect(focus).toHaveBeenCalled();
    expect(n.close).toHaveBeenCalled();
  });

  it('does nothing in a browser without notifications', () => {
    vi.unstubAllGlobals();
    const saved = (window as any).Notification;
    delete (window as any).Notification;
    expect(() => askNotificationPermission()).not.toThrow();
    expect(showAlertNotification('msg', 'a1')).toBeNull();
    if (saved) (window as any).Notification = saved;
  });
});
