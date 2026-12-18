import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BuildStore, buildProblem } from '../src/server/builds.ts';
import type { Build } from '../src/core/engine/types.ts';

const build = (): Build => ({ name: 'x', level: 10, physique: 50, cunning: 50, spirit: 50, baseHealth: 250, baseEnergy: 250, skills: { 'records/a.dbr': 3 }, devotionLevels: {}, bindings: {}, equipment: { head: { base: 'records/h.dbr', seed: 5 } }, difficulty: 2, toggles: {} });

test('buildProblem accepts a build and names what is wrong with a bad one', () => {
  assert.equal(buildProblem(build()), undefined);
  assert.match(buildProblem(null)!, /object/);
  assert.match(buildProblem([])!, /object/);
  assert.match(buildProblem({ ...build(), level: '10' })!, /level/);
  assert.match(buildProblem({ ...build(), level: NaN })!, /level/);
  assert.match(buildProblem({ ...build(), difficulty: 3 })!, /difficulty/);
  assert.match(buildProblem({ ...build(), skills: { a: 'x' } })!, /skills/);
  assert.match(buildProblem({ ...build(), skills: [] })!, /skills/);
  assert.match(buildProblem({ ...build(), toggles: { a: 1 } })!, /toggles/);
  assert.match(buildProblem({ ...build(), equipment: { nose: { base: 'a' } } })!, /slot/);
  assert.match(buildProblem({ ...build(), equipment: { head: {} } })!, /base/);
  assert.match(buildProblem({ ...build(), equipment: { head: { base: 'a', prefix: 3 } } })!, /prefix/);
  assert.match(buildProblem({ ...build(), equipment: { head: { base: 'a', seed: 'oops' } } })!, /seed/);
  assert.match(buildProblem({ ...build(), equipment: { head: { base: 'a', seed: null } } })!, /seed/);
  assert.equal(buildProblem({ ...build(), equipment: { head: { base: 'a' } } }), undefined);
});

test('a real save turns into a build that passes', { skip: !existsSync('data/save/main/_Roon/player.gdc') }, async () => {
  const { parseCharacter } = await import('../src/core/save/parse.ts');
  const { buildFromSave } = await import('../src/core/engine/build.ts');
  const b = buildFromSave(parseCharacter(readFileSync('data/save/main/_Roon/player.gdc')));
  assert.equal(buildProblem(JSON.parse(JSON.stringify(b))), undefined);
});

