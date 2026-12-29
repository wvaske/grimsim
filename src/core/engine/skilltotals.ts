import type { Rec } from '../arz.ts';
import { num } from '../gamedb.ts';
import { Bag } from './bag.ts';
import { fmt } from './collect.ts';
import type { DamageResult, Vec } from './damage.ts';
import { keyLabel } from './labels.ts';
import type { Contribution, Source } from './types.ts';
import { DAMAGE_TYPES, DOT_TYPES, ELEMENTAL, TYPE_LABEL } from './types.ts';

/**
 * One line of how a value came about. '+' lines add up, a '×' line scales what stands above it
 * (its value is a percentage: +20 is a fifth more), a '%' line takes that share of it, and a '='
 * line is the figure reached so far.
 */
export interface Step {
  op: '+' | '×' | '%' | '=';
  label: string;
  detail?: string;
  value: number;
  /** Upper end, when the value is a range. */
  max?: number;
  unit: string;
  /** What a '×' line is made of. */
  parts?: Contribution[];
}

/** One attribute of a skill with every modifier counted in. */
export interface SkillAttr {
  key: string;
  label: string;
  group: 'damage' | 'use' | 'effect';
  value: number;
  max?: number;
  unit: string;
  steps: Step[];
  note?: string;
}

export interface SkillTotals {
  attrs: SkillAttr[];
  /** The effects land on the enemies it hits, not on the character. */
  onEnemy: boolean;
}

/** The skill itself or one of its modifiers. */
export interface TotalsMember {
  rec: Rec;
  statRec: Rec;
  level: number;
  source: Source;
}

export interface TotalsInput {
  /** The skill first, then its modifiers. */
  members: TotalsMember[];
  /** Stats of the skill and its modifiers together, each under its member's source. */
  own: Bag;
  damage?: DamageResult;
  weaponPct: number;
  /** Flat damage of the character's weapon attack, by type. */
  weaponPool: Map<string, Vec>;
  /** The character's stats: cooldown reduction, energy cost reduction, duration. */
  player: Bag;
  /** Cooldown reduction after its cap, in %. */
  cdr: number;
  onEnemy: boolean;
}

/** Numbers a skill record carries outside the stat fields: [field, unit, label]. Modifiers add to the skill's own. */
const USE_FIELDS: [string, string, string][] = [
  ['weaponDamagePct', '%', 'Weapon Damage'],
  ['skillCooldownTime', 's', 'Skill Recharge'],
  ['cooldownCharges', '', 'Charges'],
  ['skillActiveDuration', 's', 'Duration'],
  ['skillManaCost', '', 'Energy Cost'],
  ['skillTargetRadius', 'm', 'Radius'],
  ['skillTargetNumber', '', 'Target Maximum'],
  ['skillProjectileNumber', '', 'Projectiles'],
  ['projectileLaunchNumber', '', 'Projectiles launched'],
  ['projectilePiercingChance', '%', 'Chance to pass through Enemies'],
  ['skillTargetAngle', '°', 'Arc'],
  ['spawnObjectsTimeToLive', 's', 'Summon Lifespan'],
  ['skillChanceWeight', '%', 'Chance to be Used'],
  ['lifeMonitorPercent', '%', 'Health activation threshold'],
  ['skillLifePercent', '%', 'Health Restored'],
  ['skillLifeBonus', '', 'Health Restored'],
];

const ALL_TYPES: string[] = [...DAMAGE_TYPES, ...DOT_TYPES];
const typeLabel = (t: string) => TYPE_LABEL[t] ?? t;
const sum = (l: Contribution[]) => l.reduce((a, c) => a + c.value, 0);

/** A min-max stat by source. A lone minimum is a fixed value. */
function ranges(bag: Bag, stem: string, scale = 1): { source: Source; min: number; max: number }[] {
  const m = new Map<string, { source: Source; min: number; max: number }>();
  const put = (c: Contribution, which: 'min' | 'max') => {
    const k = `${c.source.name}|${c.source.detail ?? ''}`;
    let e = m.get(k);
    if (!e) m.set(k, (e = { source: c.source, min: 0, max: 0 }));
    e[which] += c.value * scale;
  };
  for (const c of bag.list(stem + 'Min')) put(c, 'min');
  for (const c of bag.list(stem + 'Max')) put(c, 'max');
  for (const e of m.values()) if (!e.max || e.max < e.min) e.max = e.min;
  return [...m.values()];
}

const withMax = (min: number, max: number) => (Math.abs(max - min) > 1e-9 ? { value: min, max } : { value: min });
const join = (a: string | undefined, b: string) => (a ? `${a}, ${b}` : b);

/**
 * A skill with every modifier counted in: what it deals, what it costs and what it does, each
 * attribute with the lines that add up to it. Numbers on a modifier add to the skill's own, the
 * way the game shows them ("+1s Duration", "-0.5s Skill Recharge").
 */
