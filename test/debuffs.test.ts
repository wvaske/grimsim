import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { debuffEffects, summarizeDebuffs, targetsEnemy, RESIST_TYPES, type DebuffSource } from '../src/core/engine/debuffs.ts';
import { attackRow } from '../src/core/engine/sim.ts';

const GAME = process.env.GD_GAME ?? 'data/game';
const roon = 'data/save/main/_Roon/player.gdc';

test('debuff effects of a record', () => {
  const curse = { Class: 'SkillBuff_Debuf', defensivePhysical: [-5, -8], defensiveElementalResistance: [-3, -6], characterRunSpeedModifier: [-25, -28], characterDefensiveAbility: [-15, -30], defensiveFire: [10, 10] };
  assert.ok(targetsEnemy(curse));
  assert.ok(!targetsEnemy({ Class: 'Skill_Passive' }));
  assert.ok(targetsEnemy({ Class: 'Skill_Passive', debufSkill: 1 }));
  const e = debuffEffects(curse, 2, true);
  const phys = e.find((x) => x.types.includes('Physical'))!;
  assert.deepEqual([phys.reduction, phys.value, phys.text], ['stack', 8, '-8% Physical Resistance']);
  const ele = e.find((x) => x.types.includes('Fire'))!;
  assert.deepEqual(ele.types, ['Fire', 'Cold', 'Lightning']);
  assert.equal(ele.value, 6);
  assert.ok(e.some((x) => x.text === '-28% Movement Speed'));
  assert.ok(e.some((x) => x.text === '-30 Defensive Ability'));
  // a positive resistance is not a debuff, and nothing negative counts on a self buff
  assert.equal(e.length, 4);
  assert.deepEqual(debuffEffects(curse, 2, false), []);

  const onHit = { offensiveTotalResistanceReductionAbsoluteMin: 25, offensiveTotalResistanceReductionAbsoluteDurationMin: 6, offensiveElementalResistanceReductionPercentMin: 20, offensiveElementalResistanceReductionPercentChance: 50, offensiveStunMin: 1.5, offensiveSlowTotalSpeedMin: 33, offensiveSlowTotalSpeedDurationMin: 3, offensiveTauntMin: 40 };
  const h = debuffEffects(onHit, 1, false);
  const flat = h.find((x) => x.reduction === 'flat')!;
  assert.equal(flat.types.length, RESIST_TYPES.length);
  assert.equal(flat.text, "25 Reduced target's All Resistances for 6s");
  const pct = h.find((x) => x.reduction === 'percent')!;
  assert.equal(pct.text, "20% Reduced target's Elemental Resistances (50% chance)");
  assert.ok(h.some((x) => x.text === 'Stun target for 1.5s' && x.duration === 1.5));
  assert.ok(h.some((x) => x.text === '33% Slower target Total Speed for 3s'));
  // threat is not a debuff
  assert.equal(h.length, 4);
});

test('resistance reductions combine as the game does', () => {
  const stack = (v: number, types = ['Fire']) => ({ reduction: 'stack' as const, types, value: v, text: '' });
  const src = (owner: string, name: string, effects: DebuffSource['effects']): DebuffSource => ({ owner, name, via: '', effects });
  const s = summarizeDebuffs([
    src('You', 'Curse', [stack(20)]),
    src('You', 'Wrath', [stack(10, ['Fire', 'Cold'])]),
    // two pets with the same skill: counted once, at the higher value
    src('Hound A', 'Bite', [stack(12)]),
    src('Hound B', 'Bite', [stack(15)]),
    src('You', 'Ring', [{ reduction: 'flat', types: ['Fire'], value: 8, text: '' }]),
    src('Hound A', 'Claw', [{ reduction: 'flat', types: ['Fire'], value: 25, text: '' }]),
    src('You', 'Staff', [{ reduction: 'percent', types: ['Fire'], value: 20, text: '' }, { types: [], value: 3, text: 'Stun' }]),
    src('You', 'Wand', [{ reduction: 'percent', types: ['Fire'], value: 30, text: '' }]),
  ]);
  const fire = s.resist.find((r) => r.type === 'Fire')!;
  assert.equal(fire.stack, 20 + 10 + 15);
  assert.deepEqual(fire.stackParts.map((p) => p.name), ['Curse', 'Bite', 'Wrath']);
  assert.deepEqual([fire.flat, fire.flatFrom], [25, 'Claw (Hound A)']);
  assert.deepEqual([fire.percent, fire.percentFrom], [30, 'Wand']);
  const cold = s.resist.find((r) => r.type === 'Cold')!;
  assert.deepEqual([cold.stack, cold.flat, cold.percent], [10, 0, 0]);
  assert.equal(s.resist.length, RESIST_TYPES.length);
  assert.ok(summarizeDebuffs([]).resist.every((r) => !r.stack && !r.flat && !r.percent));
});

