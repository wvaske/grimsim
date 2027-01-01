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
  assert.equal(queryProblem({ text: 'x', types: ['ring'], attrs: [{ id: 'a', min: 1, where: 'set', not: true }], sort: { by: 'attr', id: 'a' } }), undefined);
  assert.ok(queryProblem({ text: 123 }));
  assert.ok(queryProblem({ types: 'ring' }));
  assert.ok(queryProblem({ attrs: 5 }));
  assert.ok(queryProblem({ attrs: [{ id: 'a', where: 'nowhere' }] }));
  assert.ok(queryProblem({ sort: { by: 'attr' } }));
  assert.ok(queryProblem({ skills: [{ name: 'x', how: 'sideways' }] }));
  const ix = buildItemIndex(new GameDB(GAME));
  assert.ok(ix.length > 5000);
  const petAll = 'pet:offensiveTotalDamageModifier';
  const r = searchItems(ix, { types: ['ring'], attrs: [{ id: petAll, where: 'item', min: 30 }] });
  assert.ok(r.total > 0);
  assert.ok(r.items.every((e) => e.type === 'ring' && e.attrs.item![petAll] >= 30));
  // sorted by the first attribute asked for, best first; the order can be turned around
  for (let i = 1; i < r.items.length; i++) assert.ok(r.items[i - 1].attrs.item![petAll] >= r.items[i].attrs.item![petAll]);
  const up = searchItems(ix, { types: ['ring'], attrs: [{ id: petAll, where: 'item', min: 30 }], sort: { by: 'attr', id: petAll, where: 'item', asc: true } });
  assert.ok(up.items[0].attrs.item![petAll] <= up.items.at(-1)!.attrs.item![petAll]);
  // a maximum and "not" narrow; "any one is enough" widens
  // owned: only records the set holds, whatever their case in the index; without a set nothing is owned
  const mine = new Set([r.items[0].record.toLowerCase()]);
  assert.deepEqual(searchItems(ix, { types: ['ring'], owned: true }, mine).items.map((e) => e.record), [r.items[0].record]);
  assert.equal(searchItems(ix, { types: ['ring'], owned: true }).total, 0);
  assert.equal(queryProblem({ owned: 'yes' }), 'anySkill, anyAttr, owned and seen must be true or false');
  const few = searchItems(ix, { types: ['ring'], attrs: [{ id: petAll, where: 'item', min: 30, max: 40 }], limit: 5000 });
  assert.ok(few.total > 0 && few.total < r.total && few.items.every((e) => e.attrs.item![petAll] <= 40));
  const rings = searchItems(ix, { types: ['ring'], limit: 5000 }).total;
  assert.equal(searchItems(ix, { types: ['ring'], attrs: [{ id: petAll, not: true }], limit: 5000 }).total + searchItems(ix, { types: ['ring'], attrs: [{ id: petAll }], limit: 5000 }).total, rings);
  const fireAndCold = [{ id: 'defensiveFire' }, { id: 'defensiveCold' }];
  assert.ok(searchItems(ix, { attrs: fireAndCold, anyAttr: true }).total > searchItems(ix, { attrs: fireAndCold }).total);
  assert.equal(searchItems(ix, { attrs: [{ id: 'constructor' }] }).total, 0);
  // skills with points: an item counts when a bonus reaches one, and the total counts a wide bonus once for each skill it reaches
  const { ANY_POINTED, pointedLevels } = await import('../src/core/items.ts');
  const direct = ix.find((e) => e.skillRefs.some((x) => x.skill && x.cls))!;
  const ref = direct.skillRefs.find((x) => x.skill && x.cls)!;
  const pointed = { skills: [ref.skill!, 'records/none/a.dbr', 'records/none/b.dbr'], classes: { [ref.cls!]: 1, Nobody: 2 } };
  assert.ok(queryProblem({ pointed: { skills: 'x' } }));
  assert.equal(queryProblem({ pointed, sort: { by: 'pointed' }, skills: [{ name: ANY_POINTED }] }), undefined);
  const reach = searchItems(ix, { pointed, skills: [{ name: ANY_POINTED }], limit: 100000 });
  assert.ok(reach.items.includes(direct) && reach.items.every((e) => pointedLevels(e, pointed) > 0));
  assert.ok(reach.items.some((e) => e.skillRefs.some((x) => x.all)) && reach.total < ix.length);
  for (let i = 1; i < reach.items.length; i++) assert.ok(pointedLevels(reach.items[i - 1], pointed) >= pointedLevels(reach.items[i], pointed));
  const wideOnly = ix.find((e) => e.skillRefs.length === 1 && e.skillRefs[0].all)!;
  assert.equal(pointedLevels(wideOnly, pointed), wideOnly.skillRefs[0].levels! * 3);
  assert.equal(searchItems(ix, { skills: [{ name: ANY_POINTED }] }).total, 0);
  const byPoints = searchItems(ix, { pointed, sort: { by: 'pointed' }, limit: 50 }).items;
  assert.ok(pointedLevels(byPoints[0], pointed) >= pointedLevels(reach.items[0], pointed));
  // by the skills asked for: what all-skills bonuses add to the skill counts in the order
  const named = direct.skills[direct.skillRefs.indexOf(ref)].replace(/^\+\d+ to /, '');
  const sorted = searchItems(ix, { skills: [{ name: named }], sort: { by: 'skills' }, limit: 100000 }).items;
  const tot = (e: (typeof ix)[number]) => (e.skillLevels[named] ?? 0) + (e.skillLevels[`All skills in ${ref.cls}`] ?? 0) + (e.skillLevels['All skills'] ?? 0);
  for (let i = 1; i < sorted.length; i++) assert.ok(tot(sorted[i - 1]) >= tot(sorted[i]));
  // prefixes and suffixes say what the loot tables put them on, and are found by it
  const onRings = searchItems(ix, { types: ['prefix', 'suffix'], fits: ['ring'], limit: 100000 });
  const affixes = searchItems(ix, { types: ['prefix', 'suffix'], limit: 100000 });
  assert.ok(onRings.total > 20 && onRings.total < affixes.total && onRings.items.every((e) => e.fits!.includes('ring')));
  assert.ok(searchItems(ix, { types: ['suffix'], fits: ['sword2h'], limit: 100000 }).items.some((e) => !e.fits!.includes('ring')));
  // with no type chosen, components and augments for the kind come too
  assert.ok(searchItems(ix, { fits: ['ring'], limit: 100000 }).items.some((e) => e.type === 'component') && searchItems(ix, { fits: ['ring'], limit: 100000 }).total > onRings.total);
  // by name: Z to A like every other order, A to Z when turned around
  const az = searchItems(ix, { types: ['relic'], sort: { by: 'name', asc: true } }).items;
  const za = searchItems(ix, { types: ['relic'], sort: { by: 'name' } }).items;
  assert.ok(az[0].name.localeCompare(az.at(-1)!.name) < 0 && za[0].name.localeCompare(za.at(-1)!.name) > 0);

  // resistance reduction is its own attribute: it is not the wearer's resistance, and it mostly sits on skills
  const { attrOptions } = await import('../src/core/items.ts');
  const attrs = attrOptions(ix);
  assert.equal(new Set(attrs.map((o) => o.label)).size, attrs.length, 'attribute names are unique');
  const resist = searchItems(ix, { attrs: [{ id: 'defensiveFire', min: 1 }], limit: 5000 });
  const reduce = searchItems(ix, { attrs: [{ id: 'rr:stack:Fire' }], limit: 5000 });
  assert.ok(resist.total > 0 && reduce.total > 0);
  assert.ok(resist.items.every((e) => e.lines.some((l) => /Fire Resistance|Elemental Resistance/.test(l)) || !e.attrs.item?.defensiveFire));
  assert.ok(reduce.items.every((e) => !e.attrs.item?.['rr:stack:Fire']), 'a stacking reduction never sits on the item itself');
  assert.ok(reduce.items.some((e) => e.attrs.skill?.['rr:stack:Fire']) && reduce.items.some((e) => e.attrs.mod?.['rr:stack:Fire']));
  // a negative resistance on something that lands on enemies is not listed as resistance
  assert.ok(reduce.items.every((e) => !((e.attrs.skill?.defensiveFire ?? 0) < 0 && e.attrs.skill?.['rr:stack:Fire'])));
  const any = attrs.find((o) => o.id === 'rr:flat:any')!;
  assert.ok(any.count >= attrs.find((o) => o.id === 'rr:flat:Fire')!.count);
  // looking in one place only finds what is there
  const onSkill = searchItems(ix, { attrs: [{ id: 'rr:stack:Fire', where: 'skill' }], limit: 5000 });
  assert.equal(onSkill.total, attrs.find((o) => o.id === 'rr:stack:Fire')!.where.skill);
  assert.ok(onSkill.total < reduce.total);
  // conversions, set bonuses and skill modifiers are indexed
  assert.ok(searchItems(ix, { attrs: [{ id: 'conv:Life>Chaos' }] }).total > 0);
  const inSet = searchItems(ix, { attrs: [{ id: 'has:set' }], limit: 5000 });
  assert.ok(inSet.total > 0 && inSet.items.every((e) => e.set && e.setBonus && e.setBonus.lines.every((l) => /^\(\d+\) /.test(l))));
  const mods = searchItems(ix, { skills: [{ name: 'Raise Skeletons', how: 'modifier' }], limit: 5000 });
  assert.ok(mods.total > 0 && mods.items.every((e) => e.modifiers.some((m) => m.skill === 'Raise Skeletons')));
  const levelsOrMods = searchItems(ix, { skills: [{ name: 'Raise Skeletons', how: 'either' }], limit: 5000 });
  assert.ok(levelsOrMods.total >= mods.total && levelsOrMods.total >= searchItems(ix, { skills: [{ name: 'Raise Skeletons' }], limit: 5000 }).total);

  // text: every term must be found, a phrase within one line; either-of and leaving out
  const phrase = searchItems(ix, { text: '"reduced target\'s"', limit: 5000 });
  assert.ok(phrase.total > 0 && phrase.items.every((e) => e.text.some((l) => l.includes("reduced target's"))));
  const without = searchItems(ix, { text: '"reduced target\'s" -damage', limit: 5000 });
  assert.ok(without.total < phrase.total && without.items.every((e) => !e.text.some((l) => l.includes('damage'))));
  const fire = searchItems(ix, { text: '"fire resistance"', limit: 5000 }).total;
  const cold = searchItems(ix, { text: '"cold resistance"', limit: 5000 }).total;
  const one = searchItems(ix, { text: '"fire resistance"|"cold resistance"', limit: 5000 }).total;
  const two2 = searchItems(ix, { text: '"fire resistance" "cold resistance"', limit: 5000 }).total;
  assert.ok(one >= Math.max(fire, cold) && two2 <= Math.min(fire, cold) && one + two2 === fire + cold);
  assert.ok(searchItems(ix, { text: 'raise skeletons' }).total > 0);
  // "pets" finds items with pet bonuses, a single letter does not match every one of them
  const pets = searchItems(ix, { text: 'pets', types: ['amulet'] });
  assert.ok(pets.total > 0 && pets.items.every((e) => e.text.some((l) => l.includes('pets'))));
  assert.ok(searchItems(ix, { text: 'prefix-that-does-not-exist' }).total === 0);
  assert.ok(searchItems(ix, { types: ['prefix'] }).total > 0);
  // by skill bonus: every hit gives levels to the skill, the most levels first; a minimum and "any of" narrow and widen
  const { skillOptions } = await import('../src/core/items.ts');
  const opts = skillOptions(ix);
  assert.ok(opts.some((o) => o.name === 'Raise Skeletons' && !o.wide) && opts.some((o) => o.name === 'All skills' && o.wide));
  const rs = searchItems(ix, { skills: [{ name: 'Raise Skeletons' }], limit: 5000 });
  assert.equal(rs.total, opts.find((o) => o.name === 'Raise Skeletons')!.count);
  assert.ok(rs.items.every((e) => e.skillLevels['Raise Skeletons'] > 0));
  // in order of everything the item adds to the skill: its own levels, and those to all skills of the class or of every class
  const toRaise = (e: (typeof ix)[number]) => e.skillLevels['Raise Skeletons'] + (e.skillLevels['All skills in Necromancer'] ?? 0) + (e.skillLevels['All skills'] ?? 0);
  for (let i = 1; i < rs.items.length; i++) assert.ok(toRaise(rs.items[i - 1]) >= toRaise(rs.items[i]));
  const rs3 = searchItems(ix, { skills: [{ name: 'Raise Skeletons', min: 3 }], limit: 5000 });
  assert.ok(rs3.total > 0 && rs3.total < rs.total && rs3.items.every((e) => e.skillLevels['Raise Skeletons'] >= 3));
  const two = [{ name: 'Raise Skeletons' }, { name: 'Summon Blight Fiend' }];
  const both = searchItems(ix, { skills: two, limit: 5000 }).total;
  const either = searchItems(ix, { skills: two, anySkill: true, limit: 5000 }).total;
  assert.ok(either > rs.total && both < rs.total);
  assert.equal(searchItems(ix, { skills: [{ name: 'constructor' }] }).total, 0);
  // a name every object has neither matches nor upsets the order; asking twice for a skill does not count it twice
  const odd = searchItems(ix, { skills: [{ name: 'toString' }, { name: 'Raise Skeletons' }], anySkill: true, limit: 5000 });
  assert.deepEqual(odd.items.map((e) => e.record), rs.items.map((e) => e.record));
  const twice = searchItems(ix, { skills: [two[0], two[0], two[1]], anySkill: true, limit: 5000 });
  assert.deepEqual(twice.items.map((e) => e.record), searchItems(ix, { skills: two, anySkill: true, limit: 5000 }).items.map((e) => e.record));
  assert.ok(queryProblem({ skills: [{ name: 1 }] }) && queryProblem({ anySkill: 'yes' }) && !queryProblem({ skills: [{ name: 'x', min: 2 }], anySkill: true }));
});

