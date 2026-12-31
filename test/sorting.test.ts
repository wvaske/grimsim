import test from 'node:test';
import assert from 'node:assert/strict';
import { lineOrder, nextSort, sortRows } from '../web/src/sorting.ts';

test('a header click sorts, turns round, and can go back to the table order', () => {
  assert.deepEqual(nextSort(undefined, 'dps', false, true), { key: 'dps', desc: true });
  assert.deepEqual(nextSort({ key: 'dps', desc: true }, 'dps', false, true), { key: 'dps', desc: false });
  assert.equal(nextSort({ key: 'dps', desc: false }, 'dps', false, true), undefined);
  assert.deepEqual(nextSort({ key: 'dps', desc: false }, 'dps', false, false), { key: 'dps', desc: true });
  // text starts from A; another column starts afresh
  assert.deepEqual(nextSort(undefined, 'name', true, true), { key: 'name', desc: false });
  assert.deepEqual(nextSort({ key: 'name', desc: false }, 'name', true, true), { key: 'name', desc: true });
  assert.equal(nextSort({ key: 'name', desc: true }, 'name', true, true), undefined);
  assert.deepEqual(nextSort({ key: 'name', desc: true }, 'dps', false, true), { key: 'dps', desc: true });
});

test('rows sort by number or text, empty values last, ties in their old order', () => {
  const rows = [
    { n: 'b', v: 2 as number | undefined },
    { n: 'A', v: undefined },
    { n: 'c', v: 10 },
    { n: 'd', v: 2 },
  ];
  const by = (r: (typeof rows)[number], k: 'n' | 'v') => r[k];
  assert.deepEqual(sortRows(rows, { key: 'v', desc: true }, by).map((r) => r.n), ['c', 'b', 'd', 'A']);
  assert.deepEqual(sortRows(rows, { key: 'v', desc: false }, by).map((r) => r.n), ['b', 'd', 'c', 'A']);
  assert.deepEqual(sortRows(rows, { key: 'n', desc: false }, by).map((r) => r.n), ['A', 'b', 'c', 'd']);
  assert.deepEqual(sortRows(rows, undefined, by), rows);
  assert.notEqual(sortRows(rows, undefined, by), rows);
  assert.deepEqual(sortRows(['x10', 'x9', 'x100'], { key: 'k', desc: false }, (r) => r), ['x9', 'x10', 'x100']);
});

test("an item's lines: armor first, then A to Z by what each line is about", () => {
  const lines = ['+40 Defensive Ability', '12% Aether Resistance', '+8% Armor', '+1,050 Armor', '3% Attack Damage Converted to Health', '10-20 Fire Damage', '+6% attack speed'];
  assert.deepEqual(lineOrder(lines).map((i) => lines[i]), ['+1,050 Armor', '12% Aether Resistance', '+8% Armor', '3% Attack Damage Converted to Health', '+6% attack speed', '+40 Defensive Ability', '10-20 Fire Damage']);
  assert.deepEqual(lineOrder([]), []);
});
