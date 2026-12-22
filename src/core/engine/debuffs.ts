import type { Rec } from '../arz.ts';
import { num } from '../gamedb.ts';
import { keyLabel } from './labels.ts';
import { DAMAGE_TYPES, ELEMENTAL, TYPE_LABEL } from './types.ts';

/** The resistances a debuff can lower: the nine damage types and bleeding. */
export const RESIST_TYPES = [...DAMAGE_TYPES, 'Bleeding'] as const;

/**
 * How a resistance reduction combines with others, as the game does it:
 * - `stack`: "-X% resistance" on a debuff. Different skills add up; the same skill twice does not.
 * - `flat`: "X reduced target's resistance". Only the highest one applies.
 * - `percent`: "X% reduced target's resistance". Only the highest one applies.
 */
export type ReductionKind = 'stack' | 'flat' | 'percent';

export interface DebuffEffect {
  /** Set for a resistance reduction. */
  reduction?: ReductionKind;
  /** The resistances it lowers (for a reduction). */
  types: string[];
  value: number;
  /** Seconds it lasts, when the record says. */
  duration?: number;
  /** Chance to apply in %, when below 100. */
  chance?: number;
  text: string;
}

/** When a debuff is on its target. */
export interface Timing {
  /** It can be on the whole fight: an aura or toggle, something used with no recharge, or one that outlasts its recharge. */
  always: boolean;
  /** The share of the time it is on, 0 to 1, with its chance to land counted in; 0 when the data does not say how long it lasts. */
  uptime: number;
  duration?: number;
  recharge?: number;
  /** The same in words. */
  text: string;
}

/**
 * When the debuffs of a skill are on their target, from the skill's records (the skill, then what it
 * works through): its kind, how long it or its effects last, and its recharge. `cdr` is the user's
 * cooldown reduction in %; `delay` a recharge given from outside (a monster's wait between uses).
 */
export function debuffTiming(recs: (Rec | undefined)[], level: number, effects: DebuffEffect[], opts: { cdr?: number; delay?: number } = {}): Timing {
  const live = recs.filter((r): r is Rec => !!r);
  const cls = live.map((r) => String(r.Class ?? r._class ?? '')).join(' ');
  const first = (key: string) => live.map((r) => num(r[key], level)).find((v) => v > 0) ?? 0;
  const raw = first('skillCooldownTime') || opts.delay || 0;
  const exact = raw * (1 - Math.min(90, opts.cdr ?? 0) / 100);
  const recharge = Math.round(exact * 100) / 100;
  const duration = Math.max(first('skillActiveDuration'), ...effects.map((e) => e.duration ?? 0));
  const chance = Math.min(100, ...effects.map((e) => e.chance ?? 100), first('skillChanceWeight') && first('skillChanceWeight') < 100 ? first('skillChanceWeight') : 100);
  const some = chance < 100 ? `, ${fmt(chance)}% chance` : '';
  if (/Toggled|Passive/.test(cls)) return { always: true, uptime: 1, text: /Passive/.test(cls) ? 'always on (passive)' : 'always on (aura or toggle)' };
  if (!exact) return { always: chance >= 100, uptime: chance / 100, duration: duration || undefined, text: duration ? `lasts ${fmt(duration)}s, no recharge: kept up by using it${some}` : `no recharge: kept up by using it${some}` };
  if (duration >= exact) return { always: chance >= 100, uptime: chance / 100, duration, recharge, text: `lasts ${fmt(duration)}s, recharge ${fmt(recharge)}s: can be kept up${some}` };
  if (duration > 0) return { always: false, uptime: (duration / exact) * (chance / 100), duration, recharge, text: `lasts ${fmt(duration)}s of every ${fmt(recharge)}s (${fmt((duration / exact) * 100)}% of the time)${some}` };
  return { always: false, uptime: 0, recharge, text: `recharge ${fmt(recharge)}s; how long it lasts is not in the game data${some}` };
}

