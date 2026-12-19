import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { joinLedgers, ledgerFromWatcher, parseWatcherLines, type WatcherLine } from '../src/core/watcherlog.ts';
import { goneItems, newLedger, SESSION_GAP, type Ledger } from '../src/core/ledger.ts';
import { WatcherMirror } from '../src/server/watchrecord.ts';
import type { SaveItem } from '../src/core/save/types.ts';

const item = (base: string): SaveItem => ({ base, prefix: '', suffix: '', modifier: '', transmute: '', seed: 1, component: '', relicBonus: '', componentSeed: 0, augment: '', unknown: 0, augmentSeed: 0, extra: [0, 0, 0, 0, 0], stack: 1 });
const line = (t: number, what: string, base: string, from: Record<string, number>, to: Record<string, number>, more: Partial<WatcherLine> = {}): WatcherLine => ({ t, what, key: base, from, to, item: item(base), ...more });
const MIN = 60 * 1000;

test('watcher record: one character\'s view of it', () => {
  const lines: WatcherLine[] = [
    { t: 1000, what: 'start' },
    line(1000, 'initial', 'records/sword.dbr', {}, { 'Ann: Bag 1': 1 }),
    line(1000, 'initial', 'records/bobs.dbr', {}, { 'Bob: Bag 1': 1 }),
    line(1000, 'initial', 'records/hc.dbr', {}, { 'Shared stash (hardcore), tab 1': 1 }),
    line(2000, 'found', 'records/ring.dbr', {}, { 'Ann: Bag 2': 1 }),
    line(3000, 'moved', 'records/ring.dbr', { 'Ann: Bag 2': 1 }, { 'Ann: Worn': 1 }),
    // put in the shared stash: the character is written first, the stash a little later
    line(4000, 'gone', 'records/sword.dbr', { 'Ann: Bag 1': 1 }, {}),
    line(5000, 'back', 'records/sword.dbr', {}, { 'Shared stash, tab 2': 1 }),
    // Bob takes it out: for Ann it is gone
    line(6000, 'moved', 'records/sword.dbr', { 'Shared stash, tab 2': 1 }, { 'Bob: Bag 3': 1 }),
    line(7000, 'gone', 'records/ring.dbr', { 'Ann: Worn': 1 }, {}, { money: { Ann: 500, Bob: -3 } }),
    line(7000, 'moved', 'records/bobs.dbr', { 'Bob: Bag 1': 1 }, { 'Bob: Bag 2': 1 }),
    line(8000, 'more', 'records/potion.dbr', {}, { 'Ann: Bag 1': 5 }),
    line(9000, 'fewer', 'records/potion.dbr', { 'Ann: Bag 1': 5 }, { 'Ann: Bag 1': 3, 'Ann: Stash, tab 1': 1 }),
  ];
  const l = ledgerFromWatcher(lines, { name: 'Ann', hardcore: false });
  assert.equal(l.started, 1000);
  assert.deepEqual(Object.keys(l.items).sort(), ['records/potion.dbr', 'records/ring.dbr', 'records/sword.dbr']);
  assert.equal(l.items['records/sword.dbr'].initial, true);
  assert.equal(l.items['records/ring.dbr'].initial, undefined);
  assert.deepEqual(
    l.events.map((e) => [e.at, e.key.slice(8), e.from, e.to, e.copies, e.money]),
    [
      [2000, 'ring.dbr', [], ['Bag 2'], undefined, undefined],
      [3000, 'ring.dbr', ['Bag 2'], ['Worn in the game'], undefined, undefined],
      // gone and back within the window: one move
      [5000, 'sword.dbr', ['Bag 1'], ['Shared stash, tab 2'], undefined, undefined],
      [6000, 'sword.dbr', ['Shared stash, tab 2'], [], undefined, undefined],
      [7000, 'ring.dbr', ['Worn in the game'], [], undefined, 500],
      [8000, 'potion.dbr', [], ['Bag 1'], undefined, undefined],
      [9000, 'potion.dbr', ['Bag 1'], ['Bag 1', 'Your stash, tab 1'], -1, undefined],
    ],
  );
  assert.deepEqual(l.sessions, [{ start: 1000, end: 9000 }]);
  assert.deepEqual(goneItems(l, 0).map((g) => g.ref.base).sort(), ['records/ring.dbr', 'records/sword.dbr']);
  // the hardcore stash belongs to hardcore characters only
  assert.deepEqual(Object.keys(ledgerFromWatcher(lines, { name: 'Cid', hardcore: true }).items), ['records/hc.dbr']);
  // gone and back in the same place within the window: nothing happened; an item nothing is known of leaves no trace
  const still = ledgerFromWatcher([{ t: 1000, what: 'start' }, line(1000, 'initial', 'records/a.dbr', {}, { 'Ann: Bag 1': 1 }), line(2000, 'gone', 'records/a.dbr', { 'Ann: Bag 1': 1 }, {}), line(2500, 'back', 'records/a.dbr', {}, { 'Ann: Bag 1': 1 }), { t: 99 * MIN, what: 'found', key: 'records/x.dbr', from: {}, to: { 'Ann: Bag 1': 1 }, item: null }], { name: 'Ann', hardcore: false });
  assert.deepEqual(still.events, []);
  assert.deepEqual(still.sessions, [{ start: 1000, end: 2500 }]);
  // lines that are not lines are passed over
  assert.equal(parseWatcherLines('{"t":1,"what":"start"}\n{"t":2,"wh\n\n[1]\nnull\n{"t":3,"what":"found","key":"k"}\n').length, 2);
});

