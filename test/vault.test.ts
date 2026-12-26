import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Accounts } from '../src/server/accounts.ts';
import { savePath, Vault, VaultError } from '../src/server/vault.ts';
import { parseStash } from '../src/core/save/parse.ts';
import { sameCopyKey } from '../src/core/seen.ts';
import { held, one, stashFile } from './stashfile.ts';

const sha = (d: Buffer) => createHash('sha256').update(d).digest('hex');
const bases = (d: Buffer, tab = 0) => parseStash(d).tabs[tab].items.map((i) => i.base.split('/').pop());
const refuses = (fn: () => unknown, status: number, text?: RegExp) => assert.throws(fn, (e) => e instanceof VaultError && e.status === status && (!text || text.test(e.message)));

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'grimsim-vault-'));
  const a = new Accounts(':memory:');
  const wes = await a.signup('wes', 'a long password', a.invite(undefined), '1.1.1.1');
  const ann = await a.signup('ann', 'a long password', a.invite(wes), '1.1.1.1');
  const v = new Vault(a.db);
  const at = (u: { id: number }) => ({ save: join(dir, String(u.id), 'save'), backups: join(dir, String(u.id), 'backups') });
  return { dir, v, wes, ann, at, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const A = held('records/items/a.dbr', 0, 0, { seed: 11 });
const B = held('records/items/b.dbr', 1, 0, { seed: 22, prefix: 'records/p.dbr' });
const C = held('records/items/c.dbr', 2, 0, { seed: 33 });
const pick = (it: typeof A) => ({ key: sameCopyKey(it), x: it.x!, y: it.y! });
const shared = (index: number) => ({ kind: 'shared' as const, index });

test('only save files are kept, under their own names', () => {
  assert.equal(savePath('transfer.gst'), 'transfer.gst');
  assert.equal(savePath('main/_Roon/player.gdc'), 'main/_Roon/player.gdc');
  for (const bad of ['../x', 'main/../player.gdc', 'main/a/b/player.gdc', 'main/_Roon/player.gdc.bak', '/etc/passwd', 'main/..\\x/player.gdc', 'transfer.gst/../../x', 7, undefined]) assert.equal(savePath(bad), undefined);
});

test('a save is sent, an item goes to storage, and the changed save waits until the machine has it', async () => {
  const { v, wes, at, done } = await setup();
  try {
    const { save, backups } = at(wes);
    const file = stashFile(77, [[A, B, C], []]);
    assert.deepEqual(v.receive(wes.id, save, backups, 'transfer.gst', file, one), { state: 'taken', pending: false, notes: [] });
    refuses(() => v.receive(wes.id, save, backups, 'transfer.gst', Buffer.from('not a save at all, just text'), one), 400);
    refuses(() => v.receive(wes.id, save, backups, '../transfer.gst', file, one), 400);
    assert.equal(v.files(wes.id, save)[0].pending, false);

    const id = v.put(wes.id, save, backups, 'transfer.gst', shared(0), pick(B), 'Shared stash', one);
    assert.deepEqual(bases(v.read(save, 'transfer.gst')).sort(), ['a.dbr', 'c.dbr']);
    const st = v.files(wes.id, save)[0];
    assert.equal(st.pending, true);
    assert.equal(st.changes.length, 1);
    // in storage, but not to be used until the machine has the save without it
    assert.equal(v.storageOf(wes.id)[0].leaving, 'transfer.gst');
    refuses(() => v.take(wes.id, save, backups, id, 'transfer.gst', shared(1), one), 409, /not been taken back/);
    // the machine sends the old file again: nothing new, the change still waits
    assert.equal(v.receive(wes.id, save, backups, 'transfer.gst', file, one).state, 'waiting');
    // a wrong hash confirms nothing
    assert.equal(v.taken(wes.id, save, 'transfer.gst', sha(file)), false);
    assert.equal(v.taken(wes.id, save, 'transfer.gst', st.hash), true);
    assert.equal(v.files(wes.id, save)[0].pending, false);
    assert.equal(v.storageOf(wes.id)[0].leaving, undefined);

    // and out of storage into another tab: the same item, with its seed
    const back = v.take(wes.id, save, backups, id, 'transfer.gst', shared(1), one);
    assert.equal(back.seed, 22);
    assert.equal(back.prefix, 'records/p.dbr');
    assert.deepEqual(bases(v.read(save, 'transfer.gst'), 1), ['b.dbr']);
    assert.deepEqual(v.storageOf(wes.id), []);
    refuses(() => v.take(wes.id, save, backups, id, 'transfer.gst', shared(1), one), 404);
    // a number is never given out twice: an old trade cannot come to show a newer item
    assert.ok(v.put(wes.id, save, backups, 'transfer.gst', shared(0), pick(A), '', one) > id);
    assert.equal(v.files(wes.id, save)[0].pending, true);
  } finally {
    done();
  }
});

test('a newer save from the machine gets the waiting changes again', async () => {
  const { v, wes, at, done } = await setup();
  try {
    const { save, backups } = at(wes);
    v.receive(wes.id, save, backups, 'transfer.gst', stashFile(77, [[A, B, C], []]), one);
    v.put(wes.id, save, backups, 'transfer.gst', shared(0), pick(B), 'Shared stash', one);
    // the player played on without taking the changed save: a new item, and B is still there
    const D = held('records/items/d.dbr', 3, 0, { seed: 44 });
    const newer = stashFile(78, [[A, B, C, D], []]);
    const r = v.receive(wes.id, save, backups, 'transfer.gst', newer, one);
    assert.equal(r.state, 'taken');
    assert.equal(r.pending, true);
    assert.deepEqual(bases(v.read(save, 'transfer.gst')).sort(), ['a.dbr', 'c.dbr', 'd.dbr']);
    assert.equal(v.storageOf(wes.id).length, 1);
    // once the machine sends the file as the server has it, all is settled
    assert.deepEqual(v.receive(wes.id, save, backups, 'transfer.gst', v.read(save, 'transfer.gst'), one), { state: 'same', pending: false, notes: [] });
    assert.equal(v.storageOf(wes.id)[0].leaving, undefined);
    // the old files are kept
    assert.ok(readFileSync(join(backups, (await import('node:fs')).readdirSync(backups)[0], 'transfer.gst')).length > 0);
  } finally {
    done();
  }
});

test('a change that cannot be made again to a newer save still waits, and the item stays held back', async () => {
  const { v, wes, at, done } = await setup();
  try {
    const { save, backups } = at(wes);
    v.receive(wes.id, save, backups, 'transfer.gst', stashFile(77, [[A, B, C], []]), one);
    const id = v.put(wes.id, save, backups, 'transfer.gst', shared(0), pick(B), '', one);
    // the player moved B to a tab where nothing plain lies beside it, and sent that
    const r = v.receive(wes.id, save, backups, 'transfer.gst', stashFile(79, [[A, C], [{ ...B, x: 0, y: 0 }]]), one);
    // nothing for the machine to fetch, but the item is in two places: the stored one stays held back
    assert.equal(r.pending, false);
    assert.equal(r.notes.length, 1);
    assert.equal(v.storageOf(wes.id)[0].leaving, 'transfer.gst');
    assert.equal(v.storageOf(wes.id)[0].stuck, true);
    refuses(() => v.take(wes.id, save, backups, id, 'transfer.gst', shared(0), one), 409);
    // saying the file was taken does not let it go
    assert.equal(v.taken(wes.id, save, 'transfer.gst', v.files(wes.id, save)[0].hash), true);
    assert.equal(v.storageOf(wes.id)[0].stuck, true);
    // a save where it can be taken out: it is, and once the machine has that file the stored one is free
    const r2 = v.receive(wes.id, save, backups, 'transfer.gst', stashFile(80, [[A, { ...B, x: 1, y: 0 }, C], []]), one);
    assert.equal(r2.pending, true);
    assert.deepEqual(bases(v.read(save, 'transfer.gst')).sort(), ['a.dbr', 'c.dbr']);
    assert.deepEqual([v.storageOf(wes.id)[0].leaving, v.storageOf(wes.id)[0].stuck], ['transfer.gst', undefined]);
    assert.equal(v.taken(wes.id, save, 'transfer.gst', v.files(wes.id, save)[0].hash), true);
    assert.equal(v.storageOf(wes.id)[0].leaving, undefined);
  } finally {
    done();
  }
});

test('an item in storage is taken out of whatever save it turns up in, also an old one sent again', async () => {
  const { v, wes, ann, at, done } = await setup();
  try {
    const { save, backups } = at(wes);
    const first = stashFile(77, [[A, B, C], []]);
    v.receive(wes.id, save, backups, 'transfer.gst', first, one);
    v.receive(wes.id, save, backups, 'transfer.gsh', stashFile(5, [[A, C], []]), one);
    const id = v.put(wes.id, save, backups, 'transfer.gst', shared(0), pick(B), '', one);
    // before syncing, the player moved B into another save file
    assert.equal(v.receive(wes.id, save, backups, 'transfer.gst', stashFile(78, [[A, C], []]), one).pending, false);
    const r = v.receive(wes.id, save, backups, 'transfer.gsh', stashFile(6, [[A, B, C], []]), one);
    assert.equal(r.pending, true);
    assert.deepEqual(bases(v.read(save, 'transfer.gsh')).sort(), ['a.dbr', 'c.dbr']);
    assert.equal(v.storageOf(wes.id)[0].leaving, 'transfer.gsh');
    assert.equal(v.taken(wes.id, save, 'transfer.gsh', v.files(wes.id, save).find((x) => x.path === 'transfer.gsh')!.hash), true);
    assert.equal(v.storageOf(wes.id)[0].leaving, undefined);
    // it is given away, and then the very first file is sent again (another machine, an old cloud copy)
    v.answer(ann.id, v.offer(wes.id, ann.id, [id], [], ''), 'accept');
    const again = v.receive(wes.id, save, backups, 'transfer.gst', first, one);
    assert.equal(again.pending, true);
    assert.deepEqual(bases(v.read(save, 'transfer.gst')).sort(), ['a.dbr', 'c.dbr']);
    assert.equal(v.storageOf(ann.id).length, 1);
    assert.equal(v.storageOf(ann.id)[0].leaving, undefined);
  } finally {
    done();
  }
});

test('putting an item into a save and taking it out again leaves nothing waiting', async () => {
  const { v, wes, at, done } = await setup();
  try {
    const { save, backups } = at(wes);
    v.receive(wes.id, save, backups, 'transfer.gst', stashFile(77, [[A, B, C], []]), one);
    const id = v.put(wes.id, save, backups, 'transfer.gst', shared(0), pick(B), '', one);
    const without = v.files(wes.id, save)[0].hash;
    v.taken(wes.id, save, 'transfer.gst', without);
    // into the save and out again, to the same place: the file is what the machine has
    const back = v.take(wes.id, save, backups, id, 'transfer.gst', shared(0), one);
    v.put(wes.id, save, backups, 'transfer.gst', shared(0), { key: pick(B).key, x: back.x!, y: back.y! }, '', one);
    const f = v.files(wes.id, save)[0];
    assert.deepEqual([f.hash, f.pending], [without, false]);
    assert.equal(v.storageOf(wes.id)[0].leaving, undefined);
    v.forget(wes.id, save, backups, 'transfer.gst');
  } finally {
    done();
  }
});

test('an item held back by two saves is free only when both are done with', async () => {
  const { v, wes, at, done } = await setup();
  try {
    const { save, backups } = at(wes);
    v.receive(wes.id, save, backups, 'transfer.gst', stashFile(77, [[A, B, C], []]), one);
    v.receive(wes.id, save, backups, 'transfer.gsh', stashFile(5, [[A, C], []]), one);
    v.put(wes.id, save, backups, 'transfer.gst', shared(0), pick(B), '', one);
    // the changed stash is not on the machine yet, and B turns up alone in a tab of another save, where it cannot be taken out
    v.receive(wes.id, save, backups, 'transfer.gsh', stashFile(6, [[A, C], [{ ...B, x: 0, y: 0 }]]), one);
    assert.equal(v.storageOf(wes.id)[0].stuck, true);
    // that save is sent again without it: the first save still holds the item back
    v.receive(wes.id, save, backups, 'transfer.gsh', stashFile(7, [[A, C], []]), one);
    assert.deepEqual([v.storageOf(wes.id)[0].leaving, v.storageOf(wes.id)[0].stuck], ['transfer.gst', undefined]);
    assert.equal(v.taken(wes.id, save, 'transfer.gst', v.files(wes.id, save).find((x) => x.path === 'transfer.gst')!.hash), true);
    assert.equal(v.storageOf(wes.id)[0].leaving, undefined);
    // a save that still has an item of the storage in it cannot be taken off the server
    v.receive(wes.id, save, backups, 'transfer.gsh', stashFile(8, [[A, C], [{ ...B, x: 0, y: 0 }]]), one);
    refuses(() => v.forget(wes.id, save, backups, 'transfer.gsh'), 409);
  } finally {
    done();
  }
});

test('an item that found no room and went back to storage is never put into that save again', async () => {
  const { v, wes, at, done } = await setup();
  try {
    const { save, backups } = at(wes);
    // B is two cells wide here, everything else one
    const size = (base: string): [number, number] => (base.endsWith('b.dbr') ? [2, 1] : [1, 1]);
    v.receive(wes.id, save, backups, 'transfer.gst', stashFile(77, [[A, { ...B, x: 2, y: 0 }, { ...C, x: 5, y: 0 }], []]), size);
    v.receive(wes.id, save, backups, 'transfer.gsh', stashFile(5, [[A, { ...C, seed: 77, x: 1, y: 0 }], []]), size);
    const id = v.put(wes.id, save, backups, 'transfer.gst', shared(0), { key: pick(B).key, x: 2, y: 0 }, '', size);
    v.taken(wes.id, save, 'transfer.gst', v.files(wes.id, save).find((x) => x.path === 'transfer.gst')!.hash);
    v.take(wes.id, save, backups, id, 'transfer.gst', shared(0), size);
    v.put(wes.id, save, backups, 'transfer.gst', shared(0), { key: pick(C).key, x: 5, y: 0 }, '', size);
    // a newer file: C still in it, and with C taken out one free cell, not the two B needs
    const fill = (n: number) => Array.from({ length: n }, (_, i) => held(`records/items/fill${i}.dbr`, i, 0, { seed: 900 + i }));
    const r = v.receive(wes.id, save, backups, 'transfer.gst', stashFile(82, [[...fill(2), { ...C, x: 2, y: 0 }]], 3, 1), size);
    assert.equal(r.pending, true);
    const b = v.storageOf(wes.id).find((x) => x.item.base.endsWith('b.dbr'))!;
    assert.ok(b);
    // B is taken into the other save; the first save, sent again with room, does not get it a second time
    v.take(wes.id, save, backups, b.id, 'transfer.gsh', shared(0), size);
    v.receive(wes.id, save, backups, 'transfer.gst', stashFile(83, [[A], []]), size);
    assert.deepEqual(bases(v.read(save, 'transfer.gst')), ['a.dbr']);
    assert.equal(bases(v.read(save, 'transfer.gsh')).filter((x) => x === 'b.dbr').length, 1);
  } finally {
    done();
  }
});

test('an item put into a save and taken out again before the machine had it is in storage once', async () => {
  const { v, wes, at, done } = await setup();
  try {
    const { save, backups } = at(wes);
    v.receive(wes.id, save, backups, 'transfer.gst', stashFile(77, [[A, B, C], []]), one);
    const id = v.put(wes.id, save, backups, 'transfer.gst', shared(0), pick(B), '', one);
    v.taken(wes.id, save, 'transfer.gst', v.files(wes.id, save)[0].hash);
    const put = v.take(wes.id, save, backups, id, 'transfer.gst', shared(0), one);
    v.put(wes.id, save, backups, 'transfer.gst', shared(0), { key: pick(B).key, x: put.x ?? 0, y: put.y ?? 0 }, '', one);
    // the machine sends a newer file that never had B
    const D = held('records/items/d.dbr', 3, 0, { seed: 44 });
    v.receive(wes.id, save, backups, 'transfer.gst', stashFile(81, [[A, C, D], []]), one);
    assert.deepEqual(bases(v.read(save, 'transfer.gst')).sort(), ['a.dbr', 'c.dbr', 'd.dbr']);
    assert.equal(v.storageOf(wes.id).length, 1);
    assert.equal(v.storageOf(wes.id)[0].leaving, undefined);
  } finally {
    done();
  }
});

test('files that are not saves, or are made to be costly, are turned away', async () => {
  const { v, wes, at, done } = await setup();
  try {
    const { save, backups } = at(wes);
    const good = stashFile(3, [[A]]);
    // cut short
    refuses(() => v.receive(wes.id, save, backups, 'transfer.gst', good.subarray(0, good.length - 9), one), 400);
    refuses(() => v.receive(wes.id, save, backups, 'transfer.gst', good.subarray(0, 12), one), 400);
    refuses(() => v.receive(wes.id, save, backups, 'transfer.gst', Buffer.alloc(0), one), 400);
    // a block that says it is four gigabytes long
    const long = Buffer.from(good);
    long.writeUInt32LE(0xffffffff, 8);
    const t = Date.now();
    refuses(() => v.receive(wes.id, save, backups, 'transfer.gst', long, one), 400);
    assert.ok(Date.now() - t < 500);
    assert.equal(savePath(`main/${'é'.repeat(100)}/player.gdc`) !== undefined, true);
    assert.equal(savePath(`main/${'é'.repeat(101)}/player.gdc`), undefined);
  } finally {
    done();
  }
});

test('what cannot be written back is not stored', async () => {
  const { v, wes, at, done } = await setup();
  try {
    const { save, backups } = at(wes);
    const fitted = held('records/items/f.dbr', 1, 0, { seed: 5, component: 'records/comp.dbr', componentSeed: 3 });
    const asc = held('records/items/g.dbr', 2, 0, { seed: 6, extra: ['records/asc.dbr', 0, 0, 0, 0] });
    v.receive(wes.id, save, backups, 'transfer.gst', stashFile(9, [[A, fitted, asc]]), one);
    refuses(() => v.put(wes.id, save, backups, 'transfer.gst', shared(0), pick(fitted), '', one), 409, /component/);
    refuses(() => v.put(wes.id, save, backups, 'transfer.gst', shared(0), pick(asc), '', one), 409, /ascended/);
    refuses(() => v.put(wes.id, save, backups, 'transfer.gst', shared(0), { key: 'nothing', x: 0, y: 0 }, '', one), 404);
    assert.equal(v.files(wes.id, save)[0].pending, false);
  } finally {
    done();
  }
});

test('a trade moves items between two players at once, or not at all', async () => {
  const { v, wes, ann, at, done } = await setup();
  try {
    const w = at(wes);
    const n = at(ann);
    v.receive(wes.id, w.save, w.backups, 'transfer.gst', stashFile(1, [[A, B, C]]), one);
    const E = held('records/items/e.dbr', 0, 0, { seed: 55 });
    const F = held('records/items/f.dbr', 1, 0, { seed: 66 });
    v.receive(ann.id, n.save, n.backups, 'transfer.gst', stashFile(2, [[E, F]]), one);
    const b = v.put(wes.id, w.save, w.backups, 'transfer.gst', shared(0), pick(B), '', one);
    const e = v.put(ann.id, n.save, n.backups, 'transfer.gst', shared(0), pick(E), '', one);
    // not while the saves they came out of are still on the way
    refuses(() => v.offer(wes.id, ann.id, [b], [], ''), 409);
    assert.deepEqual(v.othersStorage(wes.id), []);
    v.taken(wes.id, w.save, 'transfer.gst', v.files(wes.id, w.save)[0].hash);
    v.taken(ann.id, n.save, 'transfer.gst', v.files(ann.id, n.save)[0].hash);
    assert.deepEqual(v.othersStorage(wes.id).map((s) => s.id), [e]);

    refuses(() => v.offer(wes.id, ann.id, [e], [], ''), 404);
    refuses(() => v.offer(wes.id, wes.id, [b], [], ''), 400);
    refuses(() => v.offer(wes.id, ann.id, [], [], ''), 400);
    const t = v.offer(wes.id, ann.id, [b], [e], 'swap?');
    // what is offered is held
    refuses(() => v.take(wes.id, w.save, w.backups, b, 'transfer.gst', shared(0), one), 409, /offered/);
    refuses(() => v.offer(wes.id, ann.id, [b], [], ''), 409);
    // only the one it was offered to answers it; only the one who made it takes it back
    refuses(() => v.answer(wes.id, t, 'accept'), 404);
    refuses(() => v.answer(ann.id, t, 'cancel'), 404);
    assert.equal(v.answer(ann.id, t, 'accept'), 'done');
    assert.deepEqual(v.storageOf(wes.id).map((s) => [s.id, s.state]), [[e, 'stored']]);
    assert.deepEqual(v.storageOf(ann.id).map((s) => [s.id, s.state]), [[b, 'stored']]);
    refuses(() => v.answer(ann.id, t, 'accept'), 404);
    assert.equal(v.trades(wes.id)[0].state, 'done');

    // ann takes B into her save
    const got = v.take(ann.id, n.save, n.backups, b, 'transfer.gst', shared(0), one);
    assert.equal(got.seed, 22);

    // a trade whose asked-for item went away cannot be accepted, and declining gives the offer back
    const t2 = v.offer(ann.id, wes.id, [], [e], '');
    v.take(wes.id, w.save, w.backups, e, 'transfer.gst', shared(0), one);
    refuses(() => v.answer(wes.id, t2, 'accept'), 409);
    assert.equal(v.answer(wes.id, t2, 'decline'), 'declined');
  } finally {
    done();
  }
});
