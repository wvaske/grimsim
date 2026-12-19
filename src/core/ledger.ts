import type { GameDB } from './gamedb.ts';
import type { CharacterSave, SaveItem, StashSave } from './save/types.ts';
import { itemRefFromSave } from './engine/build.ts';
import type { ItemRef } from './engine/types.ts';
import { placeName, refKey, type FoundItem } from './candidates.ts';

/** One item the record knows, with everything the save held about it so it can be put back one day. */
export interface LedgerItem {
  key: string;
  item: SaveItem;
  /** When a save first held it (ms). */
  first: number;
  /** It was already there when the record began, so nobody knows when it was found. */
  initial?: true;
  /** The last save that held it. */
  last: number;
  /** Where its copies lie now, by place name; empty once it is gone. */
  places: Record<string, number>;
}

/** A change to where an item lies, between one save and the next. */
export interface LedgerEvent {
  at: number;
  key: string;
  /** Places before and after; an empty `from` is an item turning up, an empty `to` one that left. */
  from: string[];
  to: string[];
  /** How the character's money changed in the same save, on an item that left: a rise suggests a sale. */
  money?: number;
  /** Copies more (positive) or fewer (negative) when the item is still somewhere before and after. */
  copies?: number;
}

export interface Session {
  start: number;
  end: number;
}

/** Everything seen of one character's items since the record began. */
export interface Ledger {
  version: 1;
  started: number;
  /** The files the last look was at, so the same save is not read twice. */
  stamp: string;
  money?: number;
  /** Stretches of play: saves at most half an hour apart. */
  sessions: Session[];
  items: Record<string, LedgerItem>;
  events: LedgerEvent[];
}

export const SESSION_GAP = 30 * 60 * 1000;
/** An item that leaves and is back this soon was being moved: the game writes the character and the shared stash at different times. */
export const MOVE_WINDOW = 2 * 60 * 1000;
const SHARED = 'Shared stash';

export function newLedger(): Ledger {
  return { version: 1, started: 0, stamp: '', sessions: [], items: {}, events: [] };
}

/** Every item in a save with the place it lies in. */
function snapshot(save: CharacterSave, shared?: StashSave): Map<string, { item: SaveItem; places: Record<string, number> }> {
  const out = new Map<string, { item: SaveItem; places: Record<string, number> }>();
  const add = (where: FoundItem['where'], tab: number, items: SaveItem[]) => {
    for (const it of items) {
      const ref = it && itemRefFromSave(it);
      if (!ref) continue;
      const key = refKey(ref);
      const e = out.get(key) ?? { item: it, places: {} };
      const place = placeName({ where, tab, ref });
      e.places[place] = (e.places[place] ?? 0) + 1;
      out.set(key, e);
    }
  };
  const inv = save.inventory;
  if (inv) add('worn', 1, [...inv.equipment, ...inv.weapon1, ...inv.weapon2]);
  inv?.sacks.forEach((s, i) => add('bag', i + 1, s));
  save.stash?.forEach((t, i) => add('stash', i + 1, t.items));
  shared?.tabs.forEach((t, i) => add('shared', i + 1, t.items));
  return out;
}

const same = (a: Record<string, number>, b: Record<string, number>) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);

/**
 * Take in a save that was written at `at`: note what turned up, moved and left since the last one.
 * Without the shared stash (missing, or not readable just now) what lay there is taken to lie there still.
 * Returns the number of changes noted.
 */
export function updateLedger(l: Ledger, save: CharacterSave, shared: StashSave | undefined, at: number): number {
  const snap = snapshot(save, shared);
  // by the sessions, not the time: a record may begin at time 0
  const first = l.sessions.length === 0;
  if (first) l.started = at;
  const lastSession = l.sessions[l.sessions.length - 1];
  if (lastSession && at - lastSession.end <= SESSION_GAP) lastSession.end = Math.max(lastSession.end, at);
  else l.sessions.push({ start: at, end: at });
  const money = save.info?.money;
  const earned = money !== undefined && l.money !== undefined ? money - l.money : undefined;
  if (money !== undefined) l.money = money;

  let changes = 0;
  const note = (key: string, from: Record<string, number>, to: Record<string, number>) => {
    changes++;
    const last = [...l.events].reverse().find((e) => e.key === key);
    // gone a moment ago and back: one move, not a loss and a find
    if (last && last.to.length === 0 && Object.keys(from).length === 0 && at - last.at <= MOVE_WINDOW) {
      last.to = Object.keys(to);
      last.at = at;
      delete last.money;
      // it happened now: the list stays in the order of time
      l.events.splice(l.events.lastIndexOf(last), 1);
      l.events.push(last);
      return;
    }
    const total = (p: Record<string, number>) => Object.values(p).reduce((a, n) => a + n, 0);
    const copies = total(from) > 0 && total(to) > 0 ? total(to) - total(from) : 0;
    const fewer = Object.keys(to).length === 0 || copies < 0;
    l.events.push({ at, key, from: Object.keys(from), to: Object.keys(to), ...(copies ? { copies } : {}), ...(fewer && earned ? { money: earned } : {}) });
  };

  for (const [key, s] of snap) {
    const known = l.items[key];
    if (!known) {
      l.items[key] = { key, item: s.item, first: at, last: at, places: s.places, ...(first ? { initial: true as const } : {}) };
      if (!first) note(key, {}, s.places);
      continue;
    }
    let places = s.places;
    if (!shared) {
      // the shared stash was not read: its part stays as it was
      places = { ...Object.fromEntries(Object.entries(known.places).filter(([p]) => p.startsWith(SHARED))), ...s.places };
    }
    if (!same(known.places, places)) note(key, known.places, places);
    known.places = places;
    known.last = at;
    known.item = s.item;
  }
  for (const known of Object.values(l.items)) {
    if (snap.has(known.key) || Object.keys(known.places).length === 0) continue;
    const kept = shared ? {} : Object.fromEntries(Object.entries(known.places).filter(([p]) => p.startsWith(SHARED)));
    if (same(known.places, kept)) {
      known.last = at;
      continue;
    }
    note(known.key, known.places, kept);
    known.places = kept;
    if (Object.keys(kept).length) known.last = at;
  }
  return changes;
}

