import { describe, expect, it } from 'vitest';
import { merge3, sameState } from './merge3';

describe('merge3', () => {
  it('keeps changes made on both sides to different things', () => {
    const base = { a: 1, b: { x: 1, y: 1 } };
    expect(merge3(base, { a: 2, b: { x: 1, y: 1 } }, { a: 1, b: { x: 1, y: 5 }, c: 3 }, 'mine')).toEqual({ a: 2, b: { x: 1, y: 5 }, c: 3 });
  });

  it('settles the same field changed on both sides by `prefer`', () => {
    expect(merge3({ a: 1 }, { a: 2 }, { a: 3 }, 'mine')).toEqual({ a: 2 });
    expect(merge3({ a: 1 }, { a: 2 }, { a: 3 }, 'theirs')).toEqual({ a: 3 });
  });

  it('removes what one side removed and the other left alone', () => {
    expect(merge3({ a: 1, b: 1 }, { a: 1 }, { a: 1, b: 1, c: 1 }, 'mine')).toEqual({ a: 1, c: 1 });
    expect(merge3({ a: 1, b: 1 }, { a: 9, b: 1 }, { a: 1 }, 'mine')).toEqual({ a: 9 });
  });

  it('merges lists by id', () => {
    const base = [{ id: '1', on: true }, { id: '2', on: true }];
    const mine = [{ id: '1', on: true }, { id: '3', on: true }]; // removed 2, added 3
    const theirs = [{ id: '1', on: false }, { id: '2', on: true }, { id: '4', on: true }]; // changed 1, added 4
    expect(merge3(base, mine, theirs, 'mine')).toEqual([{ id: '1', on: false }, { id: '4', on: true }, { id: '3', on: true }]);
  });

  it('merges lines without an id by content: moved here and added there both stay', () => {
    const line = (price: number) => ({ price, time: 1 });
    expect(merge3([line(100), line(200)], [line(105), line(200)], [line(100), line(200), line(300)], 'mine'))
      .toEqual([line(200), line(300), line(105)]);
  });

  it('is not changed by the order of keys, and ignores __proto__', () => {
    expect(sameState({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    const evil = JSON.parse('{"__proto__": {"polluted": 1}, "a": 2}');
    const merged = merge3({}, evil, { b: 1 }, 'mine') as any;
    expect(merged).toEqual({ a: 2, b: 1 });
    expect(merged.polluted).toBeUndefined();
  });
});