test('pet summary adds up', { skip: !existsSync(`${GAME}/database/database.arz`) || !existsSync(roon) }, () => {
  const db = new GameDB(GAME);
  const r = simulate(db, buildFromSave(parseCharacter(readFileSync(roon))));
  const s = r.petSummary;
  assert.equal(s.rows.length, r.pets.length);
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));
  for (const row of s.rows) {
    // a row is the share-weighted average of its variants, and its types make up its total
    const pet = r.pets.find((p) => p.skill === row.skill)!;
    assert.ok(close(row.total, pet.variants.reduce((a, v) => a + v.dpsEstimate * v.share, 0)), row.name);
    assert.ok(close(row.total, row.types.reduce((a, t) => a + t.total, 0)), row.name);
    assert.ok(close(row.base, row.types.reduce((a, t) => a + t.base, 0)), row.name);
    assert.ok(row.total >= row.base && row.base >= 0, row.name);
    assert.ok(close(row.attacksPerSecond, pet.variants.reduce((a, v) => a + v.attacksPerSecond * v.share, 0)), row.name);
    assert.ok(row.attackSpeed >= 100 && row.attacksPerSecond > 0, row.name);
  }
  assert.ok(close(s.total, s.rows.reduce((a, x) => a + x.total * x.count, 0)));
  assert.ok(s.total > 0 && s.health > 0);
  // weighted resistances stay inside the range of the pets' own values
  for (const res of s.resistances) {
    const vals = r.pets.flatMap((p) => p.variants.map((v) => v.resistances.find((x) => x.type === res.type)?.value ?? 0));
    assert.ok(res.value >= Math.min(...vals) - 1e-6 && res.value <= Math.max(...vals) + 1e-6, res.type);
  }
});

test('pet summary of made-up pets', async () => {
  const { summarizePets } = await import('../src/core/engine/sim.ts');
  const variant = (share: number, hp: number, fire: number, dmg: number) => ({ record: '', name: '', share, level: 1, stats: [{ key: 'characterLife', label: 'Health', unit: '', value: hp, parts: [] }], resistances: [{ type: 'Fire', label: 'Fire Resistance', value: fire, parts: [] }], attacks: [], dpsEstimate: dmg * 2, damage: [{ type: 'Fire', base: dmg, total: dmg * 2 }], attackSpeed: 100 + dmg, attacksPerSecond: dmg / 100, passives: [], debuffs: [] });
  const pet = (skill: string, count: number, variants: ReturnType<typeof variant>[]) => ({ skill, skillName: skill, source: { kind: 'skill' as const, name: skill }, level: 1, count, countParts: [], scalesWithPlayer: false, variants });
  const s = summarizePets([pet('a', 2, [variant(1, 1000, 80, 10)]), pet('b', 1, [variant(0.5, 6000, 20, 100), variant(0.5, 6000, 20, 300)])]);
  assert.equal(s.rows[0].total, 20);
  assert.equal(s.rows[1].base, 200);
  assert.equal(s.rows[1].bonusPct, 100);
  assert.equal(s.total, 2 * 20 + 400);
  assert.equal(s.health, 8000);
  assert.deepEqual(s.conversions, []);
  // conversions: the one every summon has first, then the one only some have, each once however many variants carry it
  const conv = (from: string, to: string, pct: number, name: string) => ({ from, to, pct, source: { kind: 'item' as const, name } });
  const shared = conv('Physical', 'Life', 50, 'Ring');
  const own = conv('Fire', 'Chaos', 100, 'Transmuter');
  const withConv = (v: ReturnType<typeof variant>, conversions: ReturnType<typeof conv>[]) => ({ ...v, conversions }) as ReturnType<typeof variant>;
  const c = summarizePets([pet('a', 2, [withConv(variant(1, 1000, 80, 10), [shared])]), pet('b', 1, [withConv(variant(0.5, 6000, 20, 100), [shared, own]), withConv(variant(0.5, 6000, 20, 300), [shared, own])])]).conversions;
  assert.deepEqual(c, [
    { from: 'Physical', to: 'Life', pct: 50, source: 'Ring', pets: ['a', 'b'], all: true },
    { from: 'Fire', to: 'Chaos', pct: 100, source: 'Transmuter', pets: ['b'], all: false },
  ]);
  // attack figures: share-weighted per pet, times the number summoned for everyone
  assert.equal(s.rows[0].attackSpeed, 110);
  assert.equal(s.rows[1].attackSpeed, 300);
  assert.equal(s.rows[1].attacksPerSecond, 2);
  assert.equal(s.attacksPerSecond, 2 * 0.1 + 2);
  // 2000 health at 80% and 6000 health at 20%
  assert.equal(s.resistances[0].value, (2000 * 80 + 6000 * 20) / 8000);
  assert.deepEqual(summarizePets([]).rows, []);
  assert.equal(summarizePets([]).bonusPct, 0);
});

