import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { candidates, foundItems, judge, metricsOf, skillPointChange, type Metrics } from '../src/core/candidates.ts';

const GAME = process.env.GD_GAME ?? 'data/game';
const roon = 'data/save/main/_Roon/player.gdc';

test('judging a swap', () => {
  const now: Metrics = { own: 1000, pets: 9000, health: 10000, oa: 2000, da: 2000, armor: 1000, resist: { Fire: 80, Cold: 50 } };
  assert.equal(judge(now, now).verdict, 'same');
  assert.equal(judge(now, now).score, 0);
  assert.equal(judge(now, { ...now, health: 11000 }).verdict, 'better');
  assert.equal(judge(now, { ...now, resist: { Fire: 80, Cold: 40 } }).verdict, 'worse');
  assert.equal(judge(now, { ...now, pets: 9900, resist: { Fire: 70, Cold: 50 } }).verdict, 'mixed');
  // damage counts by its share of all damage: doubling a small own attack is +10%, as is +11% on the pets
  assert.ok(Math.abs(judge(now, { ...now, own: 2000 }).score - 10) < 1e-9);
  // +10% health and 8 points of resistance lost: 10 - 8/4
  assert.ok(Math.abs(judge(now, { ...now, health: 11000, resist: { Fire: 72, Cold: 50 } }).score - 8) < 1e-9);
});