test('damage per second from a use rate', () => {
  const line = (type: string, v: number, m: number) => ({ type, baseMin: v, baseMax: v, min: v, max: v, pct: 0, pctParts: [], finalMin: v * m, finalMax: v * m });
  const attack = { name: 'x', weaponPct: 0, notes: [], damage: { lines: [line('Fire', 100, 2), line('SlowFire', 10, 3)], flows: [], totalMin: 200, totalMax: 200, dotPerSecond: 30 } };
  // twice a second: the burn runs all the time
  assert.equal(attackRow('k', 'g', attack, { perSecond: 2, note: '' }).dps, 200 * 2 + 30);
  // once every 10 seconds: the burn covers 3 of them
  assert.ok(Math.abs(attackRow('k', 'g', attack, { perSecond: 0.1, note: '' }).dps! - (20 + 30 * 0.3)) < 1e-9);
  assert.equal(attackRow('k', 'g', attack).dps, undefined);
  assert.equal(attackRow('k', 'g', attack, { perSecond: 0, note: '' }).dps, undefined);
});

test('a real character: debuffs, rates and granted skills', { skip: !existsSync(`${GAME}/database/database.arz`) || !existsSync(roon) }, async () => {
  const { GameDB } = await import('../src/core/gamedb.ts');
  const { parseCharacter } = await import('../src/core/save/parse.ts');
  const { buildFromSave } = await import('../src/core/engine/build.ts');
  const { simulate } = await import('../src/core/engine/sim.ts');
  const r = simulate(new GameDB(GAME), buildFromSave(parseCharacter(readFileSync(roon))));
  const curse = r.debuffs.sources.find((s) => s.name === 'Curse of Frailty')!;
  assert.equal(curse.owner, 'You');
  assert.ok(curse.effects.some((e) => e.reduction === 'stack' && e.types.includes('Physical')));
  assert.ok(r.debuffs.sources.some((s) => s.owner !== 'You' && s.effects.some((e) => e.reduction === 'flat')));
  // nothing that only generates threat, and no character buff listed as a debuff
  assert.ok(!r.debuffs.sources.some((s) => s.effects.some((e) => /Taunt/.test(e.text))));
  for (const res of r.debuffs.resist) assert.ok(Math.abs(res.stack - res.stackParts.reduce((a, p) => a + p.value, 0)) < 1e-9);
  const weapon = r.attacks.find((a) => a.key === 'weapon')!;
  assert.ok(weapon.rate! > 0.5 && weapon.rate! < 5);
  assert.ok(Math.abs(weapon.dps! - (weapon.total * weapon.rate! + weapon.dotTotal * Math.min(1, 3 * weapon.rate!))) < 1e-6);
  // procs are upper bounds, things the player uses are not
  assert.ok(!weapon.ceiling);
  for (const a of r.attacks) if (a.group === 'Devotion' && a.rate) assert.equal(a.ceiling, true, a.name);
  for (const a of r.attacks) if (!['Devotion', 'Granted by items'].includes(a.group)) assert.ok(!a.ceiling, a.name);
  for (const a of r.attacks) if (a.cooldown) assert.ok(a.rate! >= 1 / a.cooldown - 1e-9, a.name);
  const granted = r.items.flatMap((i) => i.parts).filter((p) => p.skill);
  assert.ok(granted.length > 0);
  for (const p of granted) assert.ok(p.skill!.name && p.skill!.level >= 1 && p.skill!.lines.length + p.skill!.petLines.length + p.skill!.description.length > 0, p.name);
});