export interface DebuffSource {
  /** "You", or the pet that applies it. */
  owner: string;
  /** Skill or item that carries the debuff. */
  name: string;
  /** Where it comes from: mastery, item, devotion, pet ability. */
  via: string;
  level?: number;
  effects: DebuffEffect[];
  /** When it is on the target; not set for what sits on gear and lands with every hit. */
  timing?: Timing;
}

export interface ResistReduction {
  type: string;
  label: string;
  /** Sum of the stacking reductions, counting each skill once at its highest value. */
  stack: number;
  stackParts: { value: number; owner: string; name: string }[];
  /** Highest flat reduction and where it comes from. */
  flat: number;
  flatFrom?: string;
  /** Highest percent reduction and where it comes from. */
  percent: number;
  percentFrom?: string;
}

export interface DebuffSummary {
  sources: DebuffSource[];
  resist: ResistReduction[];
}

/** Classes whose negative stats land on enemies, not on the character. */
const HITS_ENEMY = /Debuf|Contageous|Attack|Projectile|Wave|Chain|Trap|Drop|WeaponPool|WPAttack|OnHit/;
export const targetsEnemy = (rec: Rec | undefined): boolean => !!rec && (HITS_ENEMY.test(String(rec.Class ?? rec._class ?? '')) || !!num(rec.debufSkill));

function resistTypes(name: string): string[] | undefined {
  if (name === 'ElementalResistance' || name === 'Elemental') return [...ELEMENTAL];
  if (name === 'AllResistance' || name === 'Total') return [...RESIST_TYPES];
  return (RESIST_TYPES as readonly string[]).includes(name) ? [name] : undefined;
}
const typeNames = (types: string[]) => (types.length === RESIST_TYPES.length ? 'All' : types.length === 3 && types.every((t) => (ELEMENTAL as readonly string[]).includes(t)) ? 'Elemental' : types.map((t) => TYPE_LABEL[t] ?? t).join(', '));
const fmt = (v: number) => String(Math.round(v * 10) / 10);

/** Crowd control and other "on the target" effects, with how to word them. */
const OTHER: [string, (v: string) => string][] = [
  ['offensiveTotalDamageReductionPercent', (v) => `${v}% Reduced target's Damage`],
  ['offensiveSlowDefensiveAbility', (v) => `${v} Reduced target's Defensive Ability`],
  ['offensiveSlowOffensiveAbility', (v) => `${v} Reduced target's Offensive Ability`],
  ['offensiveSlowDefensiveReduction', (v) => `${v}% Reduced target's Armor`],
  ['offensiveSlowOffensiveReduction', (v) => `${v}% Reduced target's chance to hit`],
  ['offensiveSlowTotalSpeed', (v) => `${v}% Slower target Total Speed`],
  ['offensiveSlowAttackSpeed', (v) => `${v}% Slower target Attack Speed`],
  ['offensiveSlowRunSpeed', (v) => `${v}% Slower target Movement`],
  ['offensiveFumble', (v) => `${v}% Chance for target to Fumble attacks`],
  ['offensiveProjectileFumble', (v) => `${v}% Chance of Impaired Aim to target`],
  ['offensiveStun', (v) => `Stun target for ${v}s`],
  ['offensiveFreeze', (v) => `Freeze target for ${v}s`],
  ['offensivePetrify', (v) => `Petrify target for ${v}s`],
  ['offensiveKnockdown', (v) => `Knockdown target for ${v}s`],
  ['offensiveConfusion', (v) => `Confuse target for ${v}s`],
  ['offensiveFear', (v) => `Terrify target for ${v}s`],
  ['offensiveSleep', (v) => `Sleep target for ${v}s`],
  ['offensiveTrap', (v) => `Immobilize target for ${v}s`],
  ['offensiveConvert', (v) => `Mind Control target for ${v}s`],
];

/** Effects whose value is how long they last. */
const TIMED = new Set(['Stun', 'Freeze', 'Petrify', 'Knockdown', 'Confusion', 'Fear', 'Sleep', 'Trap', 'Convert'].map((n) => 'offensive' + n));

const tail = (duration?: number, chance?: number) => (duration ? ` for ${fmt(duration)}s` : '') + (chance ? ` (${fmt(chance)}% chance)` : '');

