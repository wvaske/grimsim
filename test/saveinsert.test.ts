import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addItem, blankItem, Enc, encodeItem, freeCells, tableOf } from '../src/core/save/insert.ts';
import { parseCharacter, parseStash, type ItemSpan } from '../src/core/save/parse.ts';
import type { SaveItem } from '../src/core/save/types.ts';
import { GameDB } from '../src/core/gamedb.ts';
import { ascendInfo, rollAscended, rollDrop, rollInfo } from '../src/core/roll.ts';
import { addToSave, places } from '../src/server/savewrite.ts';

/** A shared stash file made here, in the game's format: `tabs` lists of items in tabs of 8 by 16 cells. */
function stashFile(key: number, tabs: SaveItem[][]): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32LE((key ^ 0x55555555) >>> 0);
  const e = new Enc(tableOf(head), key);
  const span = { newFmt: true, float: true } as ItemSpan;
  const block = (id: number, body: () => void) => {
    e.int(id);
    const at = e.out.length;
    const keyThere = e.key;
    e.still(0);
    body();
    const len = e.out.length - at - 4;
    const c = (len ^ keyThere) >>> 0;
    for (let i = 0; i < 4; i++) e.out[at + i] = (c >>> (8 * i)) & 0xff;
    e.still(0);
  };
  e.int(2);
  block(18, () => {
    e.int(11);
    e.still(0);
    e.str('');
    e.byte(1);
    e.int(tabs.length);
    for (const items of tabs) {
      block(0, () => {
        e.int(8);
        e.int(16);
        e.int(items.length);
        for (const it of items) encodeItem(e, it, span);
      });
    }
  });
  return Buffer.concat([head, Buffer.from(e.out)]);
}

const one = (): [number, number] => [1, 1];
const held = (base: string, x: number, y: number, more: Partial<SaveItem> = {}): SaveItem => ({ ...blankItem(base, more), seed: 12345, extra: [0, 0, 0, 0, 0], x, y });

test('an item is added to a stash tab and every other byte stays', () => {
  const tabs = [[held('records/items/a.dbr', 0, 0), held('records/items/b.dbr', 1, 0, { prefix: 'records/p.dbr', extra: ['records/asc.dbr', 0, 3, 0, 0] })], [], [held('records/items/c.dbr', 3, 3, { stack: 7 })]];
  const file = stashFile(0x1234abcd, tabs);
  assert.deepEqual(
    parseStash(file).tabs.map((t) => t.items),
    tabs,
  );
  for (const index of [0, 1, 2]) {
    const spans: ItemSpan[] = [];
    parseStash(file, spans);
    const added = addItem(file, { kind: 'shared', index }, blankItem('records/items/new.dbr', { suffix: 'records/s.dbr', stack: 2 }), one);
    const after = parseStash(added.data);
    const want = tabs.map((t) => [...t]);
    want[index].push(added.item);
    assert.deepEqual(
      after.tabs.map((t) => t.items),
      want,
    );
    assert.equal(added.item.base, 'records/items/new.dbr');
    assert.equal(added.item.suffix, 'records/s.dbr');
    assert.equal(added.item.stack, 2);
    assert.ok(added.item.seed > 0 && added.item.seed < 0x80000000 && added.item.augmentSeed < 0x80000000);
    // not on top of anything
    assert.ok(!tabs[index].some((t) => t.x === added.item.x && t.y === added.item.y));
    // the file is the same before the list, but for block lengths, and byte for byte after it
    const s = spans[index];
    const grown = added.data.length - file.length;
    assert.ok(added.data.subarray(s.endPos + grown).equals(file.subarray(s.endPos)));
    let differ = 0;
    for (let i = 0; i < s.countPos; i++) if (added.data[i] !== file[i]) differ++;
    assert.ok(differ <= 8, `${differ} bytes differ before the list`);
  }
});

test('free cells go around what is there, by size', () => {
  const span = { w: 4, h: 3, items: [held('big', 0, 0), held('small', 3, 2)] } as ItemSpan;
  const sizeOf = (b: string): [number, number] | undefined => (b === 'big' ? [2, 2] : b === 'small' ? [1, 1] : undefined);
  assert.deepEqual(freeCells(span, [2, 2], sizeOf), [[2, 0]]);
  assert.deepEqual(freeCells(span, [1, 1], sizeOf).length, 12 - 5);
  assert.throws(() => freeCells({ ...span, items: [held('odd', 0, 0)] } as ItemSpan, [1, 1], sizeOf), /size of odd/);
  // a full tab has no room, and says so
  const full = stashFile(7, [Array.from({ length: 8 * 16 }, (_, i) => held('records/x.dbr', i % 8, Math.floor(i / 8)))]);
  assert.throws(() => addItem(full, { kind: 'shared', index: 0 }, blankItem('records/y.dbr'), one), /no room/);
  assert.throws(() => addItem(full, { kind: 'shared', index: 3 }, blankItem('records/y.dbr'), one), /no such bag or tab/);
});

