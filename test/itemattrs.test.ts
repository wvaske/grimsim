import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attrAt, attrGroup, attrLabel, matchTerms, parseTerms } from '../src/core/itemattrs.ts';

test('search text splits into terms', () => {
  assert.deepEqual(parseTerms(''), []);
  assert.deepEqual(parseTerms('Fire  resist'), [
    { any: ['fire'], not: false },
    { any: ['resist'], not: false },
  ]);
  assert.deepEqual(parseTerms('"fire resistance", -pets burn|"vitality decay"'), [
    { any: ['fire resistance'], not: false },
    { any: ['pets'], not: true },
    { any: ['burn', 'vitality decay'], not: false },
  ]);
  // a lone dash, empty quotes and stray bars are nothing; an unclosed quote runs to the end; a dash inside a word stays
  assert.deepEqual(parseTerms('- "" | two-handed "open ended'), [
    { any: ['two-handed'], not: false },
    { any: ['open ended'], not: false },
  ]);
});

test('terms match within one line', () => {
  const lines = ['ring of fire', '+30% fire resistance', "pets: 12 reduced target's cold resistance"];
  const ok = (text: string) => matchTerms(lines, parseTerms(text));
  assert.ok(ok(''));
  assert.ok(ok('fire ring'));
  assert.ok(ok('"fire resistance"'));
  assert.ok(!ok('"ring resistance"'));
  assert.ok(!ok('"cold resistance" -pets'));
  assert.ok(ok('chaos|cold'));
  assert.ok(!ok('chaos|aether'));
  assert.ok(ok('-chaos'));
});

