import type { GameDB } from './gamedb.ts';
import type { CharacterSave, SaveItem, StashSave } from './save/types.ts';
import { itemRefFromSave } from './engine/build.ts';
import { simulate, type ItemView, type SimResult } from './engine/sim.ts';
import type { Build, ItemRef, Slot } from './engine/types.ts';

/** The numbers an item swap is judged by. */
export interface Metrics {
  /** Damage per second of the character's best attack with a known rate (procs left out). */
  own: number;
  /** All summoned pets together, per second. */
  pets: number;
  health: number;
  oa: number;
  da: number;
  armor: number;
  /** Effective resistance by type, after the cap and the difficulty penalty. */
  resist: Record<string, number>;
}

export const RESIST_ORDER = ['Fire', 'Cold', 'Lightning', 'Poison', 'Pierce', 'Bleeding', 'Life', 'Aether', 'Chaos', 'Physical'] as const;

export function metricsOf(sim: SimResult): Metrics {
  const sheet = new Map(sim.sheet.flatMap((s) => s.stats).map((s) => [s.key, s.value]));
  const resist: Record<string, number> = {};
  for (const r of sim.resistances) if ((RESIST_ORDER as readonly string[]).includes(r.type)) resist[r.type] = r.effective;
  return {
    own: Math.max(0, ...sim.attacks.filter((a) => !a.ceiling && a.dps !== undefined).map((a) => a.dps!)),
    pets: sim.petSummary.total,
    health: sheet.get('health') ?? 0,
    oa: sheet.get('oa') ?? 0,
    da: sheet.get('da') ?? 0,
    armor: sheet.get('armor') ?? 0,
    resist,
  };
}

/** An item lying in a bag or a stash. */
export interface FoundItem {
  where: 'bag' | 'stash' | 'shared';
  /** Bag or stash tab, from 1. */
  tab: number;
  ref: ItemRef;
}

/** Every item in the character's bags and private stash, and in the shared stash. */
export function foundItems(save: CharacterSave, shared?: StashSave): FoundItem[] {
  const out: FoundItem[] = [];
  const add = (where: FoundItem['where'], tab: number, items: SaveItem[]) => {
    for (const it of items) {
      const ref = itemRefFromSave(it);
      if (ref) out.push({ where, tab, ref });
    }
  };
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
  // a shield or off-hand needs a free second hand
  if (/^WeaponArmor_/.test(cls)) return twoHanded(classOf(db, build.equipment.mainhand?.base)) ? [] : [{ offhand: 'item' }];
  return [];
}

const sameRef = (a?: ItemRef, b?: ItemRef) => !!a && !!b && (['base', 'prefix', 'suffix', 'modifier', 'component', 'relicBonus', 'augment', 'ascendant', 'seed'] as const).every((k) => (a[k] ?? '') === (b[k] ?? ''));
const refKey = (r: ItemRef) => [r.base, r.prefix, r.suffix, r.modifier, r.component, r.relicBonus, r.augment, r.ascendant, r.seed].join('|');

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
  /** Level needed is above the character's. */
  tooHigh: boolean;
  /** The build's numbers with it worn. */
  after: Metrics;
  /** Overall change: % of all damage (own and pets together), % of health, and a quarter point per point of resistance. */
  score: number;
  verdict: 'better' | 'worse' | 'mixed' | 'same';
}

export interface Candidates {
  now: Metrics;
  items: Candidate[];
  /** Items looked at, and how many of them can be worn at all. */
  found: number;
  wearable: number;
}

const pct = (after: number, before: number) => (before > 0 ? (after / before - 1) * 100 : after > 0 ? 100 : 0);
const placeName = (f: FoundItem) => (f.where === 'bag' ? `Bag ${f.tab}` : f.where === 'stash' ? `Your stash, tab ${f.tab}` : `Shared stash, tab ${f.tab}`);

/** How wearing something changes the numbers: up in any, down in any. */
export function judge(now: Metrics, after: Metrics): { score: number; verdict: Candidate['verdict'] } {
  const changes = [pct(after.own, now.own), pct(after.pets, now.pets), pct(after.health, now.health), pct(after.oa, now.oa), pct(after.da, now.da), pct(after.armor, now.armor)];
  for (const t of RESIST_ORDER) changes.push((after.resist[t] ?? 0) - (now.resist[t] ?? 0));
  const up = changes.some((c) => c > 0.05);
  const down = changes.some((c) => c < -0.05);
  const resistChange = RESIST_ORDER.reduce((a, t) => a + (after.resist[t] ?? 0) - (now.resist[t] ?? 0), 0);
  return { score: pct(after.own + after.pets, now.own + now.pets) + changes[2] + resistChange / 4, verdict: up && down ? 'mixed' : up ? 'better' : down ? 'worse' : 'same' };
}

/**
 * Try every wearable item that was found on the build, one at a time, and report what changes.
 * `keepAttachments` moves the component and augment of the replaced item onto the new one,
 * as the Equipment tab does; otherwise the item is worn as it lies.
 */
export async function candidates(db: GameDB, build: Build, found: FoundItem[], opts: { keepAttachments?: boolean } = {}): Promise<Candidates> {
  const base = simulate(db, build);
  const now = metricsOf(base);
  const byRef = new Map<string, { ref: ItemRef; places: string[] }>();
  for (const f of found) {
    const e = byRef.get(refKey(f.ref)) ?? { ref: f.ref, places: [] };
    if (!e.places.includes(placeName(f))) e.places.push(placeName(f));
    byRef.set(refKey(f.ref), e);
  }
  const nameOf = new Map(base.items.map((i) => [i.slot, i.name]));
  const items: Candidate[] = [];
  let wearable = 0;
  let sims = 0;
  for (const { ref, places } of byRef.values()) {
    const ways = placements(classOf(db, ref.base), build, db);
    if (!ways.length) continue;
    wearable++;
    let best: Candidate | undefined;
    for (const way of ways) {
      const slot = (Object.keys(way) as Slot[]).find((s) => way[s] === 'item')!;
      const old = build.equipment[slot];
      if (sameRef(old, ref)) continue;
      const worn: ItemRef = opts.keepAttachments && old ? { ...ref, component: old.component, relicBonus: old.relicBonus, augment: old.augment } : ref;
      const next: Build = { ...build, equipment: { ...build.equipment } };
      const equip: Candidate['equip'] = {};
      const replaces: string[] = [];
      for (const s of Object.keys(way) as Slot[]) {
        if (way[s] === 'item') {
          next.equipment[s] = worn;
          equip[s] = worn;
        } else if (next.equipment[s]) {
          delete next.equipment[s];
          equip[s] = null;
        } else continue;
        if (nameOf.get(s)) replaces.push(nameOf.get(s)!);
      }
      const sim = simulate(db, next);
      // let the server answer other requests during a long list
      if (++sims % 12 === 0) await new Promise((r) => setImmediate(r));
      const item = sim.items.find((i) => i.slot === slot);
      if (!item) continue;
      const after = metricsOf(sim);
      const c: Candidate = { id: refKey(ref), places, item, equip, replaces, tooHigh: item.level > build.level, after, ...judge(now, after) };
      if (!best || c.score > best.score) best = c;
    }
    if (best) items.push(best);
  }
  items.sort((a, b) => b.score - a.score);
  return { now, items, found: found.length, wearable };
}
