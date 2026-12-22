import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPick, diffCount, diffItems, diffLines, lineKey } from '../web/src/itemdiff.ts';
import type { Build } from '../src/core/engine/types.ts';

test('lines are paired by what they say, whatever the numbers', () => {
  assert.equal(lineKey('+1,250 Health'), lineKey('+900  health'));
  assert.notEqual(lineKey('+10% Fire Damage'), lineKey('+10% Cold Damage'));
  const rows = diffLines(['+30% Fire Damage', '+200 Health', '+2 to Raise Skeletons'], ['+150 Health', '+30% Fire Damage', '12% Physical Resistance']);
  assert.deepEqual(rows, [
    { status: 'same', next: '+30% Fire Damage', current: '+30% Fire Damage' },
    { status: 'changed', next: '+200 Health', current: '+150 Health' },
    { status: 'added', next: '+2 to Raise Skeletons' },
    { status: 'removed', current: '12% Physical Resistance' },
  ]);
});

test('an unchanged line keeps its partner when a changed one comes first', () => {
  const rows = diffLines(['+5 Armor', '+9 Armor'], ['+9 Armor', '+7 Armor']);
  assert.deepEqual(rows.map((r) => [r.status, r.next, r.current]), [
    ['changed', '+5 Armor', '+7 Armor'],
    ['same', '+9 Armor', '+9 Armor'],
  ]);
  // a line that is there twice is not matched twice
  assert.deepEqual(diffLines(['+9 Armor', '+9 Armor'], ['+9 Armor']).map((r) => r.status), ['same', 'added']);
});

test('items are lined up part by part, and a second worn item is all removed', () => {
  const next = { name: 'Big Axe', parts: [{ role: 'base', name: 'Big Axe', lines: ['100-200 Physical Damage'] }, { role: 'prefix', name: 'Fiery', lines: ['+10% Fire Damage'] }] };
  const sword = { name: 'Sword', parts: [{ role: 'base', name: 'Sword', lines: ['50-90 Physical Damage'] }, { role: 'component', name: 'Stone', lines: ['+5 Armor'] }] };
  const shield = { name: 'Shield', parts: [{ role: 'base', name: 'Shield', lines: ['30% Chance to Block'] }] };
  const d = diffItems(next, [sword, shield]);
  assert.deepEqual(d.map((s) => [s.role, s.also, s.nextName, s.currentName, s.rows.map((r) => r.status).join()]), [
    ['base', undefined, 'Big Axe', 'Sword', 'changed'],
    ['prefix', undefined, 'Fiery', undefined, 'added'],
    ['component', undefined, undefined, 'Stone', 'removed'],
    ['base', 'Shield', undefined, 'Shield', 'removed'],
  ]);
  assert.deepEqual(diffCount(d), { same: 0, changed: 1, added: 1, removed: 2 });
  // into an empty slot everything is added
  assert.deepEqual(diffCount(diffItems(next, [])), { same: 0, changed: 0, added: 2, removed: 0 });
});

test('picking an item keeps the attachments of the slot and drops the old affixes', () => {
  const b = { equipment: { head: { base: 'old', prefix: 'p', suffix: 's', component: 'c', augment: 'a' } } } as unknown as Build;
  applyPick(b, 'head', 'base', 'new');
  assert.deepEqual(b.equipment.head, { base: 'new', component: 'c', relicBonus: undefined, augment: 'a' });
  applyPick(b, 'head', 'prefix', 'p2');
  assert.equal((b.equipment.head as { prefix?: string }).prefix, 'p2');
  applyPick(b, 'chest', 'component', 'x');
  assert.equal(b.equipment.chest, undefined);
});

test('another component drops the completion bonus of the one before; the same one keeps it', () => {
  const b = { equipment: { head: { base: 'h', component: 'c', relicBonus: 'r' } } } as unknown as Build;
  applyPick(b, 'head', 'component', 'C');
  assert.equal(b.equipment.head!.relicBonus, 'r');
  applyPick(b, 'head', 'component', 'other');
  assert.deepEqual(b.equipment.head, { base: 'h', component: 'other' });
});