test('attribute names and groups', () => {
  assert.equal(attrLabel('defensiveFire'), 'Fire Resistance %');
  assert.equal(attrLabel('offensiveFire'), 'Fire Damage');
  assert.equal(attrLabel('offensiveFireModifier'), 'Fire Damage %');
  assert.equal(attrLabel('pet:characterLifeModifier'), 'Pets: Health %');
  assert.match(attrLabel('rr:stack:Fire'), /^Resistance reduction: .*Fire Resistance on enemies/);
  assert.match(attrLabel('rr:flat:any'), /reduced target's any Resistance, flat/);
  assert.equal(attrLabel('conv:Life>Chaos'), 'Conversion: Vitality to Chaos %');
  assert.equal(attrLabel('conv:*>Chaos'), 'Conversion: anything to Chaos %');
  assert.equal(attrGroup('defensiveFire'), 'Resistance');
  assert.equal(attrGroup('rr:percent:Cold'), 'Resistance reduction');
  assert.equal(attrGroup('defensiveFireMaxResist'), 'Maximum resistance');
  assert.equal(attrGroup('offensiveSlowFire'), 'Damage over time');
  assert.equal(attrGroup('offensiveSlowFireDurationModifier'), 'Duration');
  assert.equal(attrGroup('pet:defensiveFire'), 'Pets');
});

test('an attribute is read from one place or the best of all', () => {
  const attrs = { item: { a: 5, b: -3 }, skill: { a: 9 }, set: { c: 2 } };
  assert.deepEqual(attrAt(attrs, 'a'), { value: 9, where: 'skill' });
  assert.deepEqual(attrAt(attrs, 'a', 'item'), { value: 5, where: 'item' });
  assert.deepEqual(attrAt(attrs, 'b'), { value: -3, where: 'item' });
  assert.deepEqual(attrAt(attrs, 'c', 'mod'), { value: 0 });
  // with nothing above zero the most negative counts; a positive one beats any negative
  assert.deepEqual(attrAt({ item: { x: -10 }, skill: { x: -5 } }, 'x'), { value: -10, where: 'item' });
  assert.deepEqual(attrAt({ item: { x: -10 }, skill: { x: 5 }, set: { x: -20 } }, 'x'), { value: 5, where: 'skill' });
  assert.deepEqual(attrAt(attrs, 'toString'), { value: 0 });
});

test('skill lookup: lines that name a skill or a class, and the search over every class', async () => {
  const { allSkills, searchSkills, skillInLine, skillsNamed } = await import('../web/src/skillinfo.ts');
  // a bonus line is only a skill when the name is one: "+10 to Spirit" has the same shape
  assert.deepEqual(skillInLine('+2 to Doom Bolt'), { skill: 'Doom Bolt', sure: false });
  assert.deepEqual(skillInLine('+10 to Spirit'), { skill: 'Spirit', sure: false });
  assert.deepEqual(skillInLine('Modifies Drain Essence'), { skill: 'Drain Essence', sure: true });
  // a modifier finds the skill it changes whatever the case of the record names
  const mixed = allSkills([{ name: 'Occultist', skills: [{ record: 'O/CURSE', name: 'Curse of Frailty' }, { record: 'O/VULN', name: 'Vulnerability', parent: 'O/CURSE' }] }] as never);
  assert.equal(mixed[1].parentName, 'Curse of Frailty');
  assert.deepEqual(skillsNamed(mixed, 'spirit'), []);
  assert.deepEqual(skillInLine('+1 to all skills in Necromancer'), { mastery: 'Necromancer' });
  assert.equal(skillInLine('+1 to all skills'), undefined);
  assert.equal(skillInLine('+35% Chaos Damage'), undefined);
  assert.equal(skillInLine('+12 to 20 Fire Damage'), undefined);
  const node = (record: string, name: string, description: string, parent?: string) => ({ record, name, description, parent, preview: ['10 Fire Damage'], petPreview: [] });
  const layouts = [
    { name: 'Occultist', skills: [node('o/doom', 'Doom Bolt', 'Calls down doom.'), node('o/curse', 'Curse of Frailty', 'Weakens.'), node('o/vuln', 'Vulnerability', 'Lowers resistance.', 'O/CURSE')] },
    { name: 'Necromancer', skills: [node('n/drain', 'Drain Essence', 'Drains life with doom-laden magic.')] },
  ] as never;
  const all = allSkills(layouts);
  assert.equal(all.find((s) => s.skill.name === 'Vulnerability')!.parentName, 'Curse of Frailty');
  // a name match comes before a match in the description
  assert.deepEqual(searchSkills(all, 'doom').map((s) => s.skill.name), ['Doom Bolt', 'Drain Essence']);
  assert.deepEqual(searchSkills(all, 'necromancer drain').map((s) => s.mastery), ['Necromancer']);
  assert.deepEqual(searchSkills(all, '  '), []);
  assert.equal(skillsNamed(all, 'doom bolt')[0].mastery, 'Occultist');
});

test('compare: what each column wears, its skills and its constellations', async () => {
  const { textRows } = await import('../web/src/comparesections.ts');
  const side = (items: unknown[], skills: unknown[], points: Record<string, number>) => ({ sim: { items, skills }, build: { skills: points } }) as never;
  const skill = (record: string, name: string, base: number, level: number, group = 'Occultist') => ({ record, name, group, base, level });
  const a = side([{ slot: 'head', name: 'Crown', parts: [{ role: 'item', name: 'Crown' }, { role: 'component', name: 'Runestone' }] }], [skill('o/A', 'Doom Bolt', 12, 15), skill('d/x', 'Star', 1, 1, 'Devotion')], { 'd/x': 1, 'd/y': 1 });
  const b = side([{ slot: 'head', name: 'Crown', parts: [{ role: 'item', name: 'Crown' }] }, { slot: 'ring2', name: 'Band', parts: [] }], [skill('o/a', 'Doom Bolt', 12, 12), skill('i/z', 'Item Skill', 0, 3, 'Granted by items')], { 'D/X': 1 });
  const rows = textRows([a, b], [{ name: 'Crossroads', stars: [{ record: 'd/x' }, { record: 'd/y' }] }, { name: 'Empty', stars: [{ record: 'd/q' }] }]);
  const row = (label: string) => rows.find((r) => r.label === label)!;
  assert.deepEqual(row('Head').cells, [{ text: 'Crown', small: 'Runestone' }, { text: 'Crown', small: undefined }]);
  assert.equal(row('Head').differs, true);
  assert.deepEqual(row('Ring 2').cells.map((c) => c.text), ['', 'Band']);
  // the same skill lines up whatever the case of the record; devotion stars are not listed as skills
  assert.deepEqual(row('Doom Bolt').cells, [{ text: '12', small: '15 with bonuses' }, { text: '12', small: undefined }]);
  assert.equal(rows.some((r) => r.label === 'Star'), false);
  assert.deepEqual(row('Item Skill').cells, [{ text: '' }, { text: '3', small: 'from items' }]);
  assert.deepEqual(row('Crossroads').cells, [{ text: 'complete' }, { text: '1 of 2' }]);
  assert.equal(rows.some((r) => r.label === 'Empty'), false);
  assert.deepEqual(textRows([a, a], []).filter((r) => r.differs), []);
});

test('owned items: slot names and the rarity filter', async () => {
  const { slotLabel, rarityOk, isMythical } = await import('../web/src/ownfilter.ts');
  assert.equal(slotLabel({ slot: 'ring2', itemClass: 'ArmorJewelry_Ring' }), 'ring');
  assert.equal(slotLabel({ slot: 'mainhand', itemClass: 'WeaponMelee_Sword' }), 'main hand');
  assert.equal(slotLabel({ slot: 'offhand', itemClass: 'WeaponArmor_Shield' }), 'shield');
  assert.equal(slotLabel({ slot: 'offhand', itemClass: 'WeaponArmor_Offhand' }), 'off hand');
  assert.equal(slotLabel({ slot: 'head', itemClass: 'ArmorProtective_Head' }), 'head');
  const myth = { name: "Mythical Dread Knight's Legplates", rarity: 'Legendary' };
  const plain = { name: 'Venomskin Legwraps', rarity: 'Legendary' };
  assert.ok(isMythical(myth) && !isMythical(plain));
  assert.ok(rarityOk(plain, [], false) && rarityOk(plain, ['Epic', 'Legendary'], false));
  assert.ok(!rarityOk(plain, ['Epic'], false) && !rarityOk(plain, [], true));
  assert.ok(rarityOk(myth, ['Legendary'], true) && !rarityOk(myth, ['Epic'], true));
});
