import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { decodeTex, encodePng } from '../src/core/tex.ts';

const GAME = process.env.GD_GAME ?? 'data/game';

/** A TEX file holding an uncompressed DDS image. */
function tex(width: number, height: number, bpp: 3 | 4, pixels: number[]): Buffer {
  const b = Buffer.alloc(12 + 4 + 124 + pixels.length);
  b.write('TEX\u0002', 0, 'latin1');
  b.writeUInt32LE(4 + 124 + pixels.length, 8);
  b.write('DDSR', 12, 'latin1');
  const h = 16;
  b.writeUInt32LE(124, h);
  b.writeUInt32LE(height, h + 8);
  b.writeUInt32LE(width, h + 12);
  b.writeUInt32LE(0x40, h + 72 + 4);
  b.writeUInt32LE(bpp * 8, h + 72 + 12);
  Buffer.from(pixels).copy(b, h + 124);
  return b;
}

test('textures: uncompressed pixels decode to RGBA and encode to a valid PNG', () => {
  // stored blue, green, red, alpha
  const img = decodeTex(tex(2, 1, 4, [10, 20, 30, 40, 50, 60, 70, 80]));
  assert.deepEqual([...img.rgba], [30, 20, 10, 40, 70, 60, 50, 80]);
  assert.deepEqual([...decodeTex(tex(1, 1, 3, [1, 2, 3])).rgba], [3, 2, 1, 255]);
  const png = encodePng(img);
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  assert.equal(png.readUInt32BE(16), 2);
  assert.equal(png.readUInt32BE(20), 1);
  const idat = png.subarray(41, 41 + png.readUInt32BE(33));
  assert.deepEqual([...inflateSync(idat)], [0, 30, 20, 10, 40, 70, 60, 50, 80]);
});

test('textures: DXT5 alpha uses all sixteen 3-bit indices', () => {
  const b = Buffer.alloc(12 + 4 + 124 + 16);
  b.write('TEX\u0002', 0, 'latin1');
  b.write('DDSR', 12, 'latin1');
  const h = 16;
  b.writeUInt32LE(124, h);
  b.writeUInt32LE(4, h + 8);
  b.writeUInt32LE(4, h + 12);
  b.writeUInt32LE(4, h + 72 + 4);
  b.write('DXT5', h + 72 + 8, 'latin1');
  const p = h + 124;
  b[p] = 0; // alpha0
  b[p + 1] = 255; // alpha1
  // every index = 1 (binary 001 repeated): pixels all take alpha1
  Buffer.from([0x49, 0x92, 0x24, 0x49, 0x92, 0x24]).copy(b, p + 2);
  b.writeUInt16LE(0xffff, p + 8); // white
  b.writeUInt16LE(0xffff, p + 10);
  const img = decodeTex(b);
  for (let i = 0; i < 16; i++) assert.deepEqual([...img.rgba.subarray(i * 4, i * 4 + 4)], [255, 255, 255, 255], `pixel ${i}`);
  // index 10 alone set to 0 (alpha0 = 0)
  const bits = 0x249249249249n & ~(7n << 30n);
  for (let i = 0; i < 6; i++) b[p + 2 + i] = Number((bits >> BigInt(8 * i)) & 0xffn);
  const img2 = decodeTex(b);
  for (let i = 0; i < 16; i++) assert.equal(img2.rgba[i * 4 + 3], i === 10 ? 0 : 255, `pixel ${i}`);
});

test('textures: bad input is rejected', () => {
  assert.throws(() => decodeTex(Buffer.from('nope')));
  assert.throws(() => decodeTex(tex(4, 4, 4, [1, 2, 3, 4])), /shorter/);
});

