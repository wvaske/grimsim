import { num, type GameDB } from './gamedb.ts';
import { FITS, fitOfClass } from './fits.ts';
import type { CharacterSave, SaveItem, StashSave } from './save/types.ts';
import { itemRefFromSave } from './engine/build.ts';
import { extractSkillBonuses, type SkillBonuses } from './engine/collect.ts';
import { simulate, skillDisplayName, type ItemView } from './engine/sim.ts';
import { rebalance, type SkillMove } from './priority.ts';
import { judge, metricsOf, skillPointChange, type Metrics, type SkillPoints, type Verdict } from './metrics.ts';
import { OTHER_RING, type Build, type ItemRef, type Slot } from './engine/types.ts';

export { metricsOf, judge, skillPointChange, RESIST_ORDER, type Metrics, type SkillPoints } from './metrics.ts';

/** An item lying in a bag or a stash. */
export interface FoundItem {
  /** `worn` is what the character has on in the game, both weapon sets included. */
  where: 'bag' | 'stash' | 'shared' | 'worn' | 'gone';
  /** Bag or stash tab, from 1. */
  tab: number;
  ref: ItemRef;
  /** What to call the place, for an item that is no longer anywhere. */
  place?: string;
}

/** Every item the character has on, in the bags and private stash, and in the shared stash. */
export function foundItems(save: CharacterSave, shared?: StashSave): FoundItem[] {
  const out: FoundItem[] = [];
  const add = (where: FoundItem['where'], tab: number, items: SaveItem[]) => {
    for (const it of items) {
      const ref = itemRefFromSave(it);
      if (ref) out.push({ where, tab, ref });
    }
  };
  const inv = save.inventory;
  // a build that was edited may no longer wear these, and they are still there to put back on
  if (inv) add('worn', 1, [...inv.equipment, ...inv.weapon1, ...inv.weapon2].filter(Boolean));
  save.inventory?.sacks.forEach((s, i) => add('bag', i + 1, s));
  save.stash?.forEach((t, i) => add('stash', i + 1, t.items));
  shared?.tabs.forEach((t, i) => add('shared', i + 1, t.items));
  return out;
}

const ARMOR_SLOT: Record<string, Slot> = {
  ArmorProtective_Head: 'head',
  ArmorProtective_Chest: 'chest',
  ArmorProtective_Legs: 'legs',
  ArmorProtective_Feet: 'feet',
  ArmorProtective_Hands: 'hands',
  ArmorProtective_Waist: 'waist',
  ArmorProtective_Shoulders: 'shoulders',
  ArmorJewelry_Amulet: 'amulet',
  ArmorJewelry_Medal: 'medal',
  ItemArtifact: 'relic',
};
// every two-handed weapon class in the game ends in 2h (Sword2h, Axe2h, Mace2h, Spear2h, Ranged2h)
const twoHanded = (cls: string) => /2h$/i.test(cls);
const classOf = (db: GameDB, record?: string) => String(db.get(record ?? '')?.Class ?? '');

/** The ways an item of this class can be put on: each is a set of slot changes (null empties a slot). */
function placements(cls: string, build: Build, db: GameDB): Partial<Record<Slot, 'item' | null>>[] {
  if (ARMOR_SLOT[cls]) return [{ [ARMOR_SLOT[cls]]: 'item' }];
  if (cls === 'ArmorJewelry_Ring') return [{ ring1: 'item' }, { ring2: 'item' }];
  if (/^Weapon(Melee|Hunting)_/.test(cls)) return [twoHanded(cls) ? { mainhand: 'item', offhand: null } : { mainhand: 'item' }];
  // a shield or off-hand needs a free second hand: a two-handed weapon comes off for it
  if (/^WeaponArmor_/.test(cls)) return [twoHanded(classOf(db, build.equipment.mainhand?.base)) ? { offhand: 'item', mainhand: null } : { offhand: 'item' }];
  return [];
}

export interface SetMember {
  record: string;
  name: string;
}

/** The items of a set, in the game's order, with their names. */
export function setMembers(db: GameDB, setRecord: string): SetMember[] {
  const m = db.get(setRecord)?.setMembers;
  const list = Array.isArray(m) ? m : m ? [m] : [];
  return list.map(String).filter(Boolean).map((record) => {
    const r = db.get(record);
    const name = r ? [db.tag(r.itemQualityTag), db.tag(r.itemStyleTag), db.tag(r.itemNameTag) || db.tag(r.description)].filter(Boolean).join(' ') : '';
    return { record: (r?._path as string | undefined) ?? record, name: name || record.split('/').pop()!.replace(/\.dbr$/, '') };
  });
}