test('a save file is replaced only after a copy of the old one is kept', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'grimsim-save-'));
  try {
    const file = stashFile(99, [[held('records/items/a.dbr', 0, 0)]]);
    writeFileSync(join(dir, 'transfer.gst'), file);
    const done = await addToSave({ root: dir, rel: 'transfer.gst' }, { kind: 'shared', index: 0 }, blankItem('records/items/new.dbr'), one, join(dir, 'backups'));
    assert.ok(readFileSync(done.backup).equals(file));
    assert.deepEqual(
      parseStash(readFileSync(join(dir, 'transfer.gst'))).tabs[0].items.map((i) => i.base),
      ['records/items/a.dbr', 'records/items/new.dbr'],
    );
    assert.deepEqual(readdirSync(dir).sort(), ['backups', 'transfer.gst']);
    await assert.rejects(addToSave({ root: dir, rel: '../outside.gst' }, { kind: 'shared', index: 0 }, blankItem('records/items/new.dbr'), one, join(dir, 'backups')), /invalid save path/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const SAVE = process.env.GD_SAVE ?? 'data/save';
test('real saves take an item in a bag, the stash and the shared stash', { skip: !existsSync(`${SAVE}/main`) }, () => {
  for (const d of readdirSync(`${SAVE}/main`)) {
    const f = `${SAVE}/main/${d}/player.gdc`;
    if (!existsSync(f)) continue;
    const file = readFileSync(f);
    const before = parseCharacter(file);
    for (const place of [{ kind: 'bag', index: 0 }, { kind: 'stash', index: 0 }] as const) {
      const added = addItem(file, place, blankItem('records/items/materia/compb_kilriansoul.dbr'), one);
      const after = parseCharacter(added.data);
      assert.deepEqual(after.warnings, before.warnings);
      assert.deepEqual(after.skills, before.skills);
      const list = place.kind === 'bag' ? after.inventory!.sacks[0] : after.stash![0].items;
      assert.equal(list[list.length - 1].base, 'records/items/materia/compb_kilriansoul.dbr');
    }
  }
  if (existsSync(`${SAVE}/transfer.gst`)) {
    const file = readFileSync(`${SAVE}/transfer.gst`);
    const added = addItem(file, { kind: 'shared', index: 0 }, blankItem('records/items/materia/compb_kilriansoul.dbr'), one);
    assert.equal(parseStash(added.data).tabs[0].items.length, parseStash(file).tabs[0].items.length + 1);
    const roon = `${SAVE}/main/_Roon/player.gdc`;
    if (existsSync(roon)) assert.ok(places(roon, `${SAVE}/transfer.gst`, [1, 1], one).some((p) => p.place.kind === 'shared' && p.room > 0));
  }
});

const GAME = process.env.GD_GAME ?? 'data/game';
test('drops are rolled from the loot tables', { skip: !existsSync(`${GAME}/database/database.arz`) }, () => {
  const db = new GameDB(GAME);
  const ring = 'records/items/gearaccessories/rings/a008_ring02.dbr';
  const info = rollInfo(db, ring);
  assert.ok(info.tables > 0 && info.prefixes.length > 10 && info.suffixes.length > 10);
  const sum = (l: { chance: number }[]) => l.reduce((a, b) => a + b.chance, 0);
  assert.ok(sum(info.prefixes) <= 1.0001 && sum(info.suffixes) <= 1.0001 && info.plain >= 0 && info.plain < 1);
  const pre = new Set(info.prefixes.map((a) => a.record));
  const suf = new Set(info.suffixes.map((a) => a.record));
  let plain = 0;
  for (let i = 0; i < 400; i++) {
    const d = rollDrop(db, ring);
    assert.ok(!d.prefix || pre.has(d.prefix));
    assert.ok(!d.suffix || suf.has(d.suffix));
    if (!d.prefix && !d.suffix) plain++;
  }
  assert.ok(Math.abs(plain / 400 - info.plain) < 0.12, `plain ${plain / 400} against ${info.plain}`);
  // a wish is kept, and the other side is still rolled
  const rare = info.suffixes.find((a) => a.rare)!;
  for (let i = 0; i < 20; i++) assert.equal(rollDrop(db, ring, { suffix: rare.record }).suffix, rare.record);
  assert.deepEqual(rollDrop(db, ring, { prefix: 'none', suffix: 'none' }), { prefix: '', suffix: '' });
  assert.throws(() => rollDrop(db, ring, { prefix: 'records/items/lootaffixes/prefix/nothing.dbr' }), /no drop/);
  // a component has no affixes: a drop of it is just the component
  const soul = rollInfo(db, 'records/items/materia/compb_kilriansoul.dbr');
  assert.equal(soul.prefixes.length + soul.suffixes.length, 0);
  assert.deepEqual(rollDrop(db, 'records/items/materia/compb_kilriansoul.dbr'), { prefix: '', suffix: '' });
});

test('real saves: reputation with every faction is read whole', { skip: !existsSync(`${SAVE}/main`) }, () => {
  let read = 0;
  for (const dir of readdirSync(`${SAVE}/main`)) {
    const f = `${SAVE}/main/${dir}/player.gdc`;
    if (!existsSync(f)) continue;
    const c = parseCharacter(readFileSync(f));
    assert.ok(!c.warnings.some((w) => w.startsWith('block 13')), c.warnings.join('; '));
    assert.ok(c.factions && c.factions.length > 20);
    for (const x of c.factions!) assert.ok(Number.isFinite(x.value) && Math.abs(x.value) <= 25000);
    read++;
  }
  assert.ok(read > 0);
});

test('ascended bonuses: by the formula of the item rarity, held to classes when asked, and counted when worn', { skip: !existsSync(`${GAME}/database/database.arz`) }, async () => {
  const db = new GameDB(GAME);
  const head = 'records/items/gearhead/d113_head.dbr';
  const sum = (l: { chance: number }[]) => l.reduce((a, b) => a + b.chance, 0);
  const all = ascendInfo(db, head);
  assert.ok(all.can && all.list.length > 20 && all.classes.length === 10);
  assert.ok(Math.abs(sum(all.list) - 1) < 1e-9 && Math.abs(all.general + all.ofClass - 1) < 1e-9);
  assert.ok(Math.abs(sum(all.list.filter((e) => e.group === 'general')) - all.general) < 1e-9);
  assert.ok(all.list.every((e) => e.label && !/records\//.test(e.label) && (e.group === 'general') === !e.cls));
  // held to two classes: the general bonuses stay, with the same share
  const two = ascendInfo(db, head, ['Necromancer', 'occultist']);
  assert.ok(two.list.length < all.list.length && Math.abs(sum(two.list) - 1) < 1e-9 && two.general === all.general);
  assert.deepEqual([...new Set(two.list.filter((e) => e.cls).map((e) => e.cls))].sort(), ['Necromancer', 'Occultist']);
  assert.equal(two.classes.length, 10);
  // a class no bonus belongs to leaves only the general ones
  const none = ascendInfo(db, head, ['Nobody']);
  assert.ok(none.list.length > 0 && none.list.every((e) => e.group === 'general') && none.general === 1);
  // a roll is one of the list, and the ends of the range are in it
  const records = new Set(two.list.map((e) => e.record));
  for (const x of [0, 0.3, 0.6, 0.999999]) assert.ok(records.has(rollAscended(two, () => x)!));
  assert.equal(rollAscended(two, () => 0), two.list[0].record);
  // what cannot be ascended
  assert.equal(ascendInfo(db, 'records/items/gearrelic/d001_relic.dbr').can, false);
  assert.equal(ascendInfo(db, 'records/nothing.dbr').can, false);
  assert.equal(rollAscended(ascendInfo(db, 'records/nothing.dbr')), undefined);
  // worn, the bonus is a part of the item with its lines
  const { simulate } = await import('../src/core/engine/sim.ts');
  const { newBuild } = await import('../src/core/newbuild.ts');
  const general = all.list.find((e) => e.group === 'general')!;
  const b = newBuild('t', 100);
  b.equipment.head = { base: head, ascendant: general.record };
  const part = simulate(db, b).items.find((i) => i.slot === 'head')!.parts.find((p) => p.role === 'ascended affix');
  assert.ok(part && part.lines.length > 0);
});