/** Items that are gone now and were found, or left, at or after `since`: what was picked up and sold again, and what was let go. */
export function goneItems(l: Ledger, since: number): { ref: ItemRef; place: string }[] {
  const out: { ref: ItemRef; place: string }[] = [];
  for (const it of Object.values(l.items)) {
    if (Object.keys(it.places).length > 0) continue;
    const left = [...l.events].reverse().find((e) => e.key === it.key && e.to.length === 0);
    if (!left || left.at < since) continue;
    const ref = itemRefFromSave(it.item);
    if (ref) out.push({ ref, place: `Gone, was in ${left.from.join(' and ')}` });
  }
  return out;
}

/** Keys of the items first seen at or after `since` (never the ones that were there when the record began). */
export function freshKeys(l: Ledger, since: number): string[] {
  return Object.values(l.items).filter((i) => !i.initial && i.first >= since).map((i) => i.key);
}

export interface ItemSummary {
  name: string;
  rarity: string;
  level: number;
  /** Something that can be worn, as against a component, a potion or a crafting material. */
  gear: boolean;
}

/** An item's name and kind, for a list. */
export function itemSummary(db: GameDB, ref: ItemRef): ItemSummary {
  const base = db.get(ref.base);
  if (!base) return { name: ref.base.replace(/^.*\//, ''), rarity: 'Common', level: 0, gear: false };
  const affix = (path?: string) => {
    const r = db.get(path ?? '');
    return r ? db.tag(r.lootRandomizerName) || db.tag(r.itemNameTag) || db.tag(r.description) : '';
  };
  const own = [db.tag(base.itemQualityTag), db.tag(base.itemStyleTag), db.tag(base.itemNameTag) || db.tag(base.description)].filter(Boolean).join(' ');
  const level = Math.max(...[ref.base, ref.prefix, ref.suffix].map((p) => Number(db.get(p ?? '')?.levelRequirement ?? 0) || 0));
  return {
    name: [affix(ref.prefix), own, affix(ref.suffix)].filter(Boolean).join(' ') || ref.base.replace(/^.*\//, ''),
    rarity: String(base.itemClassification ?? '') || 'Common',
    level,
    gear: /^(Armor|Weapon)|^ItemArtifact$/.test(String(base.Class ?? '')),
  };
}

/** A change as the Live page lists it. */
export interface RecordEvent extends ItemSummary {
  at: number;
  key: string;
  what: 'found' | 'back' | 'moved' | 'gone' | 'more' | 'fewer';
  from: string[];
  to: string[];
  money?: number;
  /** For `more` and `fewer`: by how many copies. */
  copies?: number;
  /** The database records the item is made of (base, affixes, component, augment), lower case: for telling a pinned one. */
  records: string[];
}

export interface LiveRecord {
  /** When the record began; 0 when nothing has been recorded yet. */
  started: number;
  sessions: Session[];
  /** Keys of items first seen since the asked time. */
  fresh: string[];
  /** Changes since the asked time, newest first. */
  events: RecordEvent[];
  /** Changes left out because there were too many. */
  more: number;
  /** From this time on the record is the one the watcher on the game's machine keeps, which sees every save. */
  watcher?: number;
  /** Why that watcher's record could not be fetched just now. */
  watcherError?: string;
}

const MAX_EVENTS = 2000;

export function liveRecord(db: GameDB, l: Ledger, since: number): LiveRecord {
  const firstFind = new Map<string, LedgerEvent>();
  for (const e of l.events) if (e.from.length === 0 && !firstFind.has(e.key) && !l.items[e.key]?.initial) firstFind.set(e.key, e);
  const mine = l.events.filter((e) => e.at >= since).reverse();
  const names = new Map<string, ItemSummary>();
  const events = mine.slice(0, MAX_EVENTS).flatMap((e): RecordEvent[] => {
    const it = l.items[e.key];
    const ref = it && itemRefFromSave(it.item);
    if (!ref) return [];
    if (!names.has(e.key)) names.set(e.key, itemSummary(db, ref));
    const what = e.to.length === 0 ? 'gone' : e.from.length === 0 ? (firstFind.get(e.key) === e ? 'found' : 'back') : (e.copies ?? 0) > 0 ? 'more' : (e.copies ?? 0) < 0 ? 'fewer' : 'moved';
    const records = [ref.base, ref.prefix, ref.suffix, ref.component, ref.augment].filter((r): r is string => !!r).map((r) => r.toLowerCase());
    return [{ ...names.get(e.key)!, at: e.at, key: e.key, what, from: e.from, to: e.to, money: e.money, copies: e.copies, records }];
  });
  return { started: l.started, sessions: l.sessions.slice(-30), fresh: freshKeys(l, since), events, more: Math.max(0, mine.length - MAX_EVENTS) };
}
