/**
 * Three-way merge of saved state: what this page changed since `base`, laid over what the Mac has.
 *
 * Objects merge field by field. Lists of things merge thing by thing: by `id` when they have one,
 * otherwise by their content (a moved line is the old one gone and a new one added). Something
 * removed on one side and untouched on the other stays removed.
 */

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** JSON with sorted keys and without undefined fields, so equal content gives equal text. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v)) ?? 'undefined';
}

export const sameState = (a: unknown, b: unknown): boolean => a === b || stableJson(a) === stableJson(b);

const isListOfThings = (v: unknown): v is Obj[] => Array.isArray(v) && v.every(isObj);
const identity = (item: Obj): string => (typeof item.id === 'string' ? `id:${item.id}` : stableJson(item));
const byIdentity = (list: Obj[]) => new Map(list.map((item) => [identity(item), item]));

/**
 * `prefer` decides when both sides changed the same field differently: 'mine' for an edit just
 * made on this page, 'theirs' when a browser joins a setup that already exists on the Mac.
 */
export function merge3(base: unknown, mine: unknown, theirs: unknown, prefer: 'mine' | 'theirs'): unknown {
  if (sameState(mine, theirs) || sameState(base, mine)) return theirs;
  if (sameState(base, theirs)) return mine;

  if (isObj(mine) && isObj(theirs)) {
    const from = isObj(base) ? base : {};
    const out: Obj = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      if (key === '__proto__') continue;
      const own = (o: Obj) => (Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined);
      const merged = merge3(own(from), own(mine), own(theirs), prefer);
      if (merged !== undefined) out[key] = merged;
    }
    return out;
  }

  if (isListOfThings(mine) && isListOfThings(theirs)) {
    const b = byIdentity(isListOfThings(base) ? base : []);
    const m = byIdentity(mine);
    const t = byIdentity(theirs);
    const out: unknown[] = [];
    for (const key of new Set([...t.keys(), ...m.keys()])) {
      const merged = merge3(b.get(key), m.get(key), t.get(key), prefer);
      if (merged !== undefined) out.push(merged);
    }
    return out;
  }

  return prefer === 'mine' ? mine : theirs;
}
