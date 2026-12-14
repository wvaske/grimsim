import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { lz4Block } from '../src/core/lz4.ts';
import { GameDB } from '../src/core/gamedb.ts';
import { parseCharacter, parseStash } from '../src/core/save/parse.ts';
import { evalEquation } from '../src/core/engine/collect.ts';

// Tests that need game files look in GD_GAME / GD_SAVE (default data/) and skip when absent.
const GAME = process.env.GD_GAME ?? 'data/game';
const SAVE = process.env.GD_SAVE ?? 'data/save';
const hasGame = existsSync(`${GAME}/database/database.arz`);
const hasSave = existsSync(`${SAVE}/transfer.gst`);

test('lz4 literal-only and overlapping-match blocks', () => {
  assert.deepEqual([...lz4Block(Uint8Array.from([0x30, 1, 2, 3]), 3)], [1, 2, 3]);
  // 1 literal 'a', then match offset 1 length 4+3 -> "aaaaaaaa"
  assert.deepEqual([...lz4Block(Uint8Array.from([0x13, 97, 1, 0]), 8)], Array(8).fill(97));
});

test('equations', () => {
  assert.equal(evalEquation('(charLevel*2)+48', { charLevel: 100 }), 248);
  assert.ok(Math.abs(evalEquation('((charLevel*9.0)^1.29)+22', { charLevel: 100 }) - (900 ** 1.29 + 22)) < 1e-6);
  assert.equal(evalEquation('process.exit(1)', {}), 0);
  assert.equal(evalEquation('2e3+x', { x: 1 }), 2001);
});

test('game database', { skip: !hasGame }, () => {
  const db = new GameDB(GAME);
  const pc = db.get('records/creatures/pc/malepc01.dbr')!;
  assert.equal(pc.characterLife, 250);
  assert.equal(db.get('RECORDS/Creatures/PC/malepc01.dbr'), pc);
  assert.ok(db.tags.size > 10000);
});

test('saves', { skip: !hasSave }, () => {
  const st = parseStash(readFileSync(`${SAVE}/transfer.gst`));
  assert.ok(st.tabs.length > 0);
  for (const dir of ['_Roon', '_Bark', '_Wolfey']) {
    const f = `${SAVE}/main/${dir}/player.gdc`;
    if (!existsSync(f)) continue;
    const c = parseCharacter(readFileSync(f));
    assert.equal('_' + c.name, dir);
    assert.equal(c.inventory!.equipment.length, 12);
    assert.ok(c.skills!.length > 0);
    assert.ok(!c.warnings.some((w) => /block [34] /.test(w)), c.warnings.join('; '));
  }
});
