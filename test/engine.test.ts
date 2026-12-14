import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { runDamage, type Vec } from '../src/core/engine/damage.ts';
import type { Conversion, Source } from '../src/core/engine/types.ts';
import { GameDB } from '../src/core/gamedb.ts';
import { parseCharacter } from '../src/core/save/parse.ts';
import { buildFromSave } from '../src/core/engine/build.ts';
import { simulate } from '../src/core/engine/sim.ts';

const src = (name: string): Source => ({ kind: 'item', name });
const conv = (from: string, to: string, pct: number, name = 'x'): Conversion => ({ from, to, pct, source: src(name) });
const noBonus = () => ({ pct: 0, parts: [] });
const dmg = (o: Record<string, Vec>) => new Map(Object.entries(o));
const byType = (r: ReturnType<typeof runDamage>) => Object.fromEntries(r.lines.map((l) => [l.type, [l.finalMin, l.finalMax]]));

test('full conversion moves all damage and reports the flow with its source', () => {
  const r = runDamage(dmg({ Physical: [100, 200] }), [[], [conv('Physical', 'Life', 100, 'Gloves')]], noBonus);
  assert.deepEqual(byType(r), { Life: [100, 200], Physical: [0, 0] });
  assert.equal(r.flows.length, 1);
  assert.equal(r.flows[0].source.name, 'Gloves');
  assert.equal(r.flows[0].finalAvg, 150);
});

test('conversions over 100% in one stage are scaled proportionally', () => {
  const r = runDamage(dmg({ Physical: [100, 100] }), [[conv('Physical', 'Life', 100), conv('Physical', 'Aether', 100)]], noBonus);
  assert.deepEqual(byType(r), { Life: [50, 50], Aether: [50, 50], Physical: [0, 0] });
});

test('skill conversion runs before global conversion; converted damage can convert again in the next stage only', () => {
  const r = runDamage(dmg({ Physical: [100, 100] }), [[conv('Physical', 'Fire', 50)], [conv('Fire', 'Life', 100), conv('Life', 'Chaos', 100)]], noBonus);
  // 50 stays physical, 50 fire -> life in stage 2; that life is not turned into chaos by the same stage
  assert.deepEqual(byType(r), { Physical: [50, 50], Life: [50, 50] });
});

test('elemental in and out', () => {
  const r = runDamage(dmg({ Fire: [30, 30], Cold: [30, 30], Aether: [10, 10] }), [[conv('Elemental', 'Life', 50)]], noBonus);
  assert.deepEqual(byType(r).Life, [30, 30]);
  const r2 = runDamage(dmg({ Physical: [90, 90] }), [[conv('Physical', 'Elemental', 100)]], noBonus);
  const t2 = byType(r2);
  for (const t of ["Fire", "Cold", "Lightning"]) assert.ok(Math.abs(t2[t][0] - 30) < 1e-9);
  assert.deepEqual(t2.Physical, [0, 0]);
});

test('duration damage follows its base type to the matching duration type, or stays put', () => {
  const r = runDamage(dmg({ SlowPoison: [10, 10], SlowFire: [10, 10] }), [[conv('Poison', 'Life', 50), conv('Fire', 'Chaos', 100)]], noBonus);
  assert.deepEqual(byType(r), { SlowPoison: [5, 5], SlowLife: [5, 5], SlowFire: [10, 10] });
  assert.equal(r.totalMin, 0);
  assert.equal(r.dotPerSecond, 20);
});

test('bonuses apply to the type the damage ends up as', () => {
  const r = runDamage(dmg({ Physical: [100, 100] }), [[conv('Physical', 'Life', 100)]], (t) => ({ pct: t === 'Life' ? 200 : 1000, parts: [] }));
  assert.equal(r.totalMin, 300);
});

const GAME = process.env.GD_GAME ?? 'data/game';
const SAVE = process.env.GD_SAVE ?? 'data/save';
const roon = `${SAVE}/main/_Roon/player.gdc`;
test('simulate an imported character', { skip: !existsSync(`${GAME}/database/database.arz`) || !existsSync(roon) }, () => {
  const db = new GameDB(GAME);
  const r = simulate(db, buildFromSave(parseCharacter(readFileSync(roon))));
  const health = r.sheet[0].stats.find((s) => s.key === 'health')!;
  assert.ok(health.value > 5000);
  // every stat's parts add up to its value
  for (const g of r.sheet) for (const s of g.stats) if (s.parts.length && !s.key.startsWith('armor') && !/Speed/.test(s.key)) assert.ok(Math.abs(s.parts.reduce((a, p) => a + p.value, 0) - s.value) < 0.01, s.key);
  assert.ok(r.items.length >= 12);
  assert.ok(r.pets.length > 0);
  const skel = r.pets.find((p) => /skeleton1/.test(p.skill))!;
  assert.ok(skel.count >= 3);
  const flows = skel.variants[0].attacks[0].damage.flows;
  assert.ok(flows.every((f) => f.source.name));
  // debuffs must not land on the character
  assert.ok(!r.allStats.some((s) => s.parts.some((p) => p.source.name === 'Spectral Wrath')));
});

test('item index and search', { skip: !existsSync(`${GAME}/database/database.arz`) }, async () => {
  const { buildItemIndex, searchItems, queryProblem } = await import('../src/core/items.ts');
  assert.equal(queryProblem({ text: 'x', types: ['ring'], stats: [{ key: 'a', min: 1 }] }), undefined);
  assert.ok(queryProblem({ text: 123 }));
  assert.ok(queryProblem({ types: 'ring' }));
  assert.ok(queryProblem({ stats: 5 }));
  const ix = buildItemIndex(new GameDB(GAME));
  assert.ok(ix.length > 5000);
  const r = searchItems(ix, { types: ['ring'], stats: [{ key: 'offensiveTotalDamageModifier', pet: true, min: 30 }] });
  assert.ok(r.total > 0);
  assert.ok(r.items.every((e) => e.type === 'ring' && e.petStats.offensiveTotalDamageModifier >= 30));
  // sorted by the first stat filter, best first
  for (let i = 1; i < r.items.length; i++) assert.ok(r.items[i - 1].petStats.offensiveTotalDamageModifier >= r.items[i].petStats.offensiveTotalDamageModifier);
  assert.ok(searchItems(ix, { text: 'raise skeletons' }).total > 0);
  // "pets" finds items with pet bonuses, a single letter does not match every one of them
  const pets = searchItems(ix, { text: 'pets', types: ['amulet'] });
  assert.ok(pets.total > 0 && pets.items.every((e) => e.petLines.length > 0 || /pets/.test(e.text) || e.lines.some((l) => /pets/i.test(l))));
  assert.ok(searchItems(ix, { text: 'prefix-that-does-not-exist' }).total === 0);
  assert.ok(searchItems(ix, { types: ['prefix'] }).total > 0);
});