test('items in bags and stash are tried on the build', { skip: !existsSync(`${GAME}/database/database.arz`) || !existsSync(roon) }, async () => {
  const { GameDB } = await import('../src/core/gamedb.ts');
  const { parseCharacter } = await import('../src/core/save/parse.ts');
  const { buildFromSave } = await import('../src/core/engine/build.ts');
  const { simulate } = await import('../src/core/engine/sim.ts');
  const db = new GameDB(GAME);
  const save = parseCharacter(readFileSync(roon));
  const build = buildFromSave(save);
  const found = foundItems(save);
  assert.ok(found.some((f) => f.where === 'bag') && found.some((f) => f.where === 'stash'));
  const r = await candidates(db, build, found);
  assert.deepEqual(r.now, metricsOf(simulate(db, build)));
  assert.ok(r.wearable > 0 && r.wearable <= r.found && r.items.length <= r.wearable);
  assert.ok(r.items.length > 0);
  // sorted best first, and each one's numbers are those of the build with exactly that change made
  for (let i = 1; i < r.items.length; i++) assert.ok(r.items[i - 1].score >= r.items[i].score);
  for (const c of [r.items[0], r.items[r.items.length - 1]]) {
    const next = structuredClone(build);
    for (const [slot, ref] of Object.entries(c.equip)) {
      if (ref) next.equipment[slot as keyof typeof next.equipment] = ref;
      else delete next.equipment[slot as keyof typeof next.equipment];
    }
    assert.deepEqual(c.after, metricsOf(simulate(db, next)), c.item.name);
    assert.ok(c.places.length > 0);
  }
  // a two-handed weapon takes both hands; a shield or off-hand is offered while one is held, and takes it off
  const twoHander = r.items.find((c) => /2h$/i.test(c.item.itemClass));
  if (twoHander) assert.equal(twoHander.equip.offhand, build.equipment.offhand ? null : undefined);
  if (twoHander) {
    const holding = structuredClone(build);
    Object.assign(holding.equipment, { mainhand: twoHander.equip.mainhand });
    delete holding.equipment.offhand;
    const again = await candidates(db, holding, found);
    const second = again.items.filter((c) => /^WeaponArmor_/.test(c.item.itemClass));
    // at least as many as before: the one that was held is now only owned
    assert.ok(second.length >= r.items.filter((c) => /^WeaponArmor_/.test(c.item.itemClass)).length);
    for (const c of second) {
      assert.equal(c.equip.mainhand, null, c.item.name);
      assert.deepEqual(c.replaced.map((i) => i.slot).sort(), ['mainhand']);
    }
  }
  // what is replaced is given as worn now; skill bonuses are only those to skills with points
  for (const c of r.items) assert.deepEqual(c.replaced.map((i) => i.name), c.replaces);
  const bonus = r.items.filter((c) => c.skillBonuses.length > 0);
  for (const c of bonus) for (const l of c.skillBonuses) assert.ok(c.item.parts.some((p) => p.lines.some((x) => x.endsWith(l.replace(/^\+\d+ to /, '')))), `${c.item.name}: ${l}`);
  const none = structuredClone(build);
  none.skills = {};
  assert.ok((await candidates(db, none, found)).items.every((c) => c.skillBonuses.length === 0));
  // skill points: the sum of the level changes of skills with points, as the two simulations have them
  const sim0 = simulate(db, build);
  for (const c of r.items.slice(0, 40)) {
    const sp = c.skillPoints;
    assert.equal(sp.gained - sp.lost, sp.changes.reduce((a, x) => a + x.to - x.from, 0));
    assert.ok(sp.changes.every((x) => x.to !== x.from));
  }
  assert.deepEqual(skillPointChange(sim0, sim0), { gained: 0, lost: 0, changes: [] });
  // with this save some item moves a skill level; another save need not
  if (Object.values(build.skills).some((p) => p > 0)) assert.ok(r.items.every((c) => c.skillPoints.gained >= 0 && c.skillPoints.lost >= 0));
  // what the character has on in the game is found too, and offered again once the build no longer wears it
  assert.ok(found.some((f) => f.where === 'worn'));
  // (the weapons of the other set are worn but not on the build, so those may be listed)
  const on = new Set(Object.values(build.equipment).map((e) => JSON.stringify(e)));
  assert.ok(!r.items.some((c) => c.places.length === 1 && c.places[0] === 'Worn in the game' && Object.values(c.equip).some((e) => e && on.has(JSON.stringify(e)))));
  const bare = structuredClone(build);
  const wasHead = bare.equipment.head!;
  delete bare.equipment.head;
  const back = (await candidates(db, bare, found, { slot: 'head' })).items.find((c) => c.places.includes('Worn in the game'));
  assert.deepEqual(back?.equip.head, wasHead);
  assert.deepEqual(back?.after, r.now);
  // one owned copy is offered for one slot only; a second copy frees the other slot
  const ring = found.find((f) => f.where !== 'worn' && db.classOf(f.ref.base) === 'ArmorJewelry_Ring' && !Object.values(build.equipment).some((e) => JSON.stringify(e) === JSON.stringify(f.ref)));
  if (ring) {
    const copiesOwned = found.filter((f) => JSON.stringify(f.ref) === JSON.stringify(ring.ref)).length;
    const wearing = structuredClone(build);
    wearing.equipment.ring1 = ring.ref;
    const same = (c: { equip: Record<string, unknown> }) => Object.values(c.equip).some((e) => JSON.stringify(e) === JSON.stringify(ring.ref));
    assert.equal((await candidates(db, wearing, found)).items.some(same), copiesOwned > 1);
    assert.ok((await candidates(db, wearing, [...found, ring, ring])).items.some(same));
  }
  // for one slot: only items that go there, each worn in that slot
  const ring2 = await candidates(db, build, found, { slot: 'ring2' });
  assert.ok(ring2.items.length > 0 && ring2.items.every((c) => c.equip.ring2 && c.item.slot === 'ring2' && c.item.itemClass === 'ArmorJewelry_Ring'));
  // a ring is tried on the other finger too, and the ring that stays on is given beside each way
  for (const c of ring2.items.filter((x) => x.other)) {
    assert.ok(c.other!.equip.ring1 && c.other!.item.slot === 'ring1' && !c.other!.other);
    assert.equal(c.beside?.slot ?? 'ring1', 'ring1');
    assert.equal(c.other!.beside?.slot ?? 'ring2', 'ring2');
  }
  assert.ok(ring2.items.some((c) => c.other));
  // with no slot asked for, the better finger comes first and the other is still offered
  for (const c of r.items.filter((x) => x.other)) assert.ok(c.score >= c.other!.score && c.item.slot !== c.other!.item.slot && c.item.itemClass === 'ArmorJewelry_Ring');
  const heads = await candidates(db, build, found, { slot: 'head' });
  assert.ok(heads.items.every((c) => c.item.slot === 'head') && heads.wearable < r.wearable);
  // mastery-wide and all-skills bonuses count when the build has points in a skill they reach
  const wide = r.items.filter((c) => c.skillBonuses.some((l) => / to all skills/.test(l)));
  assert.ok(wide.length > 0);
  for (const c of wide) for (const l of c.skillBonuses) assert.ok(c.item.parts.some((p) => p.lines.some((x) => x.toLowerCase().endsWith(l.replace(/^\+\d+ to /, '').toLowerCase()))), `${c.item.name}: ${l}`);
  // the same item lying in two places is listed once; moving attachments keeps the old component
  assert.equal(new Set(r.items.map((c) => JSON.stringify(c.equip))).size, r.items.length);
  const kept = await candidates(db, build, found, { keepAttachments: true });
  const head = kept.items.find((c) => c.equip.head);
  if (head && build.equipment.head) assert.equal(head.equip.head!.component, build.equipment.head.component);
});
