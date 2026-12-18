import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshKeys, goneItems, newLedger, updateLedger, MOVE_WINDOW, SESSION_GAP } from '../src/core/ledger.ts';
import type { CharacterSave, SaveItem, StashSave } from '../src/core/save/types.ts';
import { LedgerStore } from '../src/server/ledgers.ts';
import { sinceOf, sinceOptions, whatHappened } from '../web/src/liverecord.ts';

const item = (base: string, seed = 1): SaveItem => ({ base, prefix: '', suffix: '', modifier: '', transmute: '', seed, component: '', relicBonus: '', componentSeed: 0, augment: '', unknown: 0, augmentSeed: 0, extra: [], stack: 1 });
const save = (o: { worn?: SaveItem[]; bags?: SaveItem[][]; stash?: SaveItem[][]; money?: number }): CharacterSave =>
  ({
    name: 'T',
    warnings: [],
    info: { difficulty: 0, greatestDifficulty: 0, money: o.money ?? 0 },
    inventory: { sacks: o.bags ?? [], equipment: o.worn ?? [], weapon1: [], weapon2: [], alternate: 0 },
    stash: (o.stash ?? []).map((items) => ({ w: 1, h: 1, items })),
  }) as unknown as CharacterSave;
const shared = (...tabs: SaveItem[][]): StashSave => ({ mod: '', version: 1, tabs: tabs.map((items) => ({ w: 1, h: 1, items })) }) as unknown as StashSave;
const MIN = 60_000;

test('item record: what was there at the start is not new; finds, moves and losses are noted', () => {
  const l = newLedger();
  const sword = item('sword');
  const helm = item('helm', 7);
  assert.equal(updateLedger(l, save({ worn: [sword], money: 100 }), shared(), 1000), 0);
  assert.equal(l.started, 1000);
  assert.deepEqual(freshKeys(l, 0), []);

  // picked up
  assert.equal(updateLedger(l, save({ worn: [sword], bags: [[helm]], money: 100 }), shared(), 1000 + MIN), 1);
  const key = freshKeys(l, 0)[0];
  assert.ok(key.startsWith('helm|'));
  assert.deepEqual(l.events.at(-1), { at: 1000 + MIN, key, from: [], to: ['Bag 1'] });
  assert.deepEqual(freshKeys(l, 1000 + 2 * MIN), []);

  // put on, the sword into the second bag
  updateLedger(l, save({ worn: [helm], bags: [[], [sword]], money: 100 }), shared(), 1000 + 2 * MIN);
  assert.deepEqual(l.events.slice(-2).map((e) => [e.from, e.to]), [[['Bag 1'], ['Worn in the game']], [['Worn in the game'], ['Bag 2']]]);

  // the sword is sold: gone, with the money that came in
  updateLedger(l, save({ worn: [helm], money: 600 }), shared(), 1000 + 10 * MIN);
  assert.deepEqual(l.events.at(-1), { at: 1000 + 10 * MIN, key: l.events.at(-1)!.key, from: ['Bag 2'], to: [], money: 500 });
  assert.deepEqual(goneItems(l, 0).map((g) => [g.ref.base, g.place]), [['sword', 'Gone, was in Bag 2']]);
  assert.deepEqual(goneItems(l, 1000 + 11 * MIN), []);
  // the whole item is kept for putting it back one day
  assert.equal(Object.values(l.items).find((i) => i.item.base === 'sword')!.item.seed, 1);
  // the same save again changes nothing
  assert.equal(updateLedger(l, save({ worn: [helm], money: 600 }), shared(), 1000 + 11 * MIN), 0);
});

