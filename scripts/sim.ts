// node scripts/sim.ts <player.gdc> [--json]   -> text summary of the simulation
import { readFileSync } from 'node:fs';
import { GameDB } from '../src/core/gamedb.ts';
import { parseCharacter } from '../src/core/save/parse.ts';
import { buildFromSave } from '../src/core/engine/build.ts';
import { simulate } from '../src/core/engine/sim.ts';
import { TYPE_LABEL } from '../src/core/engine/types.ts';

const db = new GameDB(process.env.GD_GAME ?? 'data/game');
const res = simulate(db, buildFromSave(parseCharacter(readFileSync(process.argv[2]))));
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(res));
  process.exit(0);
}
const n = (x: number) => (Math.round(x * 10) / 10).toLocaleString('en-US');
console.log(`${res.name} - level ${res.level} ${res.className}`);
for (const g of res.sheet) {
  console.log(`\n[${g.title}]`);
  for (const s of g.stats) console.log(`  ${s.label}: ${n(s.value)}${s.unit}${s.note ? `  (${s.note})` : ''}`);
}
console.log('\n[Resistances]');
for (const r of res.resistances) console.log(`  ${r.label}: ${n(r.effective)}% (total ${n(r.total)}, cap ${r.cap})`);
console.log('\n[Items]');
for (const i of res.items) console.log(`  ${i.slot}: ${i.name} [${i.rarity} ${i.level}]`);
console.log('\n[Skills]');
for (const s of res.skills) if (s.group !== 'Devotion') console.log(`  ${s.group} / ${s.name}: ${s.level}/${s.cap} (base ${s.base})${s.applied ? ' *' : ''}${s.boundProc ? ` <- ${s.boundProc}` : ''}`);
console.log('\n[Pet bonuses]');
for (const s of res.petBonuses) console.log(`  ${s.label}: ${n(s.value)}${s.unit}`);
for (const c of res.petConversions) console.log(`  ${c.pct}% ${c.from} -> ${c.to}  (${c.source.name})`);
console.log('\n[Pets]');
for (const p of res.pets) {
  console.log(`  ${p.skillName} L${p.level} x${p.count}${p.scalesWithPlayer ? ' (scales with player)' : ''}`);
  for (const v of p.variants) {
    console.log(`    ${v.name} (${n(v.share * 100)}%) lvl ${v.level}: ${v.stats.map((s) => `${s.label} ${n(s.value)}${s.unit}`).join(', ')}  ~${n(v.dpsEstimate)} dps`);
    for (const a of v.attacks) {
      console.log(`      ${a.name}: ${n(a.damage.totalMin)}-${n(a.damage.totalMax)}  [${a.damage.lines.map((l) => `${TYPE_LABEL[l.type]} ${n(l.finalMin)}-${n(l.finalMax)} (+${n(l.pct)}%)`).join(', ')}]`);
      for (const f of a.damage.flows) console.log(`        ${n((f.min + f.max) / 2)} ${TYPE_LABEL[f.from]} -> ${TYPE_LABEL[f.to]} (${n(f.pct)}%, ${n(f.finalAvg)} after bonuses) - ${f.source.name}`);
    }
  }
}
if (res.warnings.length) console.log('\nWarnings:\n  ' + res.warnings.join('\n  '));