test('weapon and skill damage rows match their attacks', { skip: !existsSync(`${GAME}/database/database.arz`) || !existsSync(roon) }, async () => {
  const { attackRow } = await import('../src/core/engine/sim.ts');
  const db = new GameDB(GAME);
  const r = simulate(db, buildFromSave(parseCharacter(readFileSync(roon))));
  assert.equal(r.attacks[0].key, 'weapon');
  assert.equal(new Set(r.attacks.map((a) => a.key)).size, r.attacks.length);
  // every skill with damage lines has a row, and the row repeats the attack's own totals
  assert.equal(r.attacks.length - 1, r.skills.filter((s) => s.attack && s.attack.damage.lines.length).length);
  for (const a of r.attacks) {
    assert.ok(Math.abs(a.total - (a.attack.damage.totalMin + a.attack.damage.totalMax) / 2) < 1e-6, a.name);
    assert.equal(a.dotTotal, a.attack.damage.dotPerSecond);
    assert.ok(a.base >= 0 && a.dotBase >= 0, a.name);
  }
  // made-up attack: 10-20 fire doubled, 5/s burn tripled
  const line = (type: string, min: number, max: number, m: number) => ({ type, baseMin: min, baseMax: max, min, max, pct: (m - 1) * 100, pctParts: [], finalMin: min * m, finalMax: max * m });
  const row = attackRow('k', 'g', { name: 'x', weaponPct: 0, notes: [], damage: { lines: [line('Fire', 10, 20, 2), line('SlowFire', 5, 5, 3)], flows: [], totalMin: 20, totalMax: 40, dotPerSecond: 15 } });
  assert.deepEqual([row.base, row.total, row.dotBase, row.dotTotal], [15, 30, 5, 15]);
  assert.equal(row.bonusPct, (45 / 20 - 1) * 100);
  assert.equal(attackRow('k', 'g', { name: 'x', weaponPct: 0, notes: [], damage: { lines: [], flows: [], totalMin: 0, totalMax: 0, dotPerSecond: 0 } }).bonusPct, 0);
});

