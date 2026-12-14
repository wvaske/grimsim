import type { Rec } from '../arz.ts';
import { at } from '../gamedb.ts';
import { Bag } from './bag.ts';
import type { Source } from './types.ts';

const STAT_KEY = /^(character|defensive|offensive|retaliation|skillCooldownReduction|skillManaCostReduction|skillActiveDurationModifier|projectilePiercing|damageAbsorption|petLimit|petBurstSpawn)/;
// Fields that share the stat prefixes but are not additive stats.
const NOT_STAT = /(Tag|Equations|Profile|Global|XOR|characterBaseAttackSpeed|characterAttackSpeed$|characterSpellCastSpeed$|characterRunSpeed$|DurationM(in|ax)|DurationChance|characterLevel|offensiveGlobalChance|defensiveAbsorption$)$/;

export interface ExtractOptions {
  /** Skip the weapon's own base damage / armor (handled per slot by the caller). */
  skip?: (key: string) => boolean;
  scale?: number;
}

/**
 * Add every stat of a record (at a 1-based level) to a bag.
 * "X% chance of" stats are added at their average value (value * chance).
 */
export function extractStats(rec: Rec, level: number, source: Source, bag: Bag, opts: ExtractOptions = {}): void {
  const scale = opts.scale ?? 1;
  const globalChance = numAt(rec.offensiveGlobalChance, level);
  for (const [key, raw] of Object.entries(rec)) {
    if (!STAT_KEY.test(key) || NOT_STAT.test(key)) continue;
    if (key.endsWith('Chance') && key !== 'defensiveBlockChance') continue;
    if (opts.skip?.(key)) continue;
    const v = at(raw, level);
    if (typeof v !== 'number' || !v) continue;
    let value = v * scale;
    let src = source;
    // per-stat chance: offensiveFireMin -> offensiveFireChance, offensiveFireModifier -> offensiveFireModifierChance
    const stem = key.replace(/(Min|Max)$/, '');
    const proc = /^(offensive|retaliation)/.test(key);
    const chance = proc ? numAt(rec[stem + 'Chance'], level) : 0;
    if (chance > 0 && chance < 100) {
      value *= chance / 100;
      src = { ...source, detail: join(source.detail, `${fmt(chance)}% chance`) };
    } else if (proc && globalChance > 0 && globalChance < 100 && rec[stem.replace(/Modifier$/, '') + 'Global']) {
      value *= globalChance / 100;
      src = { ...source, detail: join(source.detail, `${fmt(globalChance)}% chance`) };
    }
    if (/Min$/.test(key) && rec[stem + 'Max'] === undefined && /^(offensive|retaliation)/.test(key)) {
      // a lone Min means a fixed value: mirror it into Max so min/max sums stay consistent
      bag.add(stem + 'Max', value, src);
    }
    bag.add(key, value, src);
  }
  for (const sfx of ['', '2']) {
    const from = at(rec['conversionInType' + sfx], level);
    const to = at(rec['conversionOutType' + sfx], level);
    const pct = numAt(rec['conversionPercentage' + sfx], level);
    if (typeof from === 'string' && typeof to === 'string' && pct) bag.conversions.push({ from, to, pct, source });
  }
}

function numAt(v: Rec[string] | undefined, level: number): number {
  const x = at(v, level);
  return typeof x === 'number' ? x : 0;
}

function join(a: string | undefined, b: string): string {
  return a ? `${a}, ${b}` : b;
}

export function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(Math.abs(n) < 10 ? 2 : 1).replace(/\.?0+$/, '');
}

/** +skill bonuses carried by a record: skill path -> levels, plus mastery-wide and all-skill bonuses. */
export interface SkillBonuses {
  skills: { skill: string; levels: number; source: Source }[];
  masteries: { mastery: string; levels: number; source: Source }[];
  all: { levels: number; source: Source }[];
}

export function extractSkillBonuses(rec: Rec, source: Source, out: SkillBonuses): void {
  for (let i = 1; i <= 6; i++) {
    const s = rec['augmentSkillName' + i];
    const l = numAt(rec['augmentSkillLevel' + i], 1);
    if (typeof s === 'string' && l) out.skills.push({ skill: s.toLowerCase(), levels: l, source });
    const m = rec['augmentMasteryName' + i];
    const ml = numAt(rec['augmentMasteryLevel' + i], 1);
    if (typeof m === 'string' && ml) out.masteries.push({ mastery: m.toLowerCase(), levels: ml, source });
  }
  const a = numAt(rec.augmentAllLevel, 1);
  if (a) out.all.push({ levels: a, source });
}

/** Evaluate a database equation such as "((charLevel*9.0)^1.29)+22". */
export function evalEquation(expr: unknown, vars: Record<string, number>): number {
  if (typeof expr === 'number') return expr;
  if (typeof expr !== 'string' || !expr) return 0;
  let s = expr;
  // names only: the lookbehind keeps exponent literals such as 2e3 intact
  s = s.replace(/(?<![\w.])[A-Za-z_][A-Za-z0-9_]*/g, (name) => String(vars[name] ?? 0));
  if (!/^[0-9+\-*/^().\seE]*$/.test(s)) return 0;
  try {
    return Number(new Function(`return (${s.replace(/\^/g, '**')});`)()) || 0;
  } catch {
    return 0;
  }
}