export function skillTotals(x: TotalsInput): SkillTotals {
  const attrs: SkillAttr[] = [];
  const used = new Set<string>();
  const { own, damage } = x;

  // ----- damage -----
  const mult = own.list('offensiveDamageMultModifier');
  const multPct = sum(mult);
  used.add('offensiveDamageMultModifier');
  if (damage && damage.lines.length) {
    for (const t of ALL_TYPES) for (const k of [`offensive${t}Min`, `offensive${t}Max`, `offensiveBase${t}Min`, `offensiveBase${t}Max`, `offensive${t}Modifier`]) used.add(k);
    for (const k of ['offensiveElementalMin', 'offensiveElementalMax', 'offensiveElementalModifier', 'offensiveTotalDamageModifier']) used.add(k);

    const direct = damage.lines.filter((l) => !l.type.startsWith('Slow') && (l.finalMin || l.finalMax));
    const dots = damage.lines.filter((l) => l.type.startsWith('Slow') && (l.finalMin || l.finalMax));
    if (direct.length) {
      attrs.push({
        key: 'dmg:hit',
        label: 'Total damage per hit',
        group: 'damage',
        ...withMax(damage.totalMin, damage.totalMax),
        unit: '',
        steps: [...direct.map((l): Step => ({ op: '+', label: typeLabel(l.type), ...withMax(l.finalMin, l.finalMax), unit: '' })), { op: '=', label: 'Total damage per hit', ...withMax(damage.totalMin, damage.totalMax), unit: '' }],
        note: 'On each enemy it hits, with no resistances and before critical hits.',
      });
    }
    if (dots.length) {
      attrs.push({
        key: 'dmg:dot',
        label: 'Total damage over time',
        group: 'damage',
        value: damage.dotPerSecond,
        unit: '/s',
        steps: [...dots.map((l): Step => ({ op: '+', label: typeLabel(l.type), ...withMax(l.finalMin, l.finalMax), unit: '/s' })), { op: '=', label: 'Total damage over time', value: damage.dotPerSecond, unit: '/s' }],
        note: 'Per second while it lasts, at the average of each range.',
      });
    }
    for (const l of damage.lines) {
      const t = l.type;
      const unit = t.startsWith('Slow') ? '/s' : '';
      const steps: Step[] = [];
      for (const stem of [`offensive${t}`, `offensiveBase${t}`]) for (const r of ranges(own, stem)) steps.push({ op: '+', label: r.source.name, detail: r.source.detail, ...withMax(r.min, r.max), unit });
      if ((ELEMENTAL as readonly string[]).includes(t)) for (const r of ranges(own, 'offensiveElemental', 1 / 3)) steps.push({ op: '+', label: r.source.name, detail: join(r.source.detail, 'a third of its Elemental damage'), ...withMax(r.min, r.max), unit });
      const wp = x.weaponPool.get(t);
      if (x.weaponPct && wp && (wp[0] || wp[1]))
        steps.push({ op: '+', label: `${fmt(x.weaponPct)}% weapon damage`, detail: `of ${fmt(Math.round(wp[0]))}${wp[1] > wp[0] ? `-${fmt(Math.round(wp[1]))}` : ''} ${typeLabel(t)} on weapons, gear and active skills`, ...withMax((wp[0] * x.weaponPct) / 100, (wp[1] * x.weaponPct) / 100), unit });
      if (multPct && steps.length) steps.push({ op: '×', label: 'Total damage modified', value: multPct, unit: '%', parts: mult });
      const out = damage.flows.filter((f) => f.from === t);
      const into = damage.flows.filter((f) => f.to === t);
      if (out.length + into.length && steps.length) steps.push({ op: '=', label: 'Before conversion', ...withMax(l.baseMin, l.baseMax), unit });
      for (const f of out) steps.push({ op: '+', label: `converted to ${typeLabel(f.to)}`, detail: `${fmt(f.pct)}% by ${f.source.name}${f.stage === 0 ? ' (on the skill)' : ''}`, ...withMax(-f.min, -f.max), unit });
      for (const f of into) steps.push({ op: '+', label: `converted from ${typeLabel(f.from)}`, detail: `${fmt(f.pct)}% by ${f.source.name}${f.stage === 0 ? ' (on the skill)' : ''}`, ...withMax(f.min, f.max), unit });
      if (out.length + into.length) steps.push({ op: '=', label: 'After conversion', ...withMax(l.min, l.max), unit });
      if (!l.finalMin && !l.finalMax) {
        // all of it became another type: its story is told there
        if (!out.length) continue;
        attrs.push({ key: `dmg:${t}`, label: `${typeLabel(t)} damage`, group: 'damage', value: 0, unit, steps, note: 'All of it is converted to another type.' });
        continue;
      }
      steps.push({ op: '×', label: `Bonuses to ${typeLabel(t)} damage`, value: l.pct, unit: '%', parts: l.pctParts });
      steps.push({ op: '=', label: `${typeLabel(t)} damage`, ...withMax(l.finalMin, l.finalMax), unit });
      attrs.push({ key: `dmg:${t}`, label: `${typeLabel(t)} damage`, group: 'damage', ...withMax(l.finalMin, l.finalMax), unit, steps });
    }

    // what the hit gives back
    const leech = own.list('offensiveLifeLeechMin');
    const leechPct = sum(leech);
    if (leechPct && direct.length) {
      attrs.push({
        key: 'dmg:leech',
        label: 'Health returned per enemy hit',
        group: 'damage',
        ...withMax((damage.totalMin * leechPct) / 100, (damage.totalMax * leechPct) / 100),
        unit: '',
        steps: [
          { op: '=', label: 'Total damage per hit', ...withMax(damage.totalMin, damage.totalMax), unit: '' },
          { op: '%', label: 'Attack Damage Converted to Health', value: leechPct, unit: '%', parts: leech },
          { op: '=', label: 'Health returned per enemy hit', ...withMax((damage.totalMin * leechPct) / 100, (damage.totalMax * leechPct) / 100), unit: '' },
        ],
        note: `${fmt(leechPct)}% of the hit, not of its damage over time. Less against enemies that resist the damage or life leech.`,
      });
    }
  }

  // ----- recharge, cost, reach -----
  const field = (m: TotalsMember, k: string) => num(m.statRec[k], m.level) || num(m.rec[k], m.level);
  for (const [k, unit, label] of USE_FIELDS) {
    const steps: Step[] = [];
    let total = 0;
    for (const m of x.members) {
      const v = field(m, k);
      if (!v) continue;
      total += v;
      steps.push({ op: '+', label: m.source.name, detail: m.source.detail, value: v, unit });
    }
    if (!steps.length) continue;
    let value = total;
    const scale = (pct: number, text: string, parts: Contribution[]) => {
      if (!pct) return;
      if (steps.length > 1 || steps[0].op !== '=') steps.push({ op: '=', label: `${label} on the skill`, value: total, unit });
      steps.push({ op: '×', label: text, value: pct, unit: '%', parts });
      value = total * (1 + pct / 100);
    };
    if (k === 'skillCooldownTime') scale(-x.cdr, 'Skill Cooldown Reduction', x.player.list('skillCooldownReduction'));
    if (k === 'skillManaCost') {
      const parts = [...own.list('skillManaCostReduction'), ...x.player.list('skillManaCostReduction')];
      used.add('skillManaCostReduction');
      scale(-Math.min(100, sum(parts)), 'Skill Energy Cost reduction', parts);
    }
    if (k === 'skillActiveDuration') {
      const parts = [...own.list('skillActiveDurationModifier'), ...x.player.list('skillActiveDurationModifier')];
      used.add('skillActiveDurationModifier');
      scale(sum(parts), 'Skill duration bonuses', parts);
    }
    steps.push({ op: '=', label, value, unit });
    attrs.push({ key: k, label, group: 'use', value, unit, steps });
  }

  // ----- everything else it does -----
  const seen = new Set<string>();
  for (const key of own.keys()) {
    if (used.has(key)) continue;
    const mm = /^(offensive|retaliation)/.test(key) ? key.match(/^(.*)(Min|Max)$/) : null;
    const stem = mm ? mm[1] : key;
    if (seen.has(stem)) continue;
    seen.add(stem);
    const kl = keyLabel(mm ? stem + 'Min' : key);
    const label = kl.label.replace(/ \(min\)$/, '');
    const sign = kl.unit === '-%' ? -1 : 1;
    const unit = kl.unit === '-%' ? '%' : kl.unit;
    const rows = mm ? ranges(own, stem, sign) : own.list(key).map((c) => ({ source: c.source, min: c.value * sign, max: c.value * sign }));
    const min = rows.reduce((a, r) => a + r.min, 0);
    const max = rows.reduce((a, r) => a + r.max, 0);
    if (!min && !max) continue;
    const steps: Step[] = rows.map((r) => ({ op: '+', label: r.source.name, detail: r.source.detail, ...withMax(r.min, r.max), unit }));
    steps.push({ op: '=', label, ...withMax(min, max), unit });
    attrs.push({ key: stem, label, group: 'effect', ...withMax(min, max), unit, steps });
  }
  own.conversions.forEach((c, i) => {
    if (!c.pct) return;
    const label = `${c.from.split(';').map(typeLabel).join('/')} converted to ${c.to.split(';').map(typeLabel).join('/')}`;
    attrs.push({ key: `conv:${i}`, label, group: 'effect', value: c.pct, unit: '%', steps: [{ op: '+', label: c.source.name, detail: c.source.detail, value: c.pct, unit: '%' }], note: 'Applies to this skill only, before conversions from gear.' });
  });

  return { attrs, onEnemy: x.onEnemy };
}