test('item record: a quick trip through nowhere is a move; an unread shared stash keeps what lay there', () => {
  const l = newLedger();
  const ring = item('ring');
  const amulet = item('amulet');
  updateLedger(l, save({ bags: [[ring]] }), shared([amulet]), 0);
  // the character is written without the ring before the stash is written with it
  updateLedger(l, save({}), shared([amulet]), MIN);
  assert.equal(l.events.at(-1)!.to.length, 0);
  updateLedger(l, save({}), shared([amulet], [ring]), MIN + MOVE_WINDOW);
  assert.equal(l.events.length, 1);
  assert.deepEqual([l.events[0].from, l.events[0].to], [['Bag 1'], ['Shared stash, tab 2']]);
  // the stash cannot be read: nothing in it counts as gone
  assert.equal(updateLedger(l, save({}), undefined, 5 * MIN), 0);
  assert.equal(goneItems(l, 0).length, 0);
  // two copies of the same item in two places, then one leaves
  const l2 = newLedger();
  updateLedger(l2, save({ bags: [[ring, ring]] }), shared(), 0);
  updateLedger(l2, save({ bags: [[ring]] }), shared(), MIN);
  assert.equal(l2.events.length, 1);
  assert.deepEqual(Object.values(l2.items)[0].places, { 'Bag 1': 1 });
  // one copy fewer in the same place is a loss of one, not a move
  assert.equal(l2.events[0].copies, -1);
  assert.match(whatHappened({ what: 'fewer', from: l2.events[0].from, to: l2.events[0].to, copies: -1 }), /^One copy gone \(was in Bag 1, still in Bag 1\)/);
  // a record that begins at time 0 still knows its second save is not its first
  updateLedger(l2, save({ bags: [[ring], [amulet]] }), shared(), 2 * MIN);
  assert.deepEqual(freshKeys(l2, 0).length, 1);
  // a move that is completed later goes to the end of the list, which stays in the order of time
  const l3 = newLedger();
  updateLedger(l3, save({ bags: [[ring, amulet]] }), shared(), 0);
  updateLedger(l3, save({ bags: [[amulet]] }), shared(), 1000);
  updateLedger(l3, save({}), shared(), 2000);
  updateLedger(l3, save({}), shared([ring]), 3000);
  assert.deepEqual(l3.events.map((e) => e.at), [2000, 3000]);
});

test('item record: sessions are stretches of saves less than half an hour apart', () => {
  const l = newLedger();
  for (const at of [1000, 1000 + MIN, 1000 + MIN + SESSION_GAP, 1000 + 3 * SESSION_GAP, 1000 + 3 * SESSION_GAP + MIN]) updateLedger(l, save({}), shared(), at);
  assert.deepEqual(l.sessions, [
    { start: 1000, end: 1000 + MIN + SESSION_GAP },
    { start: 1000 + 3 * SESSION_GAP, end: 1000 + 3 * SESSION_GAP + MIN },
  ]);
  assert.equal(sinceOf({ mode: 'session' }, l.sessions), 1000 + 3 * SESSION_GAP);
  assert.equal(sinceOf({ mode: 'all' }, l.sessions), 0);
  assert.equal(sinceOf({ mode: 'at', at: 5 }, l.sessions), 5);
  const opts = sinceOptions(l.sessions, l.started, { mode: 'at', at: 1000 });
  // this session, the set time (which is the earlier session's start, listed once), everything
  assert.deepEqual(opts.map((o) => o.since), [{ mode: 'session' }, { mode: 'at', at: 1000 }, { mode: 'all' }]);
});

test('item record: changes in words', () => {
  assert.equal(whatHappened({ what: 'found', from: [], to: ['Bag 1'] }), 'Found: Bag 1');
  assert.equal(whatHappened({ what: 'moved', from: ['Bag 1'], to: ['Worn in the game'] }), 'Put on (was in Bag 1)');
  assert.equal(whatHappened({ what: 'moved', from: ['Bag 1'], to: ['Shared stash, tab 2'] }), 'Moved from Bag 1 to Shared stash, tab 2');
  assert.match(whatHappened({ what: 'gone', from: ['Bag 1'], to: [], money: 1500 }), /probably sold/);
  assert.match(whatHappened({ what: 'gone', from: ['Bag 1'], to: [] }), /dropped, sold/);
});

test('item record store: survives a reload; an unreadable file is set aside, not written over', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grimsim-record-'));
  const a = new LedgerStore(dir);
  updateLedger(a.get('ssh:main/_T'), save({ bags: [[item('ring')]] }), shared(), 1000);
  a.save('ssh:main/_T');
  const b = new LedgerStore(dir);
  assert.equal(Object.keys(b.get('ssh:main/_T').items).length, 1);
  assert.equal(b.get('ssh:main/_T').started, 1000);
  const [file] = readdirSync(dir);
  assert.ok(!/[:/]/.test(file));
  writeFileSync(join(dir, file), '{ not json');
  const c = new LedgerStore(dir);
  assert.equal(c.get('ssh:main/_T').started, 0);
  assert.ok(readdirSync(dir).some((f) => f.includes('.unreadable-')));
  // not a record though it parses: set aside as well; and two ids never share a file
  const d = new LedgerStore(dir);
  d.get('a!b').started = 5;
  d.save('a!b');
  d.get('a_b').started = 6;
  d.save('a_b');
  assert.equal(new LedgerStore(dir).get('a!b').started, 5);
  writeFileSync(join(dir, 'a_b.json'), JSON.stringify({ version: 1, started: 0, stamp: '', sessions: [], items: null, events: [] }));
  assert.deepEqual(new LedgerStore(dir).get('a_b').items, {});
});