/**
 * The debuffs a record applies at a level. Stats of the form "reduced target's …" always count;
 * negative stats (such as -20% Fire Resistance) only when `onEnemy`, i.e. the record is something
 * that lands on enemies.
 */
export function debuffEffects(rec: Rec, level: number, onEnemy: boolean): DebuffEffect[] {
  const out: DebuffEffect[] = [];
  const extra = (prefix: string) => {
    const duration = num(rec[prefix + 'DurationMin'], level) || undefined;
    const c = num(rec[prefix + 'Chance'], level);
    return { duration, chance: c > 0 && c < 100 ? c : undefined };
  };
  for (const key of Object.keys(rec)) {
    let m: RegExpMatchArray | null;
    if ((m = key.match(/^offensive(\w+?)ResistanceReduction(Absolute|Percent)Min$/))) {
      const types = resistTypes(m[1]);
      const value = num(rec[key], level);
      if (!types || value <= 0) continue;
      const { duration, chance } = extra(key.slice(0, -3));
      const pct = m[2] === 'Percent';
      out.push({ reduction: pct ? 'percent' : 'flat', types, value, duration, chance, text: `${fmt(value)}${pct ? '%' : ''} Reduced target's ${typeNames(types)} Resistance${types.length > 1 ? 's' : ''}${tail(duration, chance)}` });
    } else if (onEnemy && (m = key.match(/^defensive(\w+)$/))) {
      const types = resistTypes(m[1]);
      const value = num(rec[key], level);
      if (value >= 0) continue;
      if (types) out.push({ reduction: 'stack', types, value: -value, text: `${fmt(value)}% ${typeNames(types)} Resistance${types.length > 1 ? 's' : ''}` });
      else if (m[1] === 'ProtectionModifier') out.push({ types: [], value: -value, text: `${fmt(value)}% Armor` });
    } else if (onEnemy && /^character\w+$/.test(key)) {
      const value = num(rec[key], level);
      if (value >= 0 || /Tag$|Cost|Reserve|Mana/.test(key)) continue;
      const l = keyLabel(key);
      out.push({ types: [], value: -value, text: `${fmt(value)}${l.unit} ${l.label}` });
    }
  }
  for (const [prefix, word] of OTHER) {
    const value = num(rec[prefix + 'Min'], level);
    if (value <= 0) continue;
    const timed = TIMED.has(prefix);
    const { duration, chance } = extra(prefix);
    // for crowd control the value is the time itself
    out.push({ types: [], value, duration: timed ? value : duration, chance, text: word(fmt(value)) + tail(timed ? undefined : duration, chance) });
  }
  return out;
}

/** Combine every source's resistance reductions per damage type. */
export function summarizeDebuffs(sources: DebuffSource[]): DebuffSummary {
  const resist: ResistReduction[] = RESIST_TYPES.map((type) => {
    // the same skill does not stack with itself, whoever applies it: keep its highest value
    const bySkill = new Map<string, { value: number; owner: string; name: string }>();
    let flat = 0;
    let flatFrom: string | undefined;
    let percent = 0;
    let percentFrom: string | undefined;
    for (const s of sources) {
      const who = s.owner === 'You' ? s.name : `${s.name} (${s.owner})`;
      let stack = 0;
      for (const e of s.effects) {
        if (!e.reduction || !e.types.includes(type)) continue;
        if (e.reduction === 'stack') stack += e.value;
        else if (e.reduction === 'flat' && e.value > flat) [flat, flatFrom] = [e.value, who];
        else if (e.reduction === 'percent' && e.value > percent) [percent, percentFrom] = [e.value, who];
      }
      if (stack > (bySkill.get(s.name)?.value ?? 0)) bySkill.set(s.name, { value: stack, owner: s.owner, name: s.name });
    }
    const stackParts = [...bySkill.values()].sort((a, b) => b.value - a.value);
    return { type, label: TYPE_LABEL[type] ?? type, stack: stackParts.reduce((a, p) => a + p.value, 0), stackParts, flat, flatFrom, percent, percentFrom };
  });
  return { sources, resist };
}