test('watcher record: joined to the app\'s own record', () => {
  const own: Ledger = newLedger();
  own.started = 1000;
  own.sessions = [{ start: 1000, end: 2000 }, { start: 50 * MIN, end: 100 * MIN }];
  own.items = {
    'records/old.dbr': { key: 'records/old.dbr', item: item('records/old.dbr'), first: 1500, last: 1800, places: {} },
    'records/kept.dbr': { key: 'records/kept.dbr', item: item('records/kept.dbr'), first: 1600, last: 100 * MIN, places: { 'Bag 1': 1 } },
  };
  own.events = [
    { at: 1500, key: 'records/old.dbr', from: [], to: ['Bag 1'] },
    { at: 1600, key: 'records/kept.dbr', from: [], to: ['Bag 1'] },
    { at: 1800, key: 'records/old.dbr', from: ['Bag 1'], to: [] },
    { at: 95 * MIN, key: 'records/kept.dbr', from: ['Bag 1'], to: ['Bag 2'] },
  ];
  const start = 90 * MIN;
  const w = ledgerFromWatcher([{ t: start, what: 'start' }, line(start, 'initial', 'records/kept.dbr', {}, { 'Ann: Bag 1': 1 }), line(start + MIN, 'found', 'records/new.dbr', {}, { 'Ann: Bag 1': 1 })], { name: 'Ann', hardcore: false });
  const j = joinLedgers(own, w);
  assert.equal(j.started, 1000);
  // the app's events before the watcher began, the watcher's after; the app's later ones are left out
  assert.deepEqual(j.events.map((e) => [e.at, e.key.slice(8)]), [[1500, 'old.dbr'], [1600, 'kept.dbr'], [1800, 'old.dbr'], [start + MIN, 'new.dbr']]);
  // found while the app was looking: not "there when the record began"
  assert.equal(j.items['records/kept.dbr'].first, 1600);
  assert.equal(j.items['records/kept.dbr'].initial, undefined);
  assert.deepEqual(j.items['records/old.dbr'].places, {});
  // the stretch of play that runs over the join is one session
  assert.deepEqual(j.sessions, [{ start: 1000, end: 2000 }, { start: 50 * MIN, end: start + MIN }]);
  assert.ok(start - 2000 > SESSION_GAP);
  // what the app saw in a save newer than the watcher's record stands until that record arrives
  const early = joinLedgers(own, w, 93 * MIN);
  assert.deepEqual(early.events.map((e) => [e.at, e.key.slice(8)]).slice(-2), [[start + MIN, 'new.dbr'], [95 * MIN, 'kept.dbr']]);
  assert.deepEqual(early.items['records/kept.dbr'].places, { 'Bag 1': 1 });
  assert.equal(early.items['records/kept.dbr'].first, 1600);
  assert.equal(joinLedgers(own, newLedger()), own);
  assert.equal(joinLedgers(newLedger(), w), w);
});

