import { execFile } from 'node:child_process';

/**
 * Where the alert watcher sends a fired alert.
 *
 *  - This Mac: a normal macOS notification, only while the terminal is not open in a browser on
 *    this Mac (an open page shows the alert itself).
 *  - The phone: through ntfy, only when ALERT_NTFY_TOPIC is set in .env.local. The text of the
 *    alert ("AAPL bid crossed above 180.00 (now 180.02)") then goes to the ntfy server, and anyone
 *    who knows the topic name can read it, so the name should be long and random.
 *    ALERT_NTFY_SERVER points to another ntfy server than https://ntfy.sh.
 */

export type Notify = (message: string, id: string) => Promise<void>;

const TOPIC_RE = /^[A-Za-z0-9_-]{12,64}$/;
const DEFAULT_NTFY_SERVER = 'https://ntfy.sh';
const SEND_ATTEMPTS = 3;
const SEND_TIMEOUT_MS = 10_000;

export interface PhoneSettings { url: string }

/** The phone settings, null when none are set, or a reason why they cannot be used. */
export function phoneSettings(env: NodeJS.ProcessEnv = process.env): PhoneSettings | { problem: string } | null {
  const topic = env.ALERT_NTFY_TOPIC?.trim();
  if (!topic) return null;
  if (!TOPIC_RE.test(topic)) return { problem: 'ALERT_NTFY_TOPIC must be 12 to 64 letters, digits, - or _' };
  try {
    const server = new URL(env.ALERT_NTFY_SERVER?.trim() || DEFAULT_NTFY_SERVER);
    if (server.protocol !== 'https:' && server.protocol !== 'http:') throw new Error('protocol');
    return { url: `${server.origin}/${topic}` };
  } catch {
    return { problem: 'ALERT_NTFY_SERVER is not a web address' };
  }
}

/** Sends to the phone; tries again when the server does not take it. Errors never name the topic. */
export async function sendToPhone(
  settings: PhoneSettings,
  message: string,
  fetchFn: typeof fetch = fetch,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
  let problem = '';
  for (let attempt = 0; attempt < SEND_ATTEMPTS; attempt++) {
    if (attempt > 0) await wait(2_000 * attempt);
    try {
      const res = await fetchFn(settings.url, {
        method: 'POST',
        headers: { Title: 'Price alert', Priority: 'high' },
        body: message,
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      await res.arrayBuffer().catch(() => {});
      if (res.ok) return;
      problem = `the server answered ${res.status}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 429) break;
    } catch {
      problem = 'no answer from the server';
    }
  }
  throw new Error(`The alert could not be sent to the phone: ${problem}.`);
}

/** The message is passed as an argument, never as part of the script. */
const NOTIFICATION_SCRIPT = ['on run argv', 'display notification (item 2 of argv) with title (item 1 of argv) sound name "Glass"', 'end run'];

export function showOnMac(message: string, run: typeof execFile = execFile, platform: string = process.platform, title = 'Price alert'): Promise<void> {
  if (platform !== 'darwin') return Promise.resolve();
  return new Promise((resolve, reject) => {
    run('/usr/bin/osascript', [...NOTIFICATION_SCRIPT.flatMap((line) => ['-e', line]), title, message], { timeout: 10_000 }, (err) => {
      if (err) reject(new Error('macOS did not show the notification.'));
      else resolve();
    });
  });
}
