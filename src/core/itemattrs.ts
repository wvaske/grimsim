import { keyLabel } from './engine/labels.ts';
import { TYPE_LABEL } from './engine/types.ts';

/**
 * Where on an item an attribute sits: on the item itself (what the wearer gets), on the skill it
 * grants, on a modifier it gives to one of the character's skills, or on the bonus of its full set.
 */
export type Scope = 'item' | 'skill' | 'mod' | 'set';
export const SCOPES: readonly Scope[] = ['item', 'skill', 'mod', 'set'];
export const SCOPE_LABEL: Record<Scope, string> = { item: 'on the item', skill: 'granted skill', mod: 'skill modifier', set: 'full set bonus' };

/** Numbers of a granted skill that are not stats, by record field. */
export const SKILL_FIELDS: Record<string, string> = {
  weaponDamagePct: 'Skill: Weapon Damage %',
  skillCooldownTime: 'Skill: Recharge (s)',
  skillActiveDuration: 'Skill: Duration (s)',
  skillManaCost: 'Skill: Energy Cost',
  skillTargetRadius: 'Skill: Radius (m)',
  skillTargetNumber: 'Skill: Target Maximum',
  skillProjectileNumber: 'Skill: Projectiles',
  spawnObjectsTimeToLive: 'Skill: Summon Lifespan (s)',
};

const HAS: Record<string, string> = {
  skill: 'Grants a skill',
  modifier: 'Modifies a skill',
  set: 'Part of a set',
  conversion: 'Converts damage',
  skillbonus: 'Gives levels to skills',
};

const typeName = (t: string, any: string) => (t === '*' || t === 'any' ? any : TYPE_LABEL[t] ?? t);

/** Stat keys that come as a Min/Max pair are indexed once, under the name without the ending. */
export const isRange = (id: string) => /^(offensive|retaliation)/.test(id) && !/Modifier$/.test(id);

/**
 * Display name of an attribute id. Ids are stat keys (a Min/Max pair without its ending), or one of
 * `pet:<id>`, `either:<id>` (the item gives it to the character or to pets), `rr:<kind>:<type>` (kind `any`: whichever kind), `conv:<from>><to>`, `race:<kind>:<name>`, `skill:<field>`, `has:<what>`.
 */
export function attrLabel(id: string): string {
  if (id.startsWith('pet:')) return 'Pets: ' + attrLabel(id.slice(4));
  if (id.startsWith('either:')) return 'You or pets: ' + attrLabel(id.slice(7));
  let m: RegExpMatchArray | null;
  if ((m = id.match(/^rr:(stack|flat|percent|any):(\w+)$/))) {
    const t = typeName(m[2], 'any');
    if (m[1] === 'any') return `Resistance reduction: any kind, ${t} Resistance (the largest of the three kinds)`;
    if (m[1] === 'stack') return `Resistance reduction: -% ${t} Resistance on enemies (adds up)`;
    if (m[1] === 'flat') return `Resistance reduction: reduced target's ${t} Resistance, flat (highest wins)`;
    return `Resistance reduction: % reduced target's ${t} Resistance (highest wins)`;
  }
  if ((m = id.match(/^conv:(.+)>(.+)$/))) return `Conversion: ${typeName(m[1], 'anything')} to ${typeName(m[2], 'anything')} %`;
  if ((m = id.match(/^race:(damage|flat|defense):(.+)$/))) return m[1] === 'damage' ? `Damage to ${m[2]} %` : m[1] === 'flat' ? `Damage to ${m[2]} (flat)` : `Less Damage from ${m[2]} %`;
  if ((m = id.match(/^skill:(\w+)$/))) return SKILL_FIELDS[m[1]] ?? `Skill: ${m[1]}`;
  if ((m = id.match(/^has:(\w+)$/))) return HAS[m[1]] ?? m[1];
  const { label, unit } = keyLabel(isRange(id) ? id + 'Min' : id);
  return label.replace(/ \(min\)$/, '') + (unit.includes('%') ? ' %' : '');
}

export const GROUPS = ['Character', 'Flat damage', '% damage', 'Damage over time', 'Duration', 'Retaliation', 'Resistance', 'Maximum resistance', 'Armor and block', 'Resistance reduction', 'Effects on enemies', 'Conversion', 'Against enemy kinds', 'Skills', 'Has', 'Pets', 'You or pets', 'Other'] as const;

const DAMAGE = 'Physical|Pierce|Fire|Cold|Lightning|Poison|Life|Aether|Chaos|Elemental';
const DOT = 'Physical|Bleeding|Fire|Cold|Lightning|Poison|Life';