test('watcher record: the copy on this machine fetches only what was added', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'grimsim-watch-')), 'sub', 'items.jsonl');
  let remote = '{"t":1,"what":"start"}\n{"t":2,"what":"found","key":"a"}\n{"t":3,"wh';
  const asked: number[] = [];
  const fetch = async (_s: unknown, _p: string, offset: number) => {
    asked.push(offset);
    const b = Buffer.from(remote);
    return { size: b.length, data: b.subarray(offset) };
  };
  const src = { host: 'h', user: 'u', saveDir: '/s' };
  const m = new WatcherMirror(file, fetch);
  await m.refresh(src);
  // the line still being written waits
  assert.equal(m.lines.length, 2);
  remote += 'at":"gone","key":"a"}\n';
  await Promise.all([m.refresh(src), m.refresh(src)]);
  assert.equal(m.lines.length, 3);
  // the copy is short: its whole length is asked for again, to see that the record is still the same one
  assert.deepEqual(asked, [0, 0]);
  assert.equal(readFileSync(file, 'utf8'), remote);
  // a new server reads its copy and asks only for the rest
  const again = new WatcherMirror(file, fetch);
  await again.refresh(src);
  assert.equal(again.lines.length, 3);
  assert.equal(asked[2], 0);
  // begun again over there: fetched whole
  remote = '{"t":9,"what":"start"}\n';
  await again.refresh(src);
  assert.deepEqual(again.lines.map((l) => l.t), [9]);
  assert.equal(readFileSync(file, 'utf8'), remote);
  // no watcher there: nothing, and nothing wrong
  const none = new WatcherMirror(join(file, '..', 'none.jsonl'), async () => ({ size: -1, data: Buffer.alloc(0) }));
  await none.refresh(src);
  assert.equal(none.error, '');
  assert.equal(none.lines.length, 0);
  // a failure is told, and the lines stay
  const bad = new WatcherMirror(file, async () => Promise.reject(new Error('no route')));
  await bad.refresh(src);
  assert.equal(bad.error, 'no route');
  assert.equal(bad.lines.length, 1);
  // a long record: only its end is asked for again
  const many = Array.from({ length: 40 }, (_, i) => `{"t":${100 + i},"what":"found","key":"k${i}"}`).join('\n') + '\n';
  remote = many;
  asked.length = 0;
  const long = new WatcherMirror(join(file, '..', 'long.jsonl'), fetch);
  await long.refresh(src);
  remote += '{"t":200,"what":"gone","key":"k0"}\n';
  await long.refresh(src);
  assert.deepEqual(asked, [0, Buffer.byteLength(many) - 256]);
  assert.equal(long.lines.length, 41);
  assert.equal(readFileSync(long.file, 'utf8'), remote);
  // another record of the same length or longer is told apart by its end, and fetched whole
  remote = many.replace(/found/g, 'moved') + '{"t":300,"what":"gone","key":"k1"}\n{"t":301,"what":"gone","key":"k2"}\n';
  await long.refresh(src);
  assert.equal(long.lines.length, 42);
  assert.ok(long.lines.every((l) => l.what !== 'found'));
  assert.equal(readFileSync(long.file, 'utf8'), remote);
  // a copy a crash cut short is trimmed to its last whole line before more is added
  writeFileSync(long.file, remote + '{"t":9,"wh');
  const cut = new WatcherMirror(long.file, fetch);
  remote += '{"t":400,"what":"gone","key":"k3"}\n';
  await cut.refresh(src);
  assert.equal(readFileSync(long.file, 'utf8'), remote);
  assert.equal(cut.lines.length, 43);
  // the record is gone over there: the copy is emptied
  const gone = new WatcherMirror(long.file, async () => ({ size: -1, data: Buffer.alloc(0) }));
  await gone.refresh(src);
  assert.equal(gone.lines.length, 0);
  assert.equal(readFileSync(long.file, 'utf8'), '');
  // a copy that cannot be read is told, and read once it can be
  const dir = join(file, '..');
  const unread = new WatcherMirror(dir, fetch);
  unread.load();
  assert.match(unread.error, /cannot read/);
  await unread.refresh(src);
  assert.equal(unread.lines.length, 0);
});