test('item sources are traced through the loot tables', { skip: !existsSync(`${GAME}/database/database.arz`) }, async () => {
  const { GameDB } = await import('../src/core/gamedb.ts');
  const { buildItemIndex, searchItems, queryProblem } = await import('../src/core/items.ts');
  const ix = buildItemIndex(new GameDB(GAME));
  const named = (n: string) => ix.find((e) => e.name === n)!;
  // a monster's own weapon: its droppers by name, bosses first
  const blade = named("Salazar's Sovereign Blade");
  assert.ok(blade.sources!.includes('boss'));
  assert.match(blade.sourceLines!.join('\n'), /Dropped by: Salazar, Blade of Ch'thon \(quest boss\)/);
  // found by the dropper's name, and by the kind of source
  assert.ok(searchItems(ix, { text: '"dropped by" salazar', limit: 5000 }).items.some((e) => e.record === blade.record));
  assert.ok(searchItems(ix, { sources: ['boss'], text: 'sovereign blade' }).items.some((e) => e.record === blade.record));
  assert.ok(!searchItems(ix, { sources: ['crafted'], text: 'sovereign blade' }).items.some((e) => e.record === blade.record));
  // a faction's blueprint item is crafted, an augment is sold
  assert.ok(named('Mark of the Shadow Queen').sources!.includes('crafted'));
  assert.deepEqual(named("Kymon's Will").sources!.filter((k) => k === 'vendor' || k === 'faction').sort(), ['faction', 'vendor']);
  // general loot is not listed monster by monster
  const random = searchItems(ix, { sources: ['random'], limit: 20000 });
  assert.ok(random.total > 2000);
  assert.ok(random.items.every((e) => e.sourceLines!.some((l) => l.startsWith('Random drop'))));
  // affixes have no source and never pass a source filter; everything else has at least one kind
  assert.equal(searchItems(ix, { sources: ['random', 'none'], types: ['prefix'] }).total, 0);
  assert.ok(ix.every((e) => e.type === 'prefix' || e.type === 'suffix' || e.sources!.length > 0));
  assert.equal(queryProblem({ sources: 'boss' }), 'sources must be a list of strings');
});

test('item search: each filter is AND, OR or NOT; any skill of a class', { skip: !existsSync(`${GAME}/database/database.arz`) }, async () => {
  const { GameDB } = await import('../src/core/gamedb.ts');
  const { buildItemIndex, searchItems, skillOptions, queryProblem, ANY_SKILL_IN } = await import('../src/core/items.ts');
  const ix = buildItemIndex(new GameDB(GAME));
  const n = (q: Parameters<typeof searchItems>[1]) => searchItems(ix, { ...q, limit: 50000 });
  const ids = (q: Parameters<typeof searchItems>[1]) => new Set(n(q).items.map((e) => e.record));
  const fire = { id: 'offensiveFireModifier' };
  const cold = { id: 'offensiveColdModifier' };
  const skel = { name: 'Raise Skeletons' };
  const A = ids({ attrs: [fire] });
  const B = ids({ attrs: [cold] });
  const S = ids({ skills: [skel] });
  assert.ok(A.size > 0 && B.size > 0 && S.size > 0);
  const size = (f: (r: string) => boolean) => ix.filter((e) => f(e.record)).length;
  // two ORs: either; an OR across an attribute and a skill counts together
  assert.equal(n({ attrs: [{ ...fire, mode: 'or' }, { ...cold, mode: 'or' }] }).total, size((r) => A.has(r) || B.has(r)));
  assert.equal(n({ attrs: [{ ...fire, mode: 'or' }], skills: [{ ...skel, mode: 'or' }] }).total, size((r) => A.has(r) || S.has(r)));
  // AND with ORs and a NOT
  assert.equal(n({ attrs: [{ ...fire, mode: 'and' }, { ...cold, mode: 'not' }], skills: [{ ...skel, mode: 'or' }] }).total, size((r) => A.has(r) && !B.has(r) && S.has(r)));
  assert.equal(n({ skills: [{ ...skel, mode: 'not' }], attrs: [fire] }).total, size((r) => A.has(r) && !S.has(r)));
  // the older switches still mean what they did
  assert.equal(n({ attrs: [fire, cold], anyAttr: true }).total, size((r) => A.has(r) || B.has(r)));
  assert.equal(n({ attrs: [fire, { ...cold, not: true }] }).total, size((r) => A.has(r) && !B.has(r)));
  assert.match(queryProblem({ attrs: [{ id: 'x', mode: 'xor' }] }) ?? '', /attrs must be/);
  // any skill of a class: every item that gives levels to one Necromancer skill, or to all of them, and nothing else
  const any = ANY_SKILL_IN + 'Necromancer';
  const opt = skillOptions(ix).find((o) => o.name === any)!;
  assert.ok(opt && opt.wide && opt.count > S.size && opt.modified > 0);
  const N = ids({ skills: [{ name: any }] });
  assert.ok([...S].every((r) => N.has(r)));
  assert.ok([...ids({ skills: [{ name: 'All skills in Necromancer' }] })].every((r) => N.has(r)));
  assert.ok(n({ skills: [{ name: any }] }).items.every((e) => e.skills.some((l) => / to /.test(l))));
  assert.ok(n({ skills: [{ name: any, how: 'modifier' }] }).items.every((e) => e.modifiers.some((m) => m.mastery === 'Necromancer')));
  // at least two levels to one skill of the class
  assert.ok(n({ skills: [{ name: any, min: 2 }] }).total < N.size);
  // a bonus to all of the class's skills and one to a single skill of it add up on that skill
  const wideKey = 'All skills in Necromancer';
  const both = ix.filter((e) => e.skillLevels[wideKey] && e.skillLevels[any] > e.skillLevels[wideKey]);
  assert.ok(both.length > 0);
  assert.ok(ix.every((e) => !e.skillLevels[wideKey] || e.skillLevels[any] >= e.skillLevels[wideKey]));
});

test('item search: an attribute only on modifiers of chosen skills or classes', { skip: !existsSync(`${GAME}/database/database.arz`) }, async () => {
  const { GameDB } = await import('../src/core/gamedb.ts');
  const { buildItemIndex, searchItems, queryProblem, ANY_SKILL_IN } = await import('../src/core/items.ts');
  const ix = buildItemIndex(new GameDB(GAME));
  const all = (q: Parameters<typeof searchItems>[1]) => searchItems(ix, { ...q, limit: 50000 }).items;
  const id = 'rr:stack:Chaos';
  const on = [ANY_SKILL_IN + 'Occultist', ANY_SKILL_IN + 'Necromancer'];
  const anyMod = all({ attrs: [{ id, where: 'mod' }] });
  const hits = all({ attrs: [{ id, where: 'mod', on }] });
  assert.ok(hits.length > 0 && hits.length < anyMod.length);
  // each has the reduction on a modifier of one of the two classes, not merely somewhere beside such a modifier
  for (const e of hits) assert.ok(e.modifiers.some((m) => (m.mastery === 'Occultist' || m.mastery === 'Necromancer') && m.attrs?.[id]), e.name);
  // and nothing that has it is left out
  const want = ix.filter((e) => e.modifiers.some((m) => (m.mastery === 'Occultist' || m.mastery === 'Necromancer') && m.attrs?.[id]));
  assert.equal(hits.length, want.length);
  // one skill by name; each class alone adds up to both
  const one = hits[0].modifiers.find((m) => m.attrs?.[id])!.skill;
  assert.ok(all({ attrs: [{ id, on: [one] }] }).every((e) => e.modifiers.some((m) => m.skill === one && m.attrs?.[id])));
  const each = new Set(on.flatMap((o) => all({ attrs: [{ id, on: [o] }] }).map((e) => e.record)));
  assert.equal(each.size, hits.length);
  // what all the modifiers of an item give is what each gives, put together
  assert.ok(ix.every((e) => !e.attrs.mod || Object.keys(e.attrs.mod).every((k) => e.modifiers.some((m) => m.attrs && k in m.attrs))));
  // a lowered resistance on a skill that places something counts as reduction too
  assert.ok(all({ attrs: [{ id, on: ['Thermite Mine'] }] }).length > 0);
  assert.match(queryProblem({ attrs: [{ id, on: 'Occultist' }] }) ?? '', /attrs must be/);
});

test('item search: resistance reduction of any kind, and what an item gives to the character or to pets', { skip: !existsSync(`${GAME}/database/database.arz`) }, async () => {
  const { GameDB } = await import('../src/core/gamedb.ts');
  const { buildItemIndex, searchItems, attrOptions } = await import('../src/core/items.ts');
  const ix = buildItemIndex(new GameDB(GAME));
  const ids = (id: string) => new Set(searchItems(ix, { attrs: [{ id }], limit: 50000 }).items.map((e) => e.record));
  const union = (...l: string[]) => new Set(l.flatMap((id) => [...ids(id)]));
  // any kind is the three kinds together, for one resistance and for all
  for (const t of ['Chaos', 'any']) assert.deepEqual(ids(`rr:any:${t}`), union(`rr:stack:${t}`, `rr:flat:${t}`, `rr:percent:${t}`));
  assert.ok(ids('rr:any:Chaos').size > ids('rr:stack:Chaos').size);
  // to the character or to pets is the two together
  const opts = attrOptions(ix);
  const petIds = opts.filter((o) => o.id.startsWith('pet:')).map((o) => o.id.slice(4));
  assert.ok(petIds.length > 50 && petIds.includes('offensiveFireModifier') && petIds.includes('rr:any:Chaos'));
  for (const id of petIds) {
    assert.deepEqual(ids('either:' + id), union(id, 'pet:' + id), id);
    assert.ok(ids('either:' + id).size >= ids(id).size);
  }
  assert.ok(ids('either:rr:any:any').size > ids('rr:any:any').size);
  assert.equal(opts.find((o) => o.id === 'either:rr:any:Chaos')?.group, 'You or pets');
  assert.match(opts.find((o) => o.id === 'rr:any:Chaos')!.label, /any kind, Chaos Resistance/);
  // nothing is offered for the character or pets that no item gives to pets
  assert.ok(opts.filter((o) => o.id.startsWith('either:')).every((o) => opts.some((p) => p.id === 'pet:' + o.id.slice(7))));
});

test('a summoning skill lists what the summon does', { skip: !existsSync(`${GAME}/database/database.arz`) }, async () => {
  const { skillLines } = await import('../src/core/engine/sim.ts');
  const db = new GameDB(GAME);
  const at = (path: string, level: number) => skillLines(db, db.get(path)!, level, { kind: 'skill', name: '' }, 100).lines;
  const seal = at('records/skills/playerclass07/arcaneseal1.dbr', 12);
  // the seal itself does nothing but stand there: its two auras are the skill
  assert.ok(seal.some((l) => /\(allies near it\): \+\d+ Damage Absorption$/.test(l)), seal.join('\n'));
  assert.ok(seal.some((l) => /\(enemies near it\): \d+ Fire Damage$/.test(l)), seal.join('\n'));
  // more levels, more absorbed
  const amount = (ls: string[]) => Number(ls.find((l) => /Damage Absorption$/.test(l))!.match(/\+(\d+) Damage/)![1]);
  assert.ok(amount(at('records/skills/playerclass07/arcaneseal1.dbr', 22)) > amount(seal));
  // a shape change lists the abilities it gives
  assert.ok(at('records/skills/playerclass10/wereraven1.dbr', 16).filter((l) => /^[^:]+: .*Cold Damage$/.test(l)).length >= 2);
  // a heal says how much
  assert.ok(at('records/skills/playerclass03/summon_raven2_petmodifier.dbr', 16).some((l) => /% Health Restored$/.test(l)));
});

test('item sources: tables that lead back to each other, blueprints known from the start', async () => {
  const { itemSources } = await import('../src/core/sources.ts');
  const recs: Record<string, Record<string, unknown>> = {
    'm.dbr': { Class: 'Monster', description: 'Ogre', lootName1: 't1.dbr' },
    't1.dbr': { Class: 'LootItemTable_DynWeight', lootName1: 'a.dbr', lootName2: 't2.dbr' },
    't2.dbr': { Class: 'LootItemTable_DynWeight', lootName1: 'b.dbr', lootName2: 't1.dbr' },
    'a.dbr': {},
    'b.dbr': {},
    'smith.dbr': { Class: 'NpcMerchant', description: 'Smith', defaultRecipes: 'recipes.dbr' },
    'recipes.dbr': { Class: 'LootItemTable_DynWeight', lootName1: 'formula.dbr' },
    'formula.dbr': { Class: 'ItemArtifactFormula', artifactName: 'made.dbr' },
    'made.dbr': {},
  };
  const db = { names: () => Object.keys(recs), get: (p: string) => recs[p.toLowerCase()], tag: (t: unknown) => (typeof t === 'string' ? t : '') };
  for (const order of [['a.dbr', 'b.dbr'], ['b.dbr', 'a.dbr']]) {
    const of = itemSources(db as never);
    for (const item of order) assert.deepEqual(of(item).lines, ['Dropped by: Ogre'], `${item} asked for in the order ${order}`);
  }
  assert.deepEqual(itemSources(db as never)('made.dbr').lines, ['Crafted (the blueprint is known to the blacksmith from the start)']);
});

test('skill priority: points past a cap move down the list, and nothing else moves', { skip: !existsSync(`${GAME}/database/database.arz`) || !existsSync(roon) }, async () => {
  const { rebalance, overCap } = await import('../src/core/priority.ts');
  const { masteryLayouts } = await import('../src/core/layout.ts');
  const db = new GameDB(GAME);
  const build = buildFromSave(parseCharacter(readFileSync(roon)));
  const sim = simulate(db, build);
  const want = (s: (typeof sim.skills)[number]) => s.levelParts.reduce((a, p) => a + p.value, 0);
  const spent = (b: typeof build) => Object.values(b.skills).reduce((a, n) => a + n, 0);
  // no list: nothing happens, whatever the gear does
  assert.equal(rebalance(db, build, sim), undefined);

  // a skill the gear adds to, pushed three levels past its cap by hand
  const layouts = masteryLayouts(db);
  const nodes = layouts.flatMap((l) => l.skills.map((n) => ({ n, l })));
  const nodeOf = (record: string) => nodes.find((x) => x.n.record.toLowerCase() === record.toLowerCase());
  const src = sim.skills.find((s) => s.cls !== 'Skill_Mastery' && s.group !== 'Devotion' && s.base > 0 && want(s) > s.base && nodeOf(s.record) && !nodeOf(s.record)!.n.parent)!;
  assert.ok(src, 'a skill with a bonus from gear');
  const key = Object.keys(build.skills).find((k) => k.toLowerCase() === src.record.toLowerCase())!;
  const over = { ...build, skills: { ...build.skills, [key]: src.cap - (want(src) - src.base) + 3 } };
  const overSim = simulate(db, over);
  assert.deepEqual(overCap(overSim).filter((o) => o.record === src.record).map((o) => o.points), [3]);

  // somewhere for them to go: a skill of the same class that is open and has room for at least three
  const home = nodeOf(src.record)!.l;
  const bar = over.skills[Object.keys(over.skills).find((k) => k.toLowerCase() === home.record.toLowerCase())!];
  const has = (r: string) => over.skills[Object.keys(over.skills).find((k) => k.toLowerCase() === r.toLowerCase()) ?? ''] ?? 0;
  const bonus = (r: string) => (overSim.skillBonus.skills[r.toLowerCase()] ?? 0) + (overSim.skillBonus.masteries[r.toLowerCase().replace(/\/[^/]+$/, '')] ?? 0) + overSim.skillBonus.all;
  const target = home.skills.find((n) => n.record.toLowerCase() !== src.record.toLowerCase() && !n.parent && n.masteryLevel <= bar && Math.min(n.maxLevel - has(n.record), n.ultimateLevel - has(n.record) - bonus(n.record)) >= 8)!;
  assert.ok(target, 'a skill with room');
  // the list also names a skill of a class the build does not have, and the target twice: both are passed over
  const other = layouts.find((l) => has(l.record) === 0)!;
  const listed = { ...over, skillPriority: [other.skills[0].record, target.record.toUpperCase(), target.record] };
  const r = rebalance(db, listed)!;
  const all = overCap(overSim);
  const total = all.reduce((a, o) => a + o.points, 0);
  assert.deepEqual(r.moves.filter((m) => m.from === src.record).map((m) => [m.fromName, m.toName, m.points]), [[src.name, target.name, 3]]);
  assert.equal(r.freed, total);
  assert.equal(r.left, 0);
  assert.equal(spent(r.build), spent(listed));
  const now = (rec: string) => r.sim.skills.find((s) => s.record.toLowerCase() === rec.toLowerCase())!;
  // the skill it came from is still at its cap; the one it went to is three higher
  assert.equal(now(src.record).level, src.cap);
  assert.equal(now(target.record).base, has(target.record) + total);
  assert.deepEqual(overCap(r.sim), []);
  // nothing on the list has room: the points stay where they were
  assert.equal(rebalance(db, { ...over, skillPriority: [other.skills[0].record] }), undefined);
  // what the pages are sent: the moved numbers and the moves, and nothing when no point moves
  const { movedOf } = await import('../src/core/priority.ts');
  const sent = movedOf(db, listed, simulate(db, listed))!;
  assert.deepEqual(sent.moves, r.moves);
  assert.equal(sent.left, 0);
  assert.deepEqual(overCap(sent.sim), []);
  assert.equal(movedOf(db, over, overSim), undefined);
});

test('factions: what each quartermaster sells at which standing, a character\'s renown, and the search filters', async () => {
  const { factionStock, renown, SAVE_FACTIONS } = await import('../src/core/sources.ts');
  const { searchItems, queryProblem } = await import('../src/core/items.ts');
  const recs: Record<string, Record<string, unknown>> = {
    'records/game/gamefactions.dbr': { factionValue5: 1500, factionValue6: 5000, factionValue7: 10000, factionValue8: 25000 },
    'rovers.dbr': { myFaction: 'User0' },
    'legion.dbr': { myFaction: 'User7' },
    'q1.dbr': { Class: 'NpcMerchant', factions: 'rovers.dbr', marketFileName: 'market1.dbr' },
    'q2.dbr': { Class: 'NpcMerchant', factions: 'legion.dbr', marketFileName: 'market2.dbr' },
    'plain.dbr': { Class: 'NpcMerchant', factions: 'rovers.dbr', marketFileName: 'stock.dbr' },
    'market1.dbr': { respectedNormalTable: 'r1.dbr', reveredNormalTable: 'v1.dbr' },
    'market2.dbr': { honoredNormalTable: 'h2.dbr' },
    'stock.dbr': { marketStaticItems: ['other.dbr'] },
    'r1.dbr': { marketStaticItems: ['boots.dbr', 'both.dbr'] },
    'v1.dbr': { marketStaticItems: ['formula.dbr', 'boots.dbr'] },
    'h2.dbr': { marketStaticItems: ['both.dbr'] },
    'formula.dbr': { Class: 'ItemArtifactFormula', artifactName: 'made.dbr' },
    'boots.dbr': { Class: 'ArmorProtective_Feet' },
    'both.dbr': { Class: 'ArmorProtective_Feet' },
    'made.dbr': { Class: 'ArmorProtective_Feet' },
    'other.dbr': { Class: 'ArmorProtective_Feet' },
    'records/items/aug.dbr': { Class: 'ItemEnchantment', factionSource: 'User7' },
  };
  const names: Record<string, string> = { tagFactionUser0: 'Rovers', tagFactionUser7: 'The Black Legion' };
  const db = { names: () => Object.keys(recs), get: (p: string) => recs[p.toLowerCase()], tag: (t: unknown) => (typeof t === 'string' ? (names[t] ?? t) : '') };
  const stock = factionStock(db as never);
  assert.deepEqual(stock.factions, [{ id: 'User0', name: 'Rovers' }, { id: 'User7', name: 'The Black Legion' }]);
  // the lowest standing it is sold at
  assert.deepEqual(stock.of('boots.dbr'), [{ faction: 'User0', name: 'Rovers', standing: 6 }]);
  assert.deepEqual(stock.of('both.dbr').map((o) => [o.faction, o.standing]), [['User0', 6], ['User7', 7]]);
  assert.deepEqual(stock.of('made.dbr'), [{ faction: 'User0', name: 'Rovers', standing: 8, blueprint: true }]);
  // an ordinary merchant of the faction is no quartermaster; an item that only names its faction has no known standing
  assert.deepEqual(stock.of('other.dbr'), []);
  assert.deepEqual(stock.of('records/items/aug.dbr'), [{ faction: 'User7', name: 'The Black Legion', standing: 0 }]);

  const saved = SAVE_FACTIONS.map(() => ({ value: 0 }));
  saved[SAVE_FACTIONS.indexOf('User0')].value = 5000;
  saved[SAVE_FACTIONS.indexOf('User7')].value = -3000;
  const mine = renown(db as never, saved, stock.factions);
  assert.deepEqual(mine.map((r) => [r.name, r.rank, r.standing]), [['Rovers', 6, 'Respected'], ['The Black Legion', 0, '']]);
  assert.equal(renown(db as never, undefined, stock.factions)[0].rank, 0);

  const ix = ['boots.dbr', 'both.dbr', 'made.dbr', 'other.dbr', 'records/items/aug.dbr'].map((record) => ({ record, name: record, type: 'feet', rarity: 'Common', level: 1, factions: stock.of(record), attrs: {}, skillLevels: {}, modifiers: [], text: [] }));
  const found = (q: object) => searchItems(ix as never, q).items.map((e) => e.record).sort();
  assert.deepEqual(found({ factions: ['User7'] }), ['both.dbr', 'records/items/aug.dbr']);
  assert.deepEqual(found({ factions: ['User0', 'User7'] }).length, 4);
  const standing = Object.fromEntries(mine.map((r) => [r.id, r.rank]));
  // Respected with the Rovers: not the Revered blueprint, and nothing of the Legion's
  assert.deepEqual(found({ standing }), ['boots.dbr', 'both.dbr']);
  assert.deepEqual(found({ standing, factions: ['User7'] }), []);
  assert.deepEqual(found({ standing: { User7: 5 } }), ['records/items/aug.dbr']);
  assert.equal(queryProblem({ factions: ['User0'], standing: { User0: 6 } }), undefined);
  assert.match(queryProblem({ standing: { User0: 'high' } })!, /standing/);
  assert.match(queryProblem({ factions: 'User0' })!, /factions/);
});

test('kinds of equipment by class, and what a component marked for some of them can go on', async () => {
  const { fitOfClass, fitsClass, fitLabel } = await import('../src/core/fits.ts');
  assert.equal(fitOfClass('WeaponMelee_Sword2h'), 'sword2h');
  assert.equal(fitOfClass('ArmorProtective_Head'), 'head');
  assert.equal(fitOfClass('weaponarmor_shield'), 'shield');
  assert.equal(fitOfClass('WeaponHunting_Ranged1h'), 'ranged1h');
  assert.equal(fitOfClass('ItemArtifact'), undefined);
  assert.equal(fitOfClass('ArmorProtective_constructor'), undefined);
  assert.ok(fitsClass(['head', 'chest'], 'ArmorProtective_Chest') && !fitsClass(['head', 'chest'], 'ArmorJewelry_Ring'));
  // one the game marks for nothing is not held back, but nothing goes on a relic
  assert.ok(fitsClass(undefined, 'ArmorJewelry_Ring') && !fitsClass(undefined, 'ItemArtifact'));
  assert.equal(fitLabel('sword2h'), 'two-handed sword');
  assert.equal(fitLabel('toString'), 'toString');
});

test('real data: components and augments are found by what they go on, and skill bonuses say what they are to', { skip: !existsSync('data/game/database/database.arz') }, async () => {
  const { buildItemIndex, searchItems, queryProblem } = await import('../src/core/items.ts');
  const { FITS } = await import('../src/core/fits.ts');
  const ix = buildItemIndex(new GameDB(GAME));
  const n = (q: Parameters<typeof searchItems>[1]) => searchItems(ix, { ...q, limit: 50000 });
  const rings = n({ fits: ['ring'] });
  assert.ok(rings.total > 20);
  // what attaches to a ring, and the prefixes and suffixes that drop on one; nothing else
  assert.ok(rings.items.every((e) => ((e.type === 'component' || e.type === 'augment') && (!e.fits || e.fits.includes('ring'))) || ((e.type === 'prefix' || e.type === 'suffix') && e.fits!.includes('ring'))));
  assert.ok(rings.items.some((e) => e.type === 'component') && rings.items.some((e) => e.type === 'augment'));
  // an augment for jewelry is not offered for a two-handed weapon
  const twoHand = new Set(n({ fits: ['sword2h'], types: ['augment'] }).items.map((e) => e.record));
  const jewel = n({ fits: ['ring'], types: ['augment'] }).items.filter((e) => e.fits);
  assert.ok(twoHand.size > 0 && jewel.length > 0 && jewel.every((e) => !twoHand.has(e.record)));
  // either kind is enough
  assert.ok(n({ fits: ['ring', 'sword2h'] }).total >= Math.max(rings.total, twoHand.size));
  // nearly every component and augment is marked, with kinds the app knows
  const parts = ix.filter((e) => e.type === 'component' || e.type === 'augment');
  assert.ok(parts.filter((e) => !e.fits).length < parts.length / 20);
  assert.ok(parts.every((e) => (e.fits ?? []).every((f) => (FITS as readonly string[]).includes(f))));
  // equipment says what it counts as
  assert.ok(ix.filter((e) => e.type === 'weapon' || e.type === 'ring' || e.type === 'head' || e.type === 'shield').every((e) => e.fitsAs && (FITS as readonly string[]).includes(e.fitsAs)));
  assert.ok(ix.filter((e) => e.type === 'relic' || e.type === 'prefix').every((e) => !e.fitsAs));
  // by record, whatever the case
  const one = parts[0];
  assert.deepEqual(n({ records: [one.record.toUpperCase()] }).items.map((e) => e.record), [one.record]);
  assert.equal(n({ records: [] }).total, 0);
  assert.ok(queryProblem({ fits: 'ring' }) && queryProblem({ records: [1] }) && !queryProblem({ fits: ['ring'], records: ['x'] }));
  // each skill line has what it is a bonus to
  assert.ok(ix.every((e) => e.skillRefs.length === e.skills.length));
  const skel = ix.find((e) => e.skills.some((l) => /to Raise Skeletons$/.test(l)))!;
  const ref = skel.skillRefs[skel.skills.findIndex((l) => /to Raise Skeletons$/.test(l))];
  assert.equal(ref.cls, 'Necromancer');
  assert.ok(ref.skill && ref.skill === ref.skill.toLowerCase());
  const wide = ix.find((e) => e.skills.some((l) => /to all skills in Necromancer$/.test(l)))!;
  {
    const i = wide.skills.findIndex((l) => /to all skills in Necromancer$/.test(l));
    // with the levels the line says
    assert.deepEqual(wide.skillRefs[i], { cls: 'Necromancer', levels: Number(/^\+(\d+)/.exec(wide.skills[i])![1]) });
  }
  const all = ix.find((e) => e.skills.some((l) => /to all skills$/.test(l)))!;
  {
    const i = all.skills.findIndex((l) => /to all skills$/.test(l));
    assert.deepEqual(all.skillRefs[i], { all: true, levels: Number(/^\+(\d+)/.exec(all.skills[i])![1]) });
  }
  assert.ok(ix.some((e) => e.modifiers.some((m) => m.record && m.mastery)));
});

test('real data: a skill is never shown as a record path', { skip: !existsSync('data/game/database/database.arz') }, async () => {
  const { buildItemIndex } = await import('../src/core/items.ts');
  const { skillDisplayName } = await import('../src/core/engine/sim.ts');
  const db = new GameDB(GAME);
  // a pet modifier keeps its name two records on: the pet's skill, then that skill's buff
  assert.equal(skillDisplayName(db, 'records/skills/playerclass06/totem2_petmodifier.dbr'), 'Blood Pact');
  assert.ok(!/[/.]/.test(skillDisplayName(db, 'records/skills/nonplayerskillsgdx2/bossskills/final/p1_gazeofkorvaak.dbr')));
  assert.equal(skillDisplayName(db, 'records/nothing/there_at_all.dbr'), 'there at all');
  const path = /records\/|\.dbr/;
  for (const e of buildItemIndex(db)) {
    for (const l of [...e.skills, ...(e.setBonus?.lines ?? []), ...e.modifiers.map((m) => m.skill), e.grants ?? '', e.skill?.name ?? '']) assert.ok(!path.test(l), `${e.record}: ${l}`);
  }
});

test('item search: seen is what a save has ever held, and what is held now counts too', async () => {
  const { searchItems, queryProblem } = await import('../src/core/items.ts');
  const e = (record: string) => ({ record, name: record, type: 'ring', subtype: '', rarity: 'Rare', level: 1, attrs: {}, skills: [], skillRefs: [], skillLevels: {}, modifiers: [], lines: [], petLines: [], text: [record] }) as unknown as Parameters<typeof searchItems>[0][number];
  const ix = [e('Held'), e('Sold'), e('Never')];
  const owned = new Set(['held']);
  const seen = new Set(['sold']);
  const names = (q: Parameters<typeof searchItems>[1]) => searchItems(ix, q, owned, seen).items.map((x) => x.record).sort();
  assert.deepEqual(names({ seen: true }), ['Held', 'Sold']);
  assert.deepEqual(names({ owned: true }), ['Held']);
  assert.deepEqual(names({ owned: true, seen: true }), ['Held']);
  assert.deepEqual(names({}), ['Held', 'Never', 'Sold']);
  // with no record at all nothing has been seen
  assert.equal(searchItems(ix, { seen: true }).total, 0);
  assert.ok(queryProblem({ seen: 'yes' }) && !queryProblem({ seen: true }));
});

test('resistance reduction order: stacking, then percent on what is left above zero, then flat', async () => {
  const { reduceResist } = await import('../src/core/engine/boss.ts');
  assert.equal(reduceResist(80, 30, 20, 10), 30);
  // nothing is left above zero for the percent reduction to scale
  assert.equal(reduceResist(20, 30, 50, 10), -20);
  assert.equal(reduceResist(0, 0, 0, 0), 0);
});

test('when a debuff is on: auras always, long ones kept up, short ones part of the time', async () => {
  const { debuffTiming } = await import('../src/core/engine/debuffs.ts');
  const fx = [{ types: [], value: 1, duration: 5, text: '' }];
  assert.ok(debuffTiming([{ Class: 'Skill_BuffRadiusToggled' }], 1, []).always);
  assert.ok(debuffTiming([{ Class: 'Skill_AttackWeapon' }], 1, fx).always);
  const kept = debuffTiming([{ Class: 'Skill_AttackRadius', skillCooldownTime: 4 }], 1, fx);
  assert.ok(kept.always && kept.uptime === 1);
  const timed = debuffTiming([{ Class: 'Skill_AttackRadius', skillCooldownTime: 20 }], 1, fx);
  assert.ok(!timed.always && Math.abs(timed.uptime - 0.25) < 1e-9 && /25% of the time/.test(timed.text));
  // cooldown reduction can make it constant; a recharge from outside counts when the skill has none
  assert.ok(debuffTiming([{ Class: 'Skill_AttackRadius', skillCooldownTime: 6 }], 1, fx, { cdr: 20 }).always);
  assert.ok(!debuffTiming([{ Class: 'Skill_AttackRadius' }], 1, fx, { delay: 12 }).always);
  // no duration anywhere: timed, and it says the data does not tell
  const blind = debuffTiming([{ Class: 'Skill_AttackRadius', skillCooldownTime: 9 }], 1, []);
  assert.ok(!blind.always && blind.uptime === 0);
  // a chance to land is never constant
  assert.ok(!debuffTiming([{ Class: 'Skill_AttackWeapon' }], 1, [{ types: [], value: 1, duration: 5, chance: 30, text: '' }]).always);
});

test('real data: a boss fight shows both sides, with constant and timed reductions told apart', { skip: !existsSync('data/game/database/database.arz') }, async () => {
  const { bossList, bossFight } = await import('../src/core/engine/boss.ts');
  const { newBuild } = await import('../src/core/newbuild.ts');
  const db = new GameDB(GAME);
  const list = bossList(db);
  assert.ok(list.length > 500 && list[0].kind === 'SuperBoss' && list.every((b) => b.name && !/^tag/i.test(b.name)));
  const ravager = list.find((b) => b.name === 'Ravager of Flesh')!;
  const b = newBuild('t', 100);
  const fight = bossFight(db, simulate(db, b), ravager.record, 100);
  assert.equal(fight.boss.level, 100);
  assert.ok(fight.boss.attacks.length > 0);
  // a bare character takes nothing off the boss: both columns are its own resistance
  assert.ok(fight.onBoss.every((r) => r.always === r.base && r.all === r.base && r.parts.length === 0));
  assert.ok(fight.onBoss.some((r) => r.base > 0));
  // the boss lowers the character's resistances, and each reduction says when it is on
  const hit = fight.onYou.filter((r) => r.parts.length);
  assert.ok(hit.length > 0 && hit.every((r) => r.all <= r.always && r.parts.every((p) => p.when && p.value > 0)));
  assert.ok(fight.onYou.every((r) => r.cap === undefined || (r.always <= r.cap && r.all <= r.cap)));
  assert.ok(fight.theirs.length > 0 && fight.theirs.every((s) => s.owner === 'Ravager of Flesh' && s.when));
  assert.ok(fight.onYou.every((r) => Math.abs(r.takenAll - (1 - r.all / 100)) < 1e-9));
  // out of its level range the boss is taken at the nearest level it has, and that is said
  const low = bossFight(db, simulate(db, b), ravager.record, 0);
  assert.ok(low.boss.level >= ravager.minLevel);
  assert.throws(() => bossFight(db, simulate(db, b), 'records/items/gearhead/d113_head.dbr', 100), /unknown boss/);
});

test('real data: a component or augment moves onto another item only if it can go on it', { skip: !existsSync('data/game/database/database.arz') }, async () => {
  const { canAttach } = await import('../src/core/candidates.ts');
  const db = new GameDB(GAME);
  const jewelAugment = 'records/items/enchants/b13a_enchant.dbr';
  assert.ok(canAttach(db, jewelAugment, 'records/items/gearaccessories/rings/a008_ring02.dbr'));
  assert.ok(!canAttach(db, jewelAugment, 'records/items/gearhead/d113_head.dbr'));
  assert.ok(canAttach(db, 'records/items/materia/compb_livingarmor.dbr', 'records/items/gearhead/d113_head.dbr'));
  assert.ok(!canAttach(db, 'records/items/materia/compb_livingarmor.dbr', 'records/items/gearweapons/caster/d115_scepter.dbr'));
  // nothing goes on a relic, and a record that is not there goes nowhere
  assert.ok(!canAttach(db, jewelAugment, 'records/items/gearrelic/d001_relic.dbr') && !canAttach(db, 'records/none.dbr', 'records/items/gearhead/d113_head.dbr'));
});

test('boss fight: each effect is constant or timed on its own, and what the game counts once is marked once', async () => {
  const { fights } = await import('../src/core/engine/boss.ts');
  const rr = (reduction: 'stack' | 'flat' | 'percent', value: number, more: object = {}) => ({ reduction, types: ['Fire'], value, text: '', ...more });
  const fire = (sources: Parameters<typeof fights>[0], base = 50) => fights(sources, () => ({ value: base })).find((r) => r.type === 'Fire')!;
  // the same skill from two sources: one is counted, the other is not
  const twice = fire([
    { owner: 'You', name: 'Curse', via: '', effects: [rr('stack', 20)], timing: { always: true, uptime: 1, text: 'aura' } },
    { owner: 'You', name: 'Curse', via: '', effects: [rr('stack', 20)], timing: { always: true, uptime: 1, text: 'aura' } },
  ]);
  assert.equal(twice.always, 30);
  assert.deepEqual(twice.parts.map((p) => p.counted.all), [true, false]);
  assert.deepEqual(twice.parts.map((p) => p.counted.always), [true, false]);
  // one skill, recharge 5s: a 10s flat reduction is constant, a 2s stacking one is timed
  const mixed = fire([{ owner: 'You', name: 'Blast', via: '', effects: [rr('flat', 10, { duration: 10 }), rr('stack', 20, { duration: 2 })], timing: { always: true, uptime: 1, duration: 10, recharge: 5, text: 'lasts 10s, recharge 5s: can be kept up' } }]);
  assert.equal(mixed.always, 40);
  assert.equal(mixed.all, 20);
  assert.deepEqual(mixed.parts.map((p) => [p.kind, p.always]), [['flat', true], ['stack', false]]);
  assert.match(mixed.parts[1].when, /2s of every 5s/);
  // a chance on one effect does not make the sure one timed
  const chancy = fire([{ owner: 'You', name: 'Hit', via: '', effects: [rr('flat', 10, { duration: 5, chance: 30 }), rr('stack', 20)], timing: { always: false, uptime: 0.3, duration: 5, text: '' } }]);
  assert.equal(chancy.always, 30);
  assert.equal(chancy.all, 20);
  // a lower flat reduction is outdone by a higher one
  const two = fire([
    { owner: 'You', name: 'A', via: '', effects: [rr('flat', 10)] },
    { owner: 'Pet', name: 'B', via: '', effects: [rr('flat', 25)] },
  ]);
  assert.equal(two.all, 25);
  assert.deepEqual(two.parts.map((p) => [p.value, p.counted.all]), [[25, true], [10, false]]);
});

test('real data: a boss fight gives each attack after resistances on every target, and damage per second each way', { skip: !existsSync('data/game/database/database.arz') || !existsSync(roon) }, async () => {
  const { bossFight, bossList } = await import('../src/core/engine/boss.ts');
  const db = new GameDB(GAME);
  const ravager = bossList(db).find((x) => x.name === 'Ravager of Flesh')!;
  const sim = simulate(db, buildFromSave(parseCharacter(readFileSync(roon))));
  assert.ok(sim.pets.length > 0);
  const f = bossFight(db, sim, ravager.record, 100);
  assert.equal(f.targets[0].kind, 'you');
  assert.equal(f.targets.length, 1 + sim.pets.length);
  assert.ok(f.targets.every((t) => t.health > 0));
  const dealing = f.attacks.filter((a) => a.rows.length);
  assert.ok(dealing.length > 0);
  for (const a of dealing)
    for (const r of a.rows) {
      assert.equal(r.after.length, f.targets.length);
      r.after.forEach((v, i) => {
        const res = f.targets[i].resist[r.type.replace(/^Slow/, '')];
        assert.ok(Math.abs(v.always - r.raw * (1 - (res?.always ?? 0) / 100)) < 1e-6);
        // timed reductions only ever let more through
        assert.ok(v.all >= v.always - 1e-9);
      });
    }
  const d = f.dps;
  assert.ok(d.toBoss.raw > 0 && d.pets.length === sim.petSummary.rows.length);
  assert.ok(Math.abs(d.toBoss.always - ((d.you?.always ?? 0) + d.pets.reduce((a, p) => a + p.always, 0))) < 1e-6);
  assert.ok(d.bossHealth > 0 && d.killSeconds && Math.abs(d.killSeconds.always - d.bossHealth / d.toBoss.always) < 1e-6);
  assert.equal(d.fromBoss.length, f.targets.length);
  assert.ok(d.fromBoss.every((x) => x.raw > 0 && x.all >= x.always - 1e-9));
});

test('devotion search: star bonuses, celestial powers at their highest level, and what a power is', { skip: !existsSync(`${GAME}/database/database.arz`) }, async () => {
  const { GameDB } = await import('../src/core/gamedb.ts');
  const { devotionLayout } = await import('../src/core/layout.ts');
  const { searchDevotions, devoAttrOptions, devoAttr } = await import('../src/core/devosearch.ts');
  const list = devotionLayout(new GameDB(GAME)).constellations;
  const names = (q: Parameters<typeof searchDevotions>[1]) => searchDevotions(list, q).map((c) => c.name);
  // every power says what it is, and its level is the top of its experience table, not 1
  const powers = list.flatMap((c) => c.stars).filter((s) => s.power);
  assert.ok(powers.length > 50);
  for (const s of powers) assert.ok(s.powerLines?.length && s.powerDescription && s.powerKind && (s.powerMaxLevel ?? 0) >= 10, s.power);
  // resistance reduction on a power, on what a power summons, and by text
  assert.ok(names({ attrs: [{ id: 'rr:any:Chaos', where: 'power' }] }).includes('Manticore'));
  assert.ok(names({ attrs: [{ id: 'rr:stack:Aether' }] }).includes('Widow'));
  assert.deepEqual(names({ attrs: [{ id: 'rr:any:Chaos', where: 'stars' }] }), []);
  assert.ok(names({ text: '"elemental storm"' }).length === 1);
  // star bonuses are those of the whole constellation, largest first
  const fire = searchDevotions(list, { attrs: [{ id: 'offensiveFireModifier', where: 'stars' }] });
  assert.ok(fire.length > 3 && fire.every((c, i) => !i || devoAttr(fire[i - 1], 'offensiveFireModifier').value >= devoAttr(c, 'offensiveFireModifier').value));
  // which powers the game lets sit on a pet summon: attacks set off by attacking, not buffs on the character or powers set off by being hit
  const petPowers = powers.filter((s) => s.powerOnPets).map((s) => s.power);
  for (const p of ['Twin Fangs', 'Elemental Storm', "Wendigo's Mark", 'Blind Fury']) assert.ok(petPowers.includes(p), p);
  for (const p of ["Shepherd's Call", 'Turtle Shell', 'Healing Rain', "Bysmiel's Command", 'Fetid Pool']) assert.ok(!petPowers.includes(p), p);
  assert.ok(names({ onPets: true }).includes('Bat') && !names({ onPets: true }).includes("Shepherd's Crook") && names({ onPets: true }).length === petPowers.length);
  // kinds of power, affinity, state, and the modes
  assert.ok(names({ power: 'summon' }).includes('Revenant') && !names({ power: 'none' }).some((n) => names({ power: 'any' }).includes(n)));
  assert.equal(names({ power: 'any' }).length + names({ power: 'none' }).length, list.length);
  assert.ok(searchDevotions(list, { afford: {} }).length > 0 && searchDevotions(list, { afford: {} }).every((c) => !Object.keys(c.requires).length));
  assert.ok(searchDevotions(list, { gives: ['Chaos'] }).length > 3 && searchDevotions(list, { gives: ['Chaos'] }).every((c) => c.grants.Chaos > 0));
  const one = list[0];
  assert.deepEqual(searchDevotions(list, { taken: true }, (c) => (c === one ? 1 : 0)), [one]);
  const not = names({ attrs: [{ id: 'offensiveFireModifier' }, { id: 'rr:any:any', mode: 'not' }] });
  assert.ok(not.length > 0 && not.length < fire.length + 5 && !not.includes('Ulzuin\'s Torch') === names({ attrs: [{ id: 'rr:any:any' }] }).includes('Ulzuin\'s Torch'));
  assert.ok(devoAttrOptions(list).some((o) => o.id === 'skill:skillCooldownTime' && o.where.power));
});

test('real data: a skill with its modifiers counted in, and every total is what its lines add up to', { skip: !existsSync(`${GAME}/database/database.arz`) || !existsSync(roon) }, () => {
  const db = new GameDB(GAME);
  const build = buildFromSave(parseCharacter(readFileSync(roon)));
  const P = 'records/skills/playerclass08/';
  for (const k of Object.keys(build.skills)) if (k.toLowerCase().startsWith(P + 'soulsiphon')) delete build.skills[k];
  build.skills[P + 'soulsiphon1.dbr'] = 12;
  build.skills[P + 'soulsiphon1b.dbr'] = 1; // Sear Souls: vitality to aether, 10% less damage
  build.skills[P + 'soulsiphon2.dbr'] = 8;
  build.equipment.head = { base: 'records/items/gearhead/d317_head.dbr' }; // +15% converted to health, +2s
  build.equipment.amulet = { base: 'records/items/gearaccessories/necklaces/d122_necklace.dbr' }; // +160 aether, +1s
  const sim = simulate(db, build);
  const siphon = sim.skills.find((s) => s.record === P + 'soulsiphon1.dbr')!;
  const t = siphon.totals!;
  assert.ok(t.onEnemy);
  const attr = (key: string) => t.attrs.find((a) => a.key === key)!;
  // modifiers are not skills of their own here, and point at the skill they change
  const mods = sim.skills.filter((s) => s.parentRecord === siphon.record);
  assert.ok(mods.length >= 4);
  assert.ok(mods.every((m) => !m.totals));
  // the two sources of life steal stack, and the health returned is that share of the hit
  assert.equal(attr('offensiveLifeLeech').value, 39);
  assert.equal(attr('offensiveLifeLeech').steps.filter((s) => s.op === '+').length, 2);
  const hit = attr('dmg:hit');
  assert.ok(Math.abs(hit.value - siphon.attack!.damage.totalMin) < 1e-6);
  assert.ok(Math.abs(attr('dmg:leech').value - hit.value * 0.39) < 1e-6);
  // duration: the skill, the transmuter and both items
  assert.equal(attr('skillActiveDuration').steps.filter((s) => s.op === '+').length, 4);
  // Sear Souls: the skill's vitality becomes aether, and everything is a tenth less
  assert.ok(attr('dmg:Life').steps.some((s) => s.label === 'converted to Aether' && s.value < 0));
  assert.ok(attr('dmg:Aether').steps.some((s) => s.op === '×' && s.value === -10));
  assert.ok(attr('dmg:Aether').steps.some((s) => s.label === 'converted from Vitality'));

  // every breakdown of every skill replays to the figures it states
  let checked = 0;
  for (const s of sim.skills) {
    for (const a of s.totals?.attrs ?? []) {
      let lo = 0;
      let hi = 0;
      a.steps.forEach((st, i) => {
        const max = st.max ?? st.value;
        if (st.op === '+') (lo += st.value), (hi += max);
        else if (st.op === '×') (lo *= 1 + st.value / 100), (hi *= 1 + st.value / 100);
        else if (st.op === '%') (lo *= st.value / 100), (hi *= st.value / 100);
        else {
          if (i > 0) {
            assert.ok(Math.abs(lo - st.value) < 1e-6 && Math.abs(hi - max) < 1e-6, `${s.name} / ${a.label}: "${st.label}" says ${st.value}-${max}, the lines give ${lo}-${hi}`);
            checked++;
          }
          lo = st.value;
          hi = max;
        }
      });
      assert.ok(Math.abs(lo - a.value) < 1e-6 && Math.abs(hi - (a.max ?? a.value)) < 1e-6, `${s.name} / ${a.label}: ends at ${lo}-${hi}, shown as ${a.value}-${a.max ?? a.value}`);
    }
  }
  assert.ok(checked > 50);
});

test('awakening: items that can be made into a better version, and what that takes', { skip: !existsSync(`${GAME}/database/database.arz`) }, async () => {
  const { buildItemIndex, searchItems, queryProblem } = await import('../src/core/items.ts');
  const { awakenLine } = await import('../src/core/awaken.ts');
  const ix = buildItemIndex(new GameDB(GAME));
  const can = searchItems(ix, { awakening: ['can'], limit: 1000 }).items;
  const made = searchItems(ix, { awakening: ['made'], limit: 1000 }).items;
  assert.ok(can.length > 100 && can.length === made.length, `${can.length} can be awakened, ${made.length} awakened`);
  const byRecord = new Map(ix.map((e) => [e.record.toLowerCase(), e]));
  for (const e of can) {
    const to = byRecord.get(e.awakens!.record);
    assert.ok(to, `${e.name}: the awakened version is an item`);
    assert.equal(to.awakenedFrom?.record, e.record.toLowerCase());
    assert.ok(e.awakens!.needs.length && e.awakens!.cost > 0, `${e.name}: needs something`);
  }
  const bolt = can.find((e) => e.name === 'Mythical Boltspitter')!;
  assert.match(awakenLine(bolt.awakens!), /^Can be awakened into Boltspitter \(Legendary\): 12 Ashes of Awakening, .*200,000 iron$/);
  assert.ok(searchItems(ix, { text: '"can be awakened"', limit: 1000 }).total === can.length);
  assert.equal(queryProblem({ awakening: 'can' }), 'awakening must be a list of strings');
});
