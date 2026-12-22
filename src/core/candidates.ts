import { num, type GameDB } from './gamedb.ts';
import { FITS, fitOfClass } from './fits.ts';
import type { CharacterSave, SaveItem, StashSave } from './save/types.ts';
import { itemRefFromSave } from './engine/build.ts';
import { extractSkillBonuses, type SkillBonuses } from './engine/collect.ts';
import { simulate, skillDisplayName, type ItemView } from './engine/sim.ts';
import { rebalance, type SkillMove } from './priority.ts';
import { judge, metricsOf, skillPointChange, type Metrics, type SkillPoints, type Verdict } from './metrics.ts';
import type { Build, ItemRef, Slot } from './engine/types.ts';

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
    const ways = placements(classOf(db, ref.base), build, db).filter((w) => !opts.slot || w[opts.slot] === 'item');
    if (!ways.length) continue;
    wearable++;
    let best: Candidate | undefined;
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
      if (!best || c.score > best.score) best = c;
    }
    if (best) items.push(best);
  }
  items.sort((a, b) => b.score - a.score);
  return { now, moves: settled?.moves, items, found: found.length, wearable };
}
