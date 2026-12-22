import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { copyKey, describeSeen, seenCopies } from '../src/core/seen.ts';
import { blankItem, addItem } from '../src/core/save/insert.ts';
import { parseCharacter } from '../src/core/save/parse.ts';
import { GameDB } from '../src/core/gamedb.ts';
import type { WatcherLine } from '../src/core/watcherlog.ts';

const item = (more: object = {}) => blankItem('records/items/gearhead/b015e_head.dbr', { seed: 7, extra: [0, 0, 0, 0, 0], ...more });

test('seen copies: the app\'s record and the watcher\'s are joined, one copy once, the later look saying where it is', () => {
  const a = item({ prefix: 'records/p.dbr' });
  const b = item({ prefix: 'records/p.dbr', seed: 8 });
  const asc = item({ seed: 9, extra: ['records/asc.dbr', 0, 0, 0, 0] });
  const ledger = { items: { x: { item: a, first: 100, last: 200, places: { 'Roon: Bag 1': 1 } }, y: { item: asc, first: 50, initial: true, last: 60, places: {} } } };
  const lines: WatcherLine[] = [
    { t: 150, what: 'new', item: a, to: { 'Roon: Bag 1': 1 } },
    { t: 300, what: 'gone', item: a, to: {} },
    { t: 250, what: 'initial', item: b, to: { 'Shared stash': 1 } },
    { t: 260, what: 'broken', item: null },
  ];
  const m = seenCopies([ledger], lines);
  const list = m.get('records/items/gearhead/b015e_head.dbr')!;
  assert.equal(list.length, 3);
  const A = list.find((c) => c.key === copyKey(a))!;
  // found at 100 by the app's record, gone by the watcher's later look
  assert.deepEqual([A.first, A.last, A.places, A.initial], [100, 300, [], undefined]);
  const B = list.find((c) => c.key === copyKey(b))!;
  assert.deepEqual([B.places, B.initial], [['Shared stash'], true]);
  // an ascended copy is its own copy
  assert.notEqual(copyKey(asc), copyKey(item({ seed: 9 })));
  assert.equal(list[0].key, A.key);
});

const GAME = 'data/game';
const roon = 'data/save/main/_Roon/player.gdc';
test('real data: a seen copy is described with its affixes and how rare they are, and comes back with its own seed', { skip: !existsSync(`${GAME}/database/database.arz`) || !existsSync(roon) }, () => {
  const db = new GameDB(GAME);
  const it = item({ prefix: 'records/items/lootaffixes/prefix/ad016a_res_life_06.dbr', suffix: 'records/items/lootaffixes/suffix/b_ar105_ar_f.dbr', seed: 1236520443 });
  const [c] = seenCopies([{ items: { k: { item: it, first: 1, last: 2, places: {} } } }], []).get(it.base)!;
  const v = describeSeen(db, c, () => false);
  assert.equal(v.prefix!.rare, false);
  assert.equal(v.suffix!.rare, true);
  assert.ok(v.prefix!.name && !v.prefix!.name.includes('/') && v.name.includes(v.prefix!.name));
  assert.equal(v.held, false);
  assert.equal(v.ref.seed, 1236520443);
  // written into a save, it keeps the seed it had
  const data = readFileSync(roon);
  const size = (): [number, number] => [2, 2];
  let done: ReturnType<typeof addItem> | undefined;
  for (const index of [0, 1, 2, 3, 4]) {
    try {
      done = addItem(data, { kind: 'bag', index }, it, size, undefined, true);
      break;
    } catch {
      // no room or no way to end the list with this seed in that bag: the next is tried
    }
  }
  assert.ok(done, 'no bag could take the item with its own seed');
  assert.equal(done.item.seed, 1236520443);
  const back = parseCharacter(done.data).inventory!.sacks.flat().find((x) => x.seed === 1236520443 && x.base === it.base)!;
  assert.equal(back.suffix, it.suffix);
});
