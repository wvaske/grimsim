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
