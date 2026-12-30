import type { Rec } from './arz.ts';
import type { GameDB } from './gamedb.ts';

// kept free of the game database's own code, so the web pages can use the wording below
const first = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v);
const str = (v: unknown): string => (typeof first(v) === 'string' ? (first(v) as string) : '');
const num = (v: unknown): number => Number(first(v)) || 0;

/** An item's name as the game writes it: quality, style ("Mythical") and the name itself. */
export const itemName = (db: GameDB, rec: Rec): string => [db.tag(rec.itemQualityTag), db.tag(rec.itemStyleTag), db.tag(rec.itemNameTag) || db.tag(rec.description)].filter(Boolean).join(' ');

/** The other end of an awakening: the item made, or the item it is made from. */
export interface AwakenItem {
  /** Lower case. */
  record: string;
  name: string;
  rarity: string;
}

/** Making a better version of an item (Fangs of Asterkarn): the game's "awakened" recipes. */
export interface Awakening extends AwakenItem {
  /** Iron bits. */
  cost: number;
  /** What it takes besides the item: "12 Ashes of Awakening". */
  needs: string[];
}

export interface Awakenings {
  /** What the item can be made into. */
  of(record: string): Awakening | undefined;
  /** What an awakened item is made from. */
  from(record: string): AwakenItem | undefined;
}

const cache = new WeakMap<GameDB, Awakenings>();

/** Only the recipes the game lists as its awakened recipes count; others in the files are not offered. */
export function awakenings(db: GameDB): Awakenings {
  const had = cache.get(db);
  if (had) return had;
  const to = new Map<string, Awakening>();
  const back = new Map<string, AwakenItem>();
  const side = (record: string): AwakenItem | undefined => {
    const rec = db.get(record);
    const name = rec && itemName(db, rec);
    return rec && name ? { record: record.toLowerCase(), name, rarity: str(rec.itemClassification) || 'Common' } : undefined;
  };
  const listed = db.get('records/game/gameascendant.dbr')?.awakenedRecipes;
  for (const path of Array.isArray(listed) ? listed : listed ? [listed] : []) {
    const r = db.get(String(path));
    if (!r) continue;
    const base = side(str(r.reagentBaseBaseName));
    const made = side(str(r.artifactName));
    if (!base || !made || base.record === made.record) continue;
    const needs: string[] = [];
    for (let i = 1; i <= 8; i++) {
      const rec = db.get(str(r[`reagent${i}BaseName`]));
      const name = rec && (db.tag(rec.description) || db.tag(rec.itemNameTag));
      if (name) needs.push(`${num(r[`reagent${i}Quantity`]) || 1} ${name}`);
    }
    to.set(base.record, { ...made, cost: num(r.artifactCreationCost), needs });
    back.set(made.record, base);
  }
  const out: Awakenings = { of: (record) => to.get(record.toLowerCase()), from: (record) => back.get(record.toLowerCase()) };
  cache.set(db, out);
  return out;
}

/** "Can be awakened into Boltspitter (Legendary): 12 Ashes of Awakening, 1 Silver-Core Bolts, 200,000 iron". */
export const awakenLine = (a: Awakening): string => `Can be awakened into ${a.name} (${a.rarity}): ${[...a.needs, a.cost ? `${a.cost.toLocaleString('en-US')} iron` : ''].filter(Boolean).join(', ')}`;
export const awakenedFromLine = (a: AwakenItem): string => `Awakened version of ${a.name} (${a.rarity})`;