export interface SetEquip {
  /** What each slot holds afterwards, for the slots that change; null empties one. */
  equipment: Partial<Record<Slot, ItemRef | null>>;
  /** Each piece and where it went. */
  placed: { slot: Slot; name: string }[];
  /** Pieces that found no slot. */
  left: string[];
  /** Components and augments that were on the old items and do not fit the new ones. */
  dropped: string[];
}

/**
 * Every item of a set put on a build. A piece already worn stays where it is. With `keep`, a slot's
 * component and augment move onto the new piece when they fit it.
 */
export function equipSet(db: GameDB, build: Build, setRecord: string, keep: boolean): SetEquip {
  const out: SetEquip = { equipment: {}, placed: [], left: [], dropped: [] };
  const after = (s: Slot) => (s in out.equipment ? out.equipment[s] ?? undefined : build.equipment[s]);
  const taken = new Set<Slot>();
  const members = setMembers(db, setRecord);
  const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
  // what is already worn keeps its slot, so a second ring of the set goes to the other finger
  const todo: SetMember[] = [];
  for (const m of members) {
    const at = (Object.keys(build.equipment) as Slot[]).find((s) => !taken.has(s) && same(build.equipment[s]?.base, m.record));
    if (at) {
      taken.add(at);
      out.placed.push({ slot: at, name: m.name });
    } else todo.push(m);
  }
  for (const m of todo) {
    const cls = classOf(db, m.record);
    const options: Slot[] = ARMOR_SLOT[cls] ? [ARMOR_SLOT[cls]] : cls === 'ArmorJewelry_Ring' ? ['ring1', 'ring2'] : /^WeaponArmor_/.test(cls) ? ['offhand'] : /^Weapon(Melee|Hunting)_/.test(cls) ? (twoHanded(cls) ? ['mainhand'] : ['mainhand', 'offhand']) : [];
    const twoInMain = twoHanded(classOf(db, after('mainhand')?.base));
    // an off-hand piece has no place beside a two-handed piece of the set, and a two-handed one none beside an off-hand piece of it
    const slot = options.find((s) => !taken.has(s) && !(s === 'offhand' && twoInMain && taken.has('mainhand')) && !(s === 'mainhand' && twoHanded(cls) && taken.has('offhand')));
    if (!slot) {
      out.left.push(m.name);
      continue;
    }
    taken.add(slot);
    const old = build.equipment[slot];
    const next: ItemRef = { base: m.record };
    for (const part of ['component', 'augment'] as const) {
      const r = old?.[part];
      if (!r) continue;
      if (keep && canAttach(db, r, m.record)) {
        next[part] = r;
        if (part === 'component' && old.relicBonus) next.relicBonus = old.relicBonus;
      } else if (keep) out.dropped.push(String(db.tag(db.get(r)?.description) || r.split('/').pop()));
    }
    out.equipment[slot] = next;
    out.placed.push({ slot, name: m.name });
    // a two-handed weapon leaves no second hand, and an off-hand piece cannot stay beside one
    const clear = (s: Slot) => {
      const gone = after(s);
      if (!gone) return;
      // what was attached to it goes with it, and that is said
      if (keep) for (const r of [gone.component, gone.augment]) if (r) out.dropped.push(String(db.tag(db.get(r)?.description) || r.split('/').pop()));
      out.equipment[s] = null;
    };
    if (slot === 'mainhand' && twoHanded(cls)) {
      clear('offhand');
      taken.add('offhand');
    }
    if (slot === 'offhand' && twoInMain) clear('mainhand');
  }
  return out;
}

/** Whether a component or augment can go on an item, by the kinds of equipment the game marks it for; one marked for nothing is not held back. */
export function canAttach(db: GameDB, attachment: string, base: string): boolean {
  const a = db.get(attachment);
  const kind = fitOfClass(classOf(db, base));
  if (!a || !kind) return false;
  return num(a[kind]) > 0 || !FITS.some((f) => num(a[f]) > 0);
}

