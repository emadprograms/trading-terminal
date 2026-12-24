#!/usr/bin/env node
/**
 * Starts the terminal's server when you log in to this Mac, and again if it stops, so that alerts
 * keep working after a restart. It is a macOS login item (a LaunchAgent), off until you turn it on:
 *
 *   npm run autostart:on        turn it on, and start the server now
 *   npm run autostart:off       stop the server and turn it off
 *   npm run autostart:restart   use new code, for example after a git pull
 *   npm run autostart:status    is it on, is it answering, where is the log
 *
 * The login item runs `autostart.mjs run`: a build of the app (made again only when the code is
 * newer) on the same address as `npm start`. The login item holds no keys; the server reads
 * .env.local itself, as always.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const LABEL = 'com.tradingterminal.server';
export const PORT = 3001;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLIST = path.join(os.homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
const LOG = path.join(os.homedir(), 'Library/Logs/trading-terminal.log');
const RETRY_MS = 10_000;
const MAX_LOG_BYTES = 5_000_000;
const KEEP_LOG_BYTES = 500_000;
/** What the build is made from. The .env files are only checked for their date. */
const BUILT_FROM = ['src', 'public', 'index.html', 'package.json', 'vite.config.ts', '.env', '.env.local', '.env.production', '.env.production.local'];

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (message) => console.log(`${new Date().toLocaleString('sv-SE')} [autostart] ${message}`);
const xml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function plist({ node, root, log }) {
  const line = (text) => `<string>${xml(text)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${line(LABEL)}
  <key>ProgramArguments</key>
  <array>${line(node)}${line(path.join(root, 'scripts/autostart.mjs'))}${line('run')}</array>
  <key>WorkingDirectory</key>${line(root)}
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key>${line(`${path.dirname(node)}:/usr/bin:/bin:/usr/sbin:/sbin`)}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>15</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key>${line(log)}
  <key>StandardErrorPath</key>${line(log)}
</dict>
</plist>
`;
}

/** The newest change below a file or folder, 0 when it does not exist. */
export function newestChange(target) {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat) return 0;
  if (!stat.isDirectory()) return stat.mtimeMs;
  // The folder's own date counts too: it changes when a file in it is deleted.
  return fs.readdirSync(target).reduce((newest, name) => Math.max(newest, newestChange(path.join(target, name))), stat.mtimeMs);
}

export function needsBuild(root) {
  const built = newestChange(path.join(root, 'dist/index.html'));
  return !built || BUILT_FROM.some((name) => newestChange(path.join(root, name)) > built);
}