/** The heading an attribute is listed under. */
export function attrGroup(id: string): (typeof GROUPS)[number] {
  if (id.startsWith('pet:')) return 'Pets';
  if (id.startsWith('either:')) return 'You or pets';
  if (id.startsWith('rr:')) return 'Resistance reduction';
  if (id.startsWith('conv:')) return 'Conversion';
  if (id.startsWith('race:')) return 'Against enemy kinds';
  if (id.startsWith('has:')) return 'Has';
  if (/^skill/.test(id)) return 'Skills';
  if (id.startsWith('character')) return 'Character';
  if (id.startsWith('retaliation')) return 'Retaliation';
  if (/^defensive\w+MaxResist$/.test(id)) return 'Maximum resistance';
  if (/^(defensive(Protection|Block|Absorption)|damageAbsorption)/.test(id)) return 'Armor and block';
  if (id.startsWith('defensive')) return 'Resistance';
  if (/^offensive\w+DurationModifier$/.test(id)) return 'Duration';
  if (/^offensive\w+Modifier$/.test(id)) return '% damage';
  if (new RegExp(`^offensiveSlow(${DOT})$`).test(id)) return 'Damage over time';
  if (new RegExp(`^offensive(Base)?(${DAMAGE})$`).test(id)) return 'Flat damage';
  if (id.startsWith('offensive')) return 'Effects on enemies';
  return 'Other';
}

/** One search term: any of its alternatives must be found (or, with `not`, none of them). */
export interface Term {
  any: string[];
  not: boolean;
}

/**
 * Split search text into terms. Terms are separated by spaces or commas and must all match;
 * "quotes" keep words together, `a|b` accepts either, a leading `-` excludes.
 */
export function parseTerms(text: string): Term[] {
  const out: Term[] = [];
  for (const token of text.toLowerCase().match(/(?:"[^"]*"?|[^\s,"])+/g) ?? []) {
    // a dash on its own is nothing
    if (token === '-') continue;
    const not = token.startsWith('-');
    const any = ((not ? token.slice(1) : token).match(/"[^"]*"?|[^|"]+/g) ?? []).map((a) => a.replace(/"/g, '').trim()).filter(Boolean);
    if (any.length) out.push({ any, not });
  }
  return out;
}

/** Whether lower-case lines of text satisfy every term; a term must be found within one line. */
export function matchTerms(lines: string[], terms: Term[]): boolean {
  for (const t of terms) {
    const found = t.any.some((a) => lines.some((l) => l.includes(a)));
    if (found === t.not) return false;
  }
  return true;
}

/** "Any skill in <class>": at least one skill of the class, whichever it is. */
export const ANY_SKILL_IN = 'Any skill in ';
/** A skill filter's name for "whichever skills the character has points in"; the query says which those are (`pointed`). */
export const ANY_POINTED = 'Any skill with points';

/** A modifier an item gives to one skill, as far as a search looks at it. */
export interface ModOf {
  skill: string;
  mastery?: string;
  attrs?: Record<string, number>;
}
/** Whether a modifier is on one of the skills named: a skill by its name, or every skill of a class as "Any skill in <class>". */
export const modOn = (m: ModOf, on: readonly string[]) => on.some((n) => (n.startsWith(ANY_SKILL_IN) ? m.mastery === n.slice(ANY_SKILL_IN.length) : m.skill === n));

/**
 * An item's value for an attribute as a filter asks for it. With skills named (`on`), only the
 * modifiers the item gives to those skills count, and the skill the value sits on is told.
 */
export function attrFor(e: { attrs: Partial<Record<Scope, Record<string, number>>>; modifiers: ModOf[] }, id: string, where?: Scope, on?: readonly string[]): { value: number; where?: Scope; skill?: string } {
  if (!on?.length) return attrAt(e.attrs, id, where);
  let best: { value: number; where?: Scope; skill?: string } = { value: 0 };
  for (const m of e.modifiers) {
    if (!modOn(m, on)) continue;
    const v = m.attrs && Object.hasOwn(m.attrs, id) ? m.attrs[id] : 0;
    if (v && (!best.where || (v > 0 ? v > best.value : best.value < 0 && v < best.value))) best = { value: v, where: 'mod', skill: m.skill };
  }
  return best;
}

/** An item's value for an attribute in one place, or its largest value in any place (the most negative one when none is above zero). */
export function attrAt(attrs: Partial<Record<Scope, Record<string, number>>>, id: string, where?: Scope): { value: number; where?: Scope } {
  let best: { value: number; where?: Scope } = { value: 0 };
  for (const s of where ? [where] : SCOPES) {
    const a = attrs[s];
    // only the item's own entries count, not what every object has
    const v = a && Object.hasOwn(a, id) ? a[id] : 0;
    if (v && (!best.where || (v > 0 ? v > best.value : best.value < 0 && v < best.value))) best = { value: v, where: s };
  }
  return best;
}