const sameRef = (a?: ItemRef, b?: ItemRef) => !!a && !!b && (['base', 'prefix', 'suffix', 'modifier', 'component', 'relicBonus', 'augment', 'ascendant', 'seed'] as const).every((k) => (a[k] ?? '') === (b[k] ?? ''));
/** The same for the same item: its records, attachments and seed. */
export const refKey = (r: ItemRef) => [r.base, r.prefix, r.suffix, r.modifier, r.component, r.relicBonus, r.augment, r.ascendant, r.seed].join('|');

export interface Candidate {
  /** The same for the same item (record, affixes, attachments and seed), whatever build it is tried on. */
  id: string;
  /** Where copies of it lie, e.g. "Bag 1", "Shared stash, tab 4". */
  places: string[];
  item: ItemView;
  /** What to set in the build to wear it; null empties a slot. */
  equip: Partial<Record<Slot, ItemRef | null>>;
  /** Names of what it would replace. */
  replaces: string[];
  /** What it would replace, as worn now. */
  replaced: ItemView[];
  /** Its bonuses that reach skills the build has points in, e.g. "+2 to Raise Skeletons", "+1 to all skills in Necromancer", "+1 to all skills". */
  skillBonuses: string[];
  /** Levels gained and lost on skills the build has points in, from every kind of bonus, after any over-cap points have moved. */
  skillPoints: SkillPoints;
  /** Level needed is above the character's. */
  tooHigh: boolean;
  /** The build's numbers with it worn, after any over-cap skill points have moved down the build's priority list. */
  after: Metrics;
  /** The skill points that moved for that, when wearing it takes a skill past its cap. */
  moves?: SkillMove[];
  /** Overall change: % of all damage (own and pets together), % of health, and a quarter point per point of resistance. */
  score: number;
  verdict: Verdict;
  /** For a ring: what is worn on the other finger, which stays on. */
  beside?: ItemView;
  /** For a ring: the same item worn on the other finger instead. */
  other?: Candidate;
}

export interface Candidates {
  /** The build as it is; when it has a priority list and points past a cap already, with those moved (`moves`). */
  now: Metrics;
  moves?: SkillMove[];
  items: Candidate[];
  /** Items looked at, and how many of them can be worn at all. */
  found: number;
  wearable: number;
}

export const WORN_PLACE = 'Worn in the game';
export const placeName = (f: FoundItem): string => f.place ?? (f.where === 'gone' ? 'Gone' : f.where === 'worn' ? WORN_PLACE : f.where === 'bag' ? `Bag ${f.tab}` : f.where === 'stash' ? `Your stash, tab ${f.tab}` : `Shared stash, tab ${f.tab}`);

const PARTS = ['base', 'prefix', 'suffix', 'ascendant', 'modifier', 'component', 'relicBonus', 'augment'] as const;

/**
 * The skill bonuses of an item as worn that reach a skill the build has points in:
 * to that skill itself, to every skill of its mastery, or to all skills.
 */