test('saved builds survive a new store, can be overwritten and removed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grimsim-builds-'));
  try {
    const store = new BuildStore(join(dir, 'builds'));
    assert.deepEqual(store.list(), []);
    const a = store.put('First', build(), 'Roon');
    assert.match(a.id, /^[0-9a-f]{12}$/);
    const again = new BuildStore(join(dir, 'builds'));
    assert.equal(again.get(a.id)!.name, 'First');
    assert.equal(again.get(a.id)!.build.name, 'First');
    assert.equal(again.get(a.id)!.from, 'Roon');
    const changed = build();
    changed.level = 50;
    const b = again.put('Renamed', changed, 'Roon', a.id);
    assert.equal(b.id, a.id);
    assert.equal(again.list().length, 1);
    assert.equal(again.get(a.id)!.build.level, 50);
    assert.throws(() => again.put('x', build(), undefined, 'ffffffffffff'), /unknown/);
    // ids that are not ours never reach the file system
    assert.equal(again.get('../../etc/passwd'), undefined);
    assert.equal(again.remove('../x'), false);
    // a damaged file is skipped, not fatal
    writeFileSync(join(dir, 'builds', 'aaaaaaaaaaaa.json'), '{not json');
    writeFileSync(join(dir, 'builds', 'bbbbbbbbbbbb.json'), JSON.stringify({ name: 'bad', build: { name: 'bad' } }));
    assert.equal(again.list().length, 1);
    assert.ok(again.remove(a.id));
    assert.equal(again.get(a.id), undefined);
    assert.ok(!readdirSync(join(dir, 'builds')).some((f) => f.endsWith('.tmp')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('free names for copies and the compare columns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'grimsim-builds-'));
  try {
    const store = new BuildStore(join(dir, 'builds'));
    // nothing stored yet: no columns, and reading them does not create anything
    assert.deepEqual(store.columns(), []);
    assert.equal(store.freeName('Roon (edited)'), 'Roon (edited)');
    store.put('Roon (edited)', build());
    assert.equal(store.freeName('roon (EDITED)'), 'roon (EDITED) 2');
    store.put('Roon (edited) 2', build());
    assert.equal(store.freeName('Roon (edited)'), 'Roon (edited) 3');
    // the number fits inside the 80 characters a name may have
    const long = 'x'.repeat(80);
    store.put(long, build());
    assert.equal(store.freeName(long).length, 80);
    assert.ok(store.freeName(long).endsWith(' 2'));

    store.setColumns(['local:main/_Roon', 'saved:abc']);
    assert.deepEqual(new BuildStore(join(dir, 'builds')).columns(), ['local:main/_Roon', 'saved:abc']);
    // the columns file is not mistaken for a build, and a damaged one reads as empty
    assert.equal(store.list().length, 3);
    writeFileSync(join(dir, 'builds', 'compare.json'), '{"columns": [1, "a", null]}');
    assert.deepEqual(store.columns(), ['a']);
    writeFileSync(join(dir, 'builds', 'compare.json'), 'nope');
    assert.deepEqual(store.columns(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pins: pinning, unpinning whatever the case, newest first, kept in the file', async () => {
  const { PinStore } = await import('../src/server/pins.ts');
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const file = join(mkdtempSync(join(tmpdir(), 'grimsim-pins-')), 'deep', 'pins.json');
  const s = new PinStore(file);
  assert.deepEqual(s.list(), []);
  const pin = (record: string) => ({ record, name: record, type: 'ring', rarity: 'Epic', level: 50 });
  s.set(pin('records/a.dbr'), true);
  s.set(pin('records/b.dbr'), true);
  // pinned again: once in the list
  assert.deepEqual(s.set(pin('Records/A.dbr'), true).map((p) => p.record), ['Records/A.dbr', 'records/b.dbr']);
  assert.deepEqual(new PinStore(file).set(pin('RECORDS/B.DBR'), false).map((p) => p.record), ['Records/A.dbr']);
  // a file written by hand with fields missing or of the wrong kind: read with safe values, never as it is
  const { writeFileSync } = await import('node:fs');
  writeFileSync(file, JSON.stringify({ pins: [{ record: 'records/c.dbr', name: 'C' }, { record: 5 }, null, { record: 'records/d.dbr', type: {}, level: 'x' }] }));
  assert.deepEqual(new PinStore(file).list(), [
    { record: 'records/c.dbr', name: 'C', type: '', rarity: '', level: 0, added: 0 },
    { record: 'records/d.dbr', name: '', type: '', rarity: '', level: 0, added: 0 },
  ]);
});

test('a new character, and attribute points as the game counts them', async () => {
  const { newBuild, applyPoints, pointsOf, clampLevel } = await import('../src/core/newbuild.ts');
  const b = newBuild('Fresh', 250);
  assert.equal(b.level, 100);
  assert.equal(buildProblem(b), undefined);
  assert.deepEqual([b.physique, b.cunning, b.spirit, b.baseHealth, b.baseEnergy], [50, 50, 50, 250, 250]);
  // a level 65 character of the user's: 35, 13 and 15 points give 330/154/170, 1234 health and 490 energy
  applyPoints(b, { physique: 35, cunning: 13, spirit: 15 });
  assert.deepEqual([b.physique, b.cunning, b.spirit, b.baseHealth, b.baseEnergy], [330, 154, 170, 1234, 490]);
  assert.deepEqual(pointsOf(b), { physique: 35, cunning: 13, spirit: 15 });
  applyPoints(b, { physique: -3, cunning: NaN, spirit: 1.9 });
  assert.deepEqual(pointsOf(b), { physique: 0, cunning: 0, spirit: 1 });
  assert.deepEqual([clampLevel(0), clampLevel(NaN), clampLevel(57.8)], [1, 1, 57]);
  // one attribute changed on values that are not whole points: the others, and what health was there, stay
  const { setAttributePoints } = await import('../src/core/newbuild.ts');
  const odd = { ...newBuild('Odd', 10), physique: 54, baseHealth: 300 };
  setAttributePoints(odd, 'spirit', 1);
  assert.deepEqual([odd.physique, odd.cunning, odd.spirit, odd.baseHealth, odd.baseEnergy], [54, 50, 58, 312, 266]);
  setAttributePoints(odd, 'spirit', 0);
  assert.deepEqual([odd.spirit, odd.baseHealth, odd.baseEnergy], [50, 300, 250]);
});