test('game art and layouts', { skip: !existsSync(`${GAME}/resources/UI.arc`) && 'game art archives not present' }, async () => {
  const { GameDB } = await import('../src/core/gamedb.ts');
  const { Assets } = await import('../src/core/assets.ts');
  const { masteryLayouts, devotionLayout } = await import('../src/core/layout.ts');
  const db = new GameDB(GAME);
  const assets = new Assets(GAME);
  const png = assets.png('items/gearhead/bitmaps/a01_head001.tex');
  assert.ok(png && png.toString('latin1', 1, 4) === 'PNG');
  assert.equal(assets.png('items/no/such.tex'), undefined);
  assert.equal(assets.png('../../etc/passwd'), undefined);

  const masteries = masteryLayouts(db);
  assert.ok(masteries.length >= 6);
  const soldier = masteries.find((m) => m.name === 'Soldier')!;
  assert.equal(soldier.maxLevel, 50);
  const cadence = soldier.skills.find((s) => s.name === 'Cadence')!;
  assert.equal(cadence.maxLevel, 16);
  assert.equal(cadence.masteryLevel, 1);
  // a modifier points at the skill it changes
  assert.equal(soldier.skills.find((s) => s.name === 'Discord')!.parent, cadence.record);
  assert.ok(soldier.skills.some((s) => s.masteryLevel === 50));
  assert.ok(assets.read(cadence.icon));

  const dev = devotionLayout(db);
  assert.ok(dev.constellations.length > 80);
  const anvil = dev.constellations.find((c) => c.name === 'Anvil')!;
  assert.equal(anvil.stars.length, 5);
  assert.deepEqual(anvil.requires, { Ascendant: 1 });
  assert.equal(anvil.stars[0].after, undefined);
  assert.equal(anvil.stars[1].after, 0);
  assert.ok(anvil.stars[4].power);
  assets.close();
});

test('skills describe themselves with no points, pet modifiers included', { skip: !existsSync(`${GAME}/database/database.arz`) }, async () => {
  const { GameDB } = await import('../src/core/gamedb.ts');
  const { masteryLayouts } = await import('../src/core/layout.ts');
  const { skillLines } = await import('../src/core/engine/sim.ts');
  const db = new GameDB(GAME);
  const occultist = masteryLayouts(db).find((m) => m.name === 'Occultist')!;
  const ember = occultist.skills.find((s) => s.name === 'Ember Claw')!;
  assert.ok(ember.preview.length > 0, 'Ember Claw has lines');
  const rec = db.get(ember.record)!;
  // more points change the numbers
  assert.notDeepEqual(skillLines(db, rec, 10, { kind: 'skill', name: '' }).lines, ember.preview);
  // every pet modifier in every mastery has something to show
  for (const m of masteryLayouts(db)) for (const s of m.skills) if (/petmodifier/.test(s.record)) assert.ok(s.preview.length + s.petPreview.length > 0, s.record);
  const evilEye = occultist.skills.find((s) => s.name === "Dreeg's Evil Eye")!;
  assert.ok(evilEye.preview.length > 0);
});

test('skill links follow the row and hang transmuters off it', async () => {
  const { skillLinks } = await import('../src/core/skilllinks.ts');
  const node = (record: string, x: number, y: number, parent?: string) => ({ record, name: record, description: '', icon: '', x, y, circular: false, maxLevel: 1, ultimateLevel: 1, masteryLevel: 1, cls: '', parent, preview: [], petPreview: [] });
  const links = skillLinks([node('base', 100, 100), node('far', 400, 100, 'base'), node('mid', 200, 100, 'base'), node('trans', 300, 140, 'base'), node('beyond', 500, 60, 'base'), node('alone', 100, 300), node('orphan', 200, 300, 'missing')]);
  const of = (r: string) => links.find((l) => l.to.record === r)!;
  assert.equal(links.length, 4);
  // base -> mid -> far along the row
  assert.deepEqual([of('mid').x1, of('mid').x2], [120, 220]);
  assert.deepEqual([of('far').x1, of('far').x2], [220, 420]);
  // the transmuter drops straight onto the row's line
  assert.deepEqual([of('trans').x1, of('trans').y1, of('trans').x2, of('trans').y2], [320, 120, 320, 160]);
  // past the end of the row it goes to the nearest skill in it
  assert.deepEqual([of('beyond').x1, of('beyond').y1], [420, 120]);
});
