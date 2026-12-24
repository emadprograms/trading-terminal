import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error a plain script, without types
import { LABEL, needsBuild, plist, stableNode, trimLog, untilItWorks } from './autostart.mjs';

let dir: string;
beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'autostart-'))); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const write = (name: string, text: string, at?: number) => {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (at) fs.utimesSync(file, at, at);
  return file;
};

describe('the login item', () => {
  const text = plist({ node: '/opt/homebrew/bin/node', root: '/Users/me/R&D', log: '/Users/me/t.log' });

  it('starts at login and again after a crash, with a log only the owner can read', () => {
    expect(text).toContain(`<string>${LABEL}</string>`);
    expect(text).toMatch(/<key>RunAtLoad<\/key><true\/>/);
    expect(text).toMatch(/<key>KeepAlive<\/key><true\/>/);
    expect(text).toContain('<key>Umask</key><integer>63</integer>'); // 077
    expect(text).toContain('/Users/me/R&amp;D/scripts/autostart.mjs</string><string>run</string>');
  });

  it('passes on nothing from the environment but PATH, so no key can end up in it', () => {
    const env = text.match(/<key>EnvironmentVariables<\/key>\s*<dict>(.*)<\/dict>/)![1];
    expect(env.match(/<key>/g)).toHaveLength(1);
    expect(env).toContain('/opt/homebrew/bin:/usr/bin:/bin');
  });

  it('names Node by the path that survives an upgrade', () => {
    const real = write('Cellar/25/bin/node', '');
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.symlinkSync(real, path.join(dir, 'bin/node'));
    expect(stableNode(`/nowhere:${dir}/bin`, real)).toBe(`${dir}/bin/node`);
    expect(stableNode('/nowhere', real)).toBe(real);
  });
});

it('builds only when the code is newer than the build', () => {
  write('src/lib/a.ts', '', 1_000);
  expect(needsBuild(dir)).toBe(true); // never built
  write('dist/index.html', '', Date.now() / 1000 + 60);
  expect(needsBuild(dir)).toBe(false);
  write('src/lib/a.ts', '', Date.now() / 1000 + 120);
  expect(needsBuild(dir)).toBe(true);
});

it('keeps the end of a log that has grown large, in whole lines', () => {
  const file = write('t.log', 'one\ntwo\nthree\nfour\n');
  expect(trimLog(file, 100, 12)).toBe(false);
  expect(trimLog(file, 10, 12)).toBe(true);
  expect(fs.readFileSync(file, 'utf8')).toBe('three\nfour\n');
  expect(trimLog(path.join(dir, 'missing.log'))).toBe(false);
});

it('waits for the port or Tailscale, and gives each reason once', async () => {
  const tell = vi.fn();
  const attempt = vi.fn()
    .mockRejectedValueOnce(new Error('no address'))
    .mockRejectedValueOnce(new Error('no address'))
    .mockRejectedValueOnce(new Error('Port 3001 is already in use'))
    .mockResolvedValueOnce('up');
  expect(await untilItWorks(attempt, tell, async () => {})).toBe('up');
  expect(tell.mock.calls.map(([m]) => m.split(': ')[1])).toEqual(['no address', 'Port 3001 is already in use']);
});

it('a second copy of the terminal never moves to another port', () => {
  const config = fs.readFileSync(path.resolve(__dirname, '../vite.config.ts'), 'utf8');
  expect(config.match(/strictPort: true/g)).toHaveLength(2);
});