export function skillBonusesFor(db: GameDB, build: Build, ref: ItemRef): string[] {
  // skills with points, leaving out the constellations (no item bonus reaches those)
  const invested = Object.entries(build.skills).filter(([path, points]) => points > 0 && !/\/devotion\//i.test(path)).map(([path]) => path.toLowerCase());
  const has = new Set(invested);
  // a mastery-wide bonus reaches the skills in the mastery's own folder, as in the simulation
  const folders = new Set(invested.filter((p) => db.classOf(p) !== 'Skill_Mastery').map((p) => p.replace(/[^/]+$/, '')));
  const sb: SkillBonuses = { skills: [], masteries: [], all: [] };
  for (const k of PARTS) {
    const rec = db.get(ref[k] ?? '');
    if (rec) extractSkillBonuses(rec, { kind: 'item', name: '' }, sb);
  }
  // summed by what the bonus is to (a skill's record, a mastery's record, or everything), named only when written out
  const levels = new Map<string, { label: string; n: number }>();
  const add = (key: string, label: () => string, n: number) => levels.set(key, { label: levels.get(key)?.label ?? label(), n: (levels.get(key)?.n ?? 0) + n });
  for (const s of sb.skills) if (has.has(s.skill)) add('skill:' + s.skill, () => skillDisplayName(db, s.skill), s.levels);
  for (const m of sb.masteries) if ([...folders].some((f) => m.mastery.startsWith(f))) add('mastery:' + m.mastery, () => `all skills in ${skillDisplayName(db, m.mastery)}`, m.levels);
  if (folders.size > 0) for (const a of sb.all) add('all', () => 'all skills', a.levels);
  return [...levels.values()].map(({ label, n }) => `+${n} to ${label}`);
}

/**
 * Try every wearable item that was found on the build, one at a time, and report what changes.
 * `keepAttachments` moves the component and augment of the replaced item onto the new one,
 * as the Equipment tab does; otherwise the item is worn as it lies.
 */
export async function candidates(db: GameDB, build: Build, found: FoundItem[], opts: { keepAttachments?: boolean; /** Only ways of wearing an item that put it in this slot. */ slot?: Slot } = {}): Promise<Candidates> {
  const base = simulate(db, build);
  // like against like: the build as it is gets the same treatment of over-cap points as each item tried on it
  const settled = rebalance(db, build, base);
  const now = metricsOf(settled?.sim ?? base);
  const byRef = new Map<string, { ref: ItemRef; places: string[]; copies: number }>();
  for (const f of found) {
    const e = byRef.get(refKey(f.ref)) ?? { ref: f.ref, places: [], copies: 0 };
    e.copies++;
    if (!e.places.includes(placeName(f))) e.places.push(placeName(f));
    byRef.set(refKey(f.ref), e);
  }
  const wornIn = new Map(base.items.map((i) => [i.slot, i]));
  const items: Candidate[] = [];
  let wearable = 0;
  let sims = 0;
  for (const { ref, places, copies } of byRef.values()) {
    // every copy that is owned is already on the build: there is not another one to put in a second slot
    if (Object.values(build.equipment).filter((e) => sameRef(e, ref)).length >= copies) continue;
    // a ring asked for one finger is tried on the other too, to be shown beside it
    const pair = opts.slot && OTHER_RING[opts.slot];
    const ways = placements(classOf(db, ref.base), build, db).filter((w) => !opts.slot || w[opts.slot] === 'item' || (pair && w[pair] === 'item'));
    if (!ways.some((w) => !opts.slot || w[opts.slot] === 'item')) continue;
    wearable++;
    const tried: Candidate[] = [];
    for (const way of ways) {
      const slot = (Object.keys(way) as Slot[]).find((s) => way[s] === 'item')!;
      const old = build.equipment[slot];
      if (sameRef(old, ref)) continue;
      // what is moved over has to be able to go on the new item; otherwise the item keeps its own
      const moves = (r: string | undefined) => !!r && canAttach(db, r, ref.base);
      const worn: ItemRef =
        opts.keepAttachments && old
          ? { ...ref, ...(moves(old.component) ? { component: old.component, relicBonus: old.relicBonus } : {}), ...(moves(old.augment) ? { augment: old.augment } : {}) }
          : ref;
      const next: Build = { ...build, equipment: { ...build.equipment } };
      const equip: Candidate['equip'] = {};
      const replaced: ItemView[] = [];
      for (const s of Object.keys(way) as Slot[]) {
        if (way[s] === 'item') {
          next.equipment[s] = worn;
          equip[s] = worn;
        } else if (next.equipment[s]) {
          delete next.equipment[s];
          equip[s] = null;
        } else continue;
        if (wornIn.get(s)) replaced.push(wornIn.get(s)!);
      }
      const sim = simulate(db, next);
      // let the server answer other requests during a long list
      if (++sims % 12 === 0) await new Promise((r) => setImmediate(r));
      const item = sim.items.find((i) => i.slot === slot);
      if (!item) continue;
      const moved = rebalance(db, next, sim);
      const after = metricsOf(moved?.sim ?? sim);
      const c: Candidate = { moves: moved?.moves, id: refKey(ref), places, item, equip, replaces: replaced.map((i) => i.name), replaced, skillBonuses: skillBonusesFor(db, build, worn), skillPoints: skillPointChange(settled?.sim ?? base, moved?.sim ?? sim), tooHigh: item.level > build.level, after, ...judge(now, after) };
      const beside = OTHER_RING[slot] && wornIn.get(OTHER_RING[slot]);
      tried.push(beside ? { ...c, beside } : c);
    }
    // the slot that was asked for, or else the better of the two
    const best = opts.slot ? tried.find((c) => c.item.slot === opts.slot) : tried.reduce<Candidate | undefined>((b, c) => (!b || c.score > b.score ? c : b), undefined);
    if (!best) continue;
    const other = tried.find((c) => c !== best);
    items.push(other ? { ...best, other } : best);
  }
  items.sort((a, b) => b.score - a.score);
  return { now, moves: settled?.moves, items, found: found.length, wearable };
}
