import { attrGroup, attrLabel, GROUPS, matchTerms, parseTerms } from './itemattrs.ts';
import type { Constellation, PowerKind } from './layout.ts';

/** Where on a constellation an attribute sits: among the bonuses of its stars, or on its celestial power. */
export type DevoScope = 'stars' | 'power';
export const DEVO_SCOPES: readonly DevoScope[] = ['stars', 'power'];
export const DEVO_SCOPE_LABEL: Record<DevoScope, string> = { stars: 'star bonuses', power: 'celestial power' };

/** Classes of the skills that summon a lasting pet. */
export const PET_SUMMON_CLASS = /^Skill_(Targeted)?SpawnPet$/;

export type DevoMode = 'and' | 'or' | 'not';

export interface DevoFilter {
  /** An attribute id, as listed by `devoAttrOptions`. */
  id: string;
  where?: DevoScope;
  min?: number;
  max?: number;
  /** How this filter counts; `and` when not given. */
  mode?: DevoMode;
}

export interface DevoQuery {
  /** Search terms, see `parseTerms`: over the name, the power's name and description, and every line of text. */
  text?: string;
  attrs?: DevoFilter[];
  /** Only constellations with a celestial power (`any`), with one of a kind, or with none. */
  power?: 'any' | 'none' | PowerKind;
  /** Only constellations whose power can be bound to a pet summon. */
  onPets?: boolean;
  /** Affinities given: any one is enough. */
  gives?: string[];
  /** Affinity in hand: only constellations that need no more than this. */
  afford?: Record<string, number>;
  /** Most stars (devotion points) it may have. */
  maxPoints?: number;
  /** Only constellations with a star taken, or with none; `stars` says how many of one are taken. */
  taken?: boolean;
  /** Highest first (names A to Z) unless `asc`. `perPoint`: the attribute divided by the stars it costs. Without it: by the first attribute asked for, else as the game lists them. */
  sort?: { by: 'attr' | 'perPoint' | 'name' | 'points'; id?: string; where?: DevoScope; asc?: boolean };
}

/** A constellation's value for an attribute in one place, or its largest in either (the most negative when none is above zero). */
export function devoAttr(c: Constellation, id: string, where?: DevoScope): { value: number; where?: DevoScope } {
  let best: { value: number; where?: DevoScope } = { value: 0 };
  for (const s of where ? [where] : DEVO_SCOPES) {
    const a = c.attrs[s];
    const v = a && Object.hasOwn(a, id) ? a[id] : 0;
    if (v && (!best.where || (v > 0 ? v > best.value : best.value < 0 && v < best.value))) best = { value: v, where: s };
  }
  return best;
}

/** Every line of text a constellation shows, lower case. */
export function devoText(c: Constellation): string[] {
  const out = [c.name];
  for (const s of c.stars) {
    out.push(...s.lines, ...s.petLines.map((l) => `Pets: ${l}`));
    if (s.power) out.push(`Celestial power: ${s.power}`, s.powerDescription ?? '', ...(s.powerLines ?? []), ...(s.powerPetLines ?? []).map((l) => `Pets: ${l}`));
  }
  return out.filter(Boolean).map((l) => l.toLowerCase());
}

const powerOf = (c: Constellation) => c.stars.find((s) => s.power);

/** Constellations that match, in order. `stars` tells how many stars of one the character has taken. */
export function searchDevotions(list: Constellation[], q: DevoQuery, stars: (c: Constellation) => number = () => 0): Constellation[] {
  const terms = parseTerms(q.text ?? '');
  const has = (c: Constellation, f: DevoFilter) => {
    const v = devoAttr(c, f.id, f.where).value;
    return v !== 0 && (f.min == null || v >= f.min) && (f.max == null || v <= f.max);
  };
  const of = (m: DevoMode) => (q.attrs ?? []).filter((f) => (f.mode ?? 'and') === m);
  const hits = list.filter((c) => {
    const p = powerOf(c);
    if (q.power === 'any' && !p) return false;
    if (q.power === 'none' && p) return false;
    if (q.power && q.power !== 'any' && q.power !== 'none' && p?.powerKind !== q.power) return false;
    if (q.onPets && !c.stars.some((s) => s.powerOnPets)) return false;
    if (q.gives?.length && !q.gives.some((a) => (c.grants[a] ?? 0) > 0)) return false;
    if (q.afford && Object.entries(c.requires).some(([a, v]) => (q.afford![a] ?? 0) < v)) return false;
    if (q.maxPoints != null && c.stars.length > q.maxPoints) return false;
    if (q.taken !== undefined && stars(c) > 0 !== q.taken) return false;
    if (of('and').some((f) => !has(c, f)) || of('not').some((f) => has(c, f))) return false;
    if (of('or').length && !of('or').some((f) => has(c, f))) return false;
    return matchTerms(devoText(c), terms);
  });
  const first = (q.attrs ?? []).find((f) => (f.mode ?? 'and') !== 'not');
  const sort = q.sort ?? (first ? { by: 'attr' as const, id: first.id, where: first.where } : undefined);
  if (!sort) return hits;
  const dir = sort.asc ? -1 : 1;
  const key = (c: Constellation) => {
    if (sort.by === 'points') return c.stars.length;
    if (sort.by === 'name') return 0;
    const v = devoAttr(c, sort.id ?? '', sort.where).value;
    return sort.by === 'perPoint' ? v / c.stars.length : v;
  };
  // sorting keeps the game's order among equals
  return hits
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (sort.by === 'name' ? dir * a.c.name.localeCompare(b.c.name) : dir * (key(b.c) - key(a.c))) || a.i - b.i)
    .map((x) => x.c);
}

export interface DevoAttrOption {
  id: string;
  label: string;
  group: string;
  /** Constellations that have it anywhere, and in each place. */
  count: number;
  where: Partial<Record<DevoScope, number>>;
}

/** Every attribute some constellation has, for the filter picker, in the order of the groups. */
export function devoAttrOptions(list: Constellation[]): DevoAttrOption[] {
  const by = new Map<string, DevoAttrOption>();
  for (const c of list) {
    const seen = new Set<string>();
    for (const s of DEVO_SCOPES)
      for (const id of Object.keys(c.attrs[s] ?? {})) {
        let o = by.get(id);
        if (!o) by.set(id, (o = { id, label: attrLabel(id), group: attrGroup(id), count: 0, where: {} }));
        o.where[s] = (o.where[s] ?? 0) + 1;
        if (!seen.has(id)) o.count++;
        seen.add(id);
      }
  }
  const order = (g: string) => (GROUPS as readonly string[]).indexOf(g);
  return [...by.values()].sort((a, b) => order(a.group) - order(b.group) || a.label.localeCompare(b.label, undefined, { numeric: true }));
}