test('buffs: not attacks, on when they can be kept up, and shared with pets', { skip: !existsSync(`${GAME}/database/database.arz`) || !existsSync(roon) }, async () => {
  const { GameDB } = await import('../src/core/gamedb.ts');
  const { parseCharacter } = await import('../src/core/save/parse.ts');
  const { buildFromSave } = await import('../src/core/engine/build.ts');
  const { simulate } = await import('../src/core/engine/sim.ts');
  const db = new GameDB(GAME);
  const build = buildFromSave(parseCharacter(readFileSync(roon)));
  const on = simulate(db, build);
  const dreeg = on.skills.find((s) => s.name === 'Blood of Dreeg')!;
  // 60s duration against a 12s recharge: counted as up, and never listed as an attack
  assert.equal(dreeg.applied, true);
  assert.equal(dreeg.attack, undefined);
  assert.ok(!on.attacks.some((a) => a.name === 'Blood of Dreeg'));
  // a short emergency buff stays off until switched on
  assert.equal(on.skills.find((s) => s.name === 'Mercy')!.applied, false);
  // its flat acid damage reaches the pets, with the skill named as the source
  const acid = on.allyBuffs.find((s) => s.key === 'offensivePoisonMin')!;
  assert.ok(acid.value > 0 && acid.parts.every((p) => p.source.name === 'Blood of Dreeg'));

  // switched off: gone from the character and from the pets, and both deal less
  const off = simulate(db, { ...build, toggles: { ...build.toggles, [dreeg.record]: false } });
  assert.equal(off.skills.find((s) => s.name === 'Blood of Dreeg')!.applied, false);
  assert.ok(!off.allyBuffs.some((s) => s.parts.some((p) => p.source.name === 'Blood of Dreeg')));
  assert.ok(off.petSummary.total < on.petSummary.total);
  const weapon = (r: typeof on) => r.attacks.find((a) => a.key === 'weapon')!.total;
  assert.ok(weapon(off) < weapon(on));
  // every ordinary pet's Offensive Ability names the buff as a source while it is on, and none does when it is off
  const fromDreeg = (r: typeof on) => r.pets.filter((p) => !p.scalesWithPlayer).map((p) => p.variants.some((v) => v.stats.some((s) => s.key === 'characterOffensiveAbility' && s.parts.some((x) => x.source.name === 'Blood of Dreeg'))));
  assert.ok(fromDreeg(on).length > 0 && fromDreeg(on).every(Boolean));
  assert.ok(fromDreeg(off).every((x) => !x));
});

test('celestial powers count only when bound to a skill', { skip: !existsSync(`${GAME}/database/database.arz`) || !existsSync(roon) }, async () => {
  const { GameDB } = await import('../src/core/gamedb.ts');
  const { parseCharacter } = await import('../src/core/save/parse.ts');
  const { buildFromSave } = await import('../src/core/engine/build.ts');
  const { simulate } = await import('../src/core/engine/sim.ts');
  const db = new GameDB(GAME);
  const build = buildFromSave(parseCharacter(readFileSync(roon)));
  const r = simulate(db, build);
  const powers = r.skills.filter((s) => s.power);
  assert.equal(powers.length, 5);
  // every power in this save is bound, one of them to a skill granted by the relic
  assert.ok(powers.every((p) => p.power!.boundTo && p.power!.boundToName));
  assert.equal(powers.find((p) => p.name === 'Raise the Dead')!.power!.boundToName, 'Curse of Frailty');
  assert.equal(powers.find((p) => p.name === 'Twin Fangs')!.power!.boundToName, 'Summon Skeletal Servant');
  assert.ok(!r.warnings.some((w) => /not bound/.test(w)));
  assert.ok(r.skills.find((s) => s.name === 'Curse of Frailty')!.bindable);
  assert.ok(!powers.some((p) => p.bindable));

  // unbind Raise the Dead: its skeletons, and its share of the pet damage, are gone
  const raise = powers.find((p) => p.name === 'Raise the Dead')!;
  const loose = structuredClone(build);
  delete loose.bindings[raise.record];
  const u = simulate(db, loose);
  assert.deepEqual(u.skills.find((s) => s.record === raise.record)!.power, {});
  assert.ok(u.warnings.some((w) => /Raise the Dead is not bound/.test(w)));
  assert.ok(r.pets.some((p) => p.skill === raise.record) && !u.pets.some((p) => p.skill === raise.record));
  assert.ok(u.petSummary.total < r.petSummary.total);
  // bound to a skill the character does not have is the same as not bound
  const wrong = structuredClone(build);
  wrong.bindings[raise.record] = 'records/skills/playerclass01/nothere.dbr';
  assert.ok(!simulate(db, wrong).pets.some((p) => p.skill === raise.record));
  // bound to a mastery (not something a power can sit on) is also not bound; upper-case paths still match
  const onMastery = structuredClone(build);
  onMastery.bindings[raise.record] = r.skills.find((s) => s.cls === 'Skill_Mastery')!.record;
  assert.ok(!simulate(db, onMastery).pets.some((p) => p.skill === raise.record));
  const shouting = structuredClone(build);
  const target = shouting.bindings[raise.record];
  delete shouting.bindings[raise.record];
  shouting.bindings[raise.record.toUpperCase()] = target.toUpperCase();
  assert.ok(simulate(db, shouting).pets.some((p) => p.skill === raise.record));
  // an unbound attack power leaves the damage list
  const fangs = powers.find((p) => p.name === 'Twin Fangs')!;
  const noFangs = structuredClone(build);
  delete noFangs.bindings[fangs.record];
  assert.ok(r.attacks.some((a) => a.key === fangs.record) && !simulate(db, noFangs).attacks.some((a) => a.key === fangs.record));
});
