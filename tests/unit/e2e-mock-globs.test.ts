/**
 * The mocked specs run against the dev server, which serves every source file
 * under its own path. A `page.route` glob that is not anchored under /api/ can
 * answer one of those module requests with mock JSON, and the app never boots
 * (`**\/watchlist*` did exactly that to /src/services/watchlist.ts).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MOCKED_SPECS } from '../helpers/e2e-gating';

const root = path.resolve(__dirname, '../..');
const ORIGIN = 'http://localhost:3001';

const filesUnder = (dir: string): string[] =>
  readdirSync(path.join(root, dir)).flatMap((name) => {
    const child = `${dir}/${name}`;
    return statSync(path.join(root, child)).isDirectory() ? filesUnder(child) : [child];
  });

/** What the dev server serves the app itself, by URL. */
const MODULE_URLS = [
  `${ORIGIN}/`,
  `${ORIGIN}/@vite/client`,
  ...filesUnder('src')
    .filter((file) => !/\.(test|spec)\./.test(file))
    .map((file) => `${ORIGIN}/${file}`),
];

/** Playwright URL globs: `**` crosses slashes, `*` does not, `{a,b}` is a choice, the rest is literal. */
function globToRegExp(glob: string): RegExp {
  let source = '';
  let inGroup = false;
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i];
    if (char === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') {
        i++;
        source += '(?:.*/)?';
      } else {
        source += '.*';
      }
    } else if (char === '*') source += '[^/]*';
    else if (char === '{') {
      inGroup = true;
      source += '(?:';
    } else if (char === '}') {
      inGroup = false;
      source += ')';
    } else if (char === ',' && inGroup) source += '|';
    else source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

const specSource = (spec: string) => readFileSync(path.join(root, 'tests', spec), 'utf8');

const routeGlobs = (source: string): string[] =>
  Array.from(source.matchAll(/\.route\(\s*(['"`])((?:(?!\1).)+)\1/g), (match) => match[2]);

describe('mocked Playwright specs', () => {
  it('converts globs the way Playwright matches them', () => {
    const watchlist = globToRegExp('**/watchlist*');
    expect(watchlist.test(`${ORIGIN}/api/watchlist`)).toBe(true);
    expect(watchlist.test(`${ORIGIN}/src/services/watchlist.ts`)).toBe(true);
    expect(watchlist.test(`${ORIGIN}/api/watchlist/1`)).toBe(false);
    expect(globToRegExp('**/api/watchlist**').test(`${ORIGIN}/api/watchlist/1`)).toBe(true);
    expect(globToRegExp('**/api/order/v1/{positions,workingorders}**').test(`${ORIGIN}/api/order/v1/positions?x=1`)).toBe(true);
  });

  it('finds the mocks it is meant to check', () => {
    expect(MOCKED_SPECS.flatMap((spec) => routeGlobs(specSource(spec))).length).toBeGreaterThan(50);
    expect(MODULE_URLS).toContain(`${ORIGIN}/src/services/watchlist.ts`);
  });

  it.each([...MOCKED_SPECS])('%s only mocks URLs that cannot be a source module', (spec) => {
    const intercepted = routeGlobs(specSource(spec)).flatMap((glob) => {
      const matcher = globToRegExp(glob);
      return MODULE_URLS.filter((url) => matcher.test(url)).map((url) => `${glob} -> ${url.slice(ORIGIN.length)}`);
    });
    expect(intercepted).toEqual([]);
  });

  // The server under test is whatever baseURL says; 3001 may be the app the user is running.
  it.each([...MOCKED_SPECS])('%s navigates relative to baseURL', (spec) => {
    expect(specSource(spec)).not.toMatch(/goto\(\s*['"`]https?:\/\//);
  });
});
