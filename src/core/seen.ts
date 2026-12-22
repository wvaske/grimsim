import type { GameDB } from './gamedb.ts';
import type { SaveItem } from './save/types.ts';
import type { ItemRef } from './engine/types.ts';
import type { WatcherLine } from './watcherlog.ts';
import { itemRefFromSave } from './engine/build.ts';
import { refKey } from './candidates.ts';
import { itemSummary } from './ledger.ts';
import { ascendLines } from './roll.ts';

/** One copy of an item that a save has held: the exact item, when, and where the record last had it. */
export interface SeenCopy {
  key: string;
  item: SaveItem;
  first: number;
  /** It was there when the record began, so when it was found is not known. */
  initial?: boolean;
  last: number;
  /** Where the record last had it; empty once it left. */
  places: string[];
}

/** A ledger as far as this needs it. */
export interface SeenLedger {
  items?: Record<string, { item?: SaveItem; first?: number; initial?: boolean; last?: number; places?: Record<string, number> }>;
}

export const copyKey = (it: SaveItem): string => {
  const ref = itemRefFromSave(it);
  return ref ? refKey(ref) : '';
};

/** What makes a copy the same copy whatever is attached to it: the item, its affixes and its seed. */
export const sameCopyKey = (it: Pick<SaveItem, 'base' | 'prefix' | 'suffix' | 'seed'>): string => [it.base, it.prefix, it.suffix, it.seed].map((x) => String(x ?? '').toLowerCase()).join('|');

/** Every copy the item records hold, by base record in lower case. The app's own ledgers and the watcher's lines are joined: a copy both know is one copy. */
export function seenCopies(ledgers: SeenLedger[], lines: WatcherLine[]): Map<string, SeenCopy[]> {
  const byKey = new Map<string, SeenCopy>();
  const note = (item: SaveItem | null | undefined, first: number, last: number, places: string[], initial: boolean) => {
    if (!item || typeof item.base !== 'string' || !item.base || !Array.isArray(item.extra)) return;
    const key = copyKey(item);
    const was = byKey.get(key);
    if (!was) return void byKey.set(key, { key, item, first, last, places, ...(initial ? { initial } : {}) });
    // the later look says where it is now; the earliest says when it was found
    if (last >= was.last) {
      was.last = last;
      was.places = places;
    }
    if (first < was.first) {
      was.first = first;
      if (initial) was.initial = true;
      else delete was.initial;
    }
  };
  const held = (p: Record<string, number> | undefined) => Object.entries(p ?? {}).filter(([, n]) => n > 0).map(([place]) => place);
  for (const l of ledgers) for (const it of Object.values(l.items ?? {})) note(it?.item, it?.first ?? 0, it?.last ?? it?.first ?? 0, held(it?.places), !!it?.initial);
  for (const line of lines) if (line.item) note(line.item, line.t, line.t, held(line.to), line.what === 'initial');
  const out = new Map<string, SeenCopy[]>();
  for (const c of byKey.values()) {
    const k = c.item.base.toLowerCase();
    out.set(k, [...(out.get(k) ?? []), c]);
  }
  for (const list of out.values()) list.sort((a, b) => b.last - a.last || a.key.localeCompare(b.key));
  return out;
}

export interface SeenAffix {
  record: string;
  name: string;
  rare: boolean;
}

/** A seen copy as the item database lists it. */
export interface SeenVariant {
  key: string;
  name: string;
  rarity: string;
  prefix?: SeenAffix;
  suffix?: SeenAffix;
  /** Its ascended bonus, line by line. */
  ascendant?: { record: string; lines: string[] };
  component?: string;
  /** The bonus a completed component gave it. */
  relicBonus?: string;
  augment?: string;
  /** Anything else the save kept with it. */
  modifier?: string;
  seed: number;
  stack: number;
  first: number;
  initial?: boolean;
  last: number;
  /** A save holds this very copy now. */
  held: boolean;
  places: string[];
  ref: ItemRef;
}

const tagName = (db: GameDB, record: string): string => {
  const r = db.get(record);
  return (r && (db.tag(r.lootRandomizerName) || db.tag(r.itemNameTag) || db.tag(r.description))) || record.split('/').pop()!.replace(/\.dbr$/, '');
};

export function describeSeen(db: GameDB, c: SeenCopy, heldNow: (item: SaveItem) => boolean): SeenVariant {
  const ref = itemRefFromSave(c.item)!;
  const affix = (record: string): SeenAffix | undefined => (record ? { record, name: tagName(db, record), rare: String(db.get(record)?.itemClassification ?? '') === 'Rare' } : undefined);
  const asc = ref.ascendant && db.get(ref.ascendant);
  const s = itemSummary(db, ref);
  return {
    key: c.key,
    name: s.name,
    rarity: s.rarity,
    prefix: affix(c.item.prefix),
    suffix: affix(c.item.suffix),
    ascendant: ref.ascendant ? { record: ref.ascendant, lines: asc ? ascendLines(db, asc) : [] } : undefined,
    component: c.item.component ? tagName(db, c.item.component) : undefined,
    relicBonus: c.item.relicBonus ? tagName(db, c.item.relicBonus) : undefined,
    augment: c.item.augment ? tagName(db, c.item.augment) : undefined,
    modifier: c.item.modifier ? tagName(db, c.item.modifier) : undefined,
    seed: c.item.seed,
    stack: c.item.stack || 1,
    first: c.first,
    initial: c.initial,
    last: c.last,
    held: heldNow(c.item),
    places: c.places,
    ref,
  };
}