/** Keeps the end of a log that has grown large. launchd appends to the same file, so it is cut in place. */
export function trimLog(file, max = MAX_LOG_BYTES, keep = KEEP_LOG_BYTES) {
  const size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  if (size <= max) return false;
  const tail = Buffer.alloc(keep);
  const fd = fs.openSync(file, 'r+');
  try {
    fs.readSync(fd, tail, 0, keep, size - keep);
    fs.ftruncateSync(fd, 0);
    fs.writeSync(fd, tail.subarray(tail.indexOf(10) + 1), 0, undefined, 0);
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

/** Tries until it works, and says why it is waiting once per reason rather than every time. */
export async function untilItWorks(attempt, tell = say, pause = () => wait(RETRY_MS)) {
  for (let last = ''; ; await pause()) {
    try {
      return await attempt();
    } catch (err) {
      const reason = (err instanceof Error ? err.message : String(err)).split('\n')[0];
      if (reason !== last) tell(`waiting, trying every ${RETRY_MS / 1000} seconds: ${reason}`);
      last = reason;
    }
  }
}

/** The path that still works after `brew upgrade node`, unlike process.execPath. */
export function stableNode(searchPath = process.env.PATH ?? '', execPath = process.execPath) {
  const real = fs.realpathSync(execPath);
  const found = searchPath.split(':').map((dir) => path.join(dir, 'node'))
    .find((file) => path.isAbsolute(file) && fs.existsSync(file) && fs.realpathSync(file) === real);
  return found ?? execPath;
}

async function run(port) {
  process.chdir(ROOT);
  trimLog(LOG);
  say(`starting (process ${process.pid})`);
  process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING = 'true'; // ten lines in the log at every start
  const vite = await import('vite');
  // Right after login Tailscale may not be up yet, and then TAILNET_HOST has no address.
  await untilItWorks(() => vite.resolveConfig({ logLevel: 'silent' }, 'serve', 'production', 'production', true));
  if (needsBuild(ROOT)) {
    say('building the app');
    const build = spawnSync(process.execPath, [path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--logLevel', 'warn'], { stdio: 'inherit' });
    if (build.status !== 0) {
      if (!fs.existsSync(path.join(ROOT, 'dist/index.html'))) throw new Error('The app could not be built.');
      say('THE BUILD FAILED: serving the last build that worked');
    }
  }
  // Another copy on the port (npm run dev): wait for it to stop instead of starting a second one.
  await untilItWorks(() => vite.preview({ clearScreen: false, preview: { port, strictPort: true } }));
  const name = (process.env.TAILNET_HOST ?? '').split(',')[0].trim() || '127.0.0.1';
  say(`ready at http://${name}:${port}`);
}

const domain = () => `gui/${process.getuid()}`;
const launchctl = (...args) => spawnSync('/bin/launchctl', args, { encoding: 'utf8' });
const isOn = () => launchctl('print', `${domain()}/${LABEL}`).status === 0;
const processId = () => Number(launchctl('print', `${domain()}/${LABEL}`).stdout.match(/^\s*pid = (\d+)/m)?.[1] ?? 0);

/** Processes listening on the terminal's port. */
function onPort() {
  const { stdout } = spawnSync('/usr/sbin/lsof', ['-nP', '-t', `-iTCP:${PORT}`, '-sTCP:LISTEN'], { encoding: 'utf8' });
  return stdout.split('\n').filter(Boolean).map(Number);
}

/** What the running copy last said about itself, from its log. */
function lastWord(pid) {
  if (!pid || !fs.existsSync(LOG)) return '';
  const log = fs.readFileSync(LOG, 'utf8');
  const start = log.lastIndexOf(`[autostart] starting (process ${pid})`);
  if (start < 0) return '';
  return log.slice(start).split('\n').filter((line) => line.includes('[autostart] ')).at(-1)?.split('[autostart] ')[1] ?? '';
}

async function answers(url) {
  try {
    return (await fetch(`${url}/api/config`, { signal: AbortSignal.timeout(5_000) })).ok;
  } catch {
    return false;
  }
}

async function status() {
  if (!isOn()) {
    console.log(`Start at login is off.${fs.existsSync(PLIST) ? ` (Its file is still there and comes back at the next login: ${PLIST})` : ''}`);
    return false;
  }
  const word = lastWord(processId());
  const url = word.match(/^ready at (\S+)/)?.[1];
  const up = !!url && (await answers(url));
  console.log(`Start at login is on. ${up ? `The terminal is running at ${url}` : url ? `The server started but does not answer at ${url}` : `The server is not ready: ${word || 'starting'}`}`);
  console.log(`Log: ${LOG}`);
  return up;
}

async function untilReady() {
  for (let i = 0; i < 45; i++) {
    const word = lastWord(processId());
    if (word.startsWith('ready at') || word.startsWith('waiting')) break;
    await wait(1_000);
  }
  if (!(await status())) process.exitCode = 1;
}

/** launchd takes a moment to let go of the old copy. */
async function stop() {
  launchctl('bootout', `${domain()}/${LABEL}`);
  for (let i = 0; i < 20 && isOn(); i++) await wait(500);
  if (isOn()) throw new Error('macOS did not stop the server. Try again in a moment.');
}

const commands = {
  async on() {
    const mine = processId();
    const others = onPort().filter((pid) => pid !== mine);
    if (others.length) {
      throw new Error(`Another program is using port ${PORT} (process ${others.join(', ')}). If it is your own "npm run dev" or "npm start", stop it first. Nothing was changed.`);
    }
    if (isOn()) await stop();
    fs.mkdirSync(path.dirname(PLIST), { recursive: true });
    fs.writeFileSync(PLIST, plist({ node: stableNode(), root: ROOT, log: LOG }));
    execFileSync('/bin/launchctl', ['bootstrap', domain(), PLIST]);
    await untilReady();
  },
  async off() {
    if (isOn()) await stop();
    fs.rmSync(PLIST, { force: true });
    console.log('Start at login is off, and its server is stopped. Alerts with the page closed need "npm run dev" or "npm start" now.');
  },
  async restart() {
    if (!isOn()) throw new Error('Start at login is off. Turn it on with: npm run autostart:on');
    const before = processId();
    launchctl('kickstart', '-k', `${domain()}/${LABEL}`);
    for (let i = 0; i < 20 && [0, before].includes(processId()); i++) await wait(500);
    await untilReady();
  },
  async status() {
    await status();
  },
  run: () => run(Number(process.argv[3]) || PORT),
};

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const command = commands[process.argv[2]];
  if (!command || process.platform !== 'darwin') {
    console.error(command ? 'Start at login works on macOS only.' : 'Use: autostart.mjs on | off | restart | status');
    process.exit(1);
  }
  command().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
