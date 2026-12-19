import type { GameDB } from './gamedb.ts';

/** The ways an item can be come by, for filtering. */
export const SOURCE_KINDS = ['random', 'creature', 'hero', 'boss', 'chest', 'vendor', 'faction', 'crafted', 'none'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export const SOURCE_LABEL: Record<SourceKind, string> = {
  random: 'Random drop',
  creature: 'Specific creature',
  hero: 'Hero',
  boss: 'Boss or nemesis',
  chest: 'Chest',
  vendor: 'Vendor',
  faction: 'Faction',
  crafted: 'Crafted',
  none: 'No known source',
};

export interface ItemSources {
  kinds: SourceKind[];
  /** In words: "Dropped by: …", "Sold by: …". */
  lines: string[];
}

/** Fields through which loot is handed down: a monster's or chest's loot, a table's entries, a vendor's stock, what a blueprint makes. */
const LOOT_FIELD = /^(loot\w*|records|market\w*|\w+Table|artifactName|forcedRandomArtifactName|\w*defaultRecipes)\d*$/i;
/** More differently named droppers than this, and it is taken for general loot. */
const MANY = 40;
const MANY_CHESTS = 10;

interface Found {
  random: boolean;
  /** In too many kinds of chest to name. */
  anyChest: boolean;
  /** name -> kind */
  creatures: Map<string, string>;
  chests: Set<string>;
  vendors: Set<string>;
  /** Blueprint records that make it. */
  formulas: Set<string>;
  /** A crafter knows it without a blueprint. */
  known: boolean;
}
const empty = (): Found => ({ random: false, anyChest: false, creatures: new Map(), chests: new Set(), vendors: new Set(), formulas: new Set(), known: false });
const RANK: Record<string, number> = { nemesis: 0, 'super boss': 1, boss: 2, 'quest boss': 3, hero: 4, champion: 5, '': 6 };

/**
 * Where items come from, traced back from each item through the game's loot tables to the
 * monsters, chests, vendors and blueprints that hold them. Quest rewards are not in the
 * database, so an item that is only ever a reward has no known source.
 */
/** Marks a chest that has no name of its own, ahead of its record. */
const NAMELESS = '\u0000';

export function itemSources(db: GameDB): (record: string) => ItemSources {
  // who hands each record down, by loot fields only
  const above = new Map<string, { path: string; field: string }[]>();
  for (const path of db.names()) {
    const rec = db.get(path);
    if (!rec) continue;
    for (const [field, v] of Object.entries(rec)) {
      if (field.startsWith('_') || !LOOT_FIELD.test(field)) continue;
      for (const x of Array.isArray(v) ? v : [v]) {
        if (typeof x !== 'string' || !x.endsWith('.dbr')) continue;
        const t = x.toLowerCase();
        if (t === path) continue;
        const l = above.get(t);
        if (l) l.push({ path, field });
        else above.set(t, [{ path, field }]);
      }
    }
  }

  const memo = new Map<string, Found>();
  const merge = (into: Found, f: Found) => {
    // what a table's holders hold: never the blueprints, which only count when they name the item itself
    into.random ||= f.random;
    into.anyChest ||= f.anyChest;
    into.known ||= f.known;
    for (const [n, k] of f.creatures) if ((RANK[k] ?? 9) < (RANK[into.creatures.get(n) ?? ''] ?? 9) || !into.creatures.has(n)) into.creatures.set(n, k);
    for (const c of f.chests) into.chests.add(c);
    for (const v of f.vendors) into.vendors.add(v);
  };
  /** What holds this record, directly or through tables. */
  /** How deep each record being worked out is, and the shallowest of them that a loop has led back to. */
  const open = new Map<string, number>();
  let loopedTo = Infinity;
  const holders = (path: string): Found => {
    const had = memo.get(path);
    if (had) return had;
    // a table that leads back to itself adds nothing, but whatever is worked out between here and there is not whole
    const at = open.get(path);
    if (at !== undefined) {
      loopedTo = Math.min(loopedTo, at);
      return empty();
    }
    const depth = open.size;
    open.set(path, depth);
    const outer = loopedTo;
    loopedTo = Infinity;
    const out = empty();
    for (const { path: up, field } of above.get(path) ?? []) {
      const rec = db.get(up);
      if (!rec) continue;
      const cls = String(rec.Class ?? '');
      const name = db.tag(rec.description);
      if (cls === 'Monster') {
        if (!name) continue;
        const c = String(rec.monsterClassification ?? '');
        const kind = /\/nemesis\//.test(up) ? 'nemesis' : c === 'SuperBoss' ? 'super boss' : c === 'Boss' ? 'boss' : c === 'Quest' ? 'quest boss' : c === 'Hero' ? 'hero' : c === 'Champion' ? 'champion' : '';
        merge(out, { ...empty(), creatures: new Map([[name, kind]]) });
      } else if (/defaultRecipes$/i.test(field)) {
        out.known = true;
      } else if (cls === 'NpcMerchant') {
        if (name) out.vendors.add(name);
      } else if (cls === 'ItemArtifactFormula') {
        // a blueprint that makes one of a table of items makes nothing in particular
        if (/^artifactName$/i.test(field)) out.formulas.add(up);
      } else if (cls.startsWith('FixedItem') || cls === 'Destructible') {
        // a chest, or something that breaks open
        // one without a name still counts as a chest of its own
        out.chests.add(name || NAMELESS + up);
      } else if (cls === '' || /^Loot|^LevelTable$/.test(cls)) {
        merge(out, holders(up));
      }
    }
    if (out.creatures.size > MANY) {
      out.random = true;
      out.creatures = new Map();
    }
    // and in more kinds of chest than this, it is what chests hold in general
    if (out.chests.size > MANY_CHESTS) {
      out.anyChest = true;
      out.chests = new Set();
    }
    open.delete(path);
    // kept only when whole: one that stopped at a record still being worked out above it is worked out again when asked
    if (loopedTo >= depth) memo.set(path, out);
    loopedTo = Math.min(outer, loopedTo >= depth ? Infinity : loopedTo);
    return out;
  };

  const list = (names: string[], max: number) => (names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : names.join(', '));
  return (record: string): ItemSources => {
    const f = holders(record.toLowerCase());
    const kinds = new Set<SourceKind>();
    const lines: string[] = [];
    if (f.random) {
      kinds.add('random');
      lines.push('Random drop: in the general loot of many kinds of enemy');
    }
    if (f.creatures.size) {
      const sorted = [...f.creatures].sort((a, b) => (RANK[a[1]] ?? 9) - (RANK[b[1]] ?? 9) || a[0].localeCompare(b[0]));
      for (const [, k] of sorted) kinds.add(k === 'hero' ? 'hero' : k === '' || k === 'champion' ? 'creature' : 'boss');
      lines.push(`Dropped by: ${list(sorted.map(([n, k]) => (k ? `${n} (${k})` : n)), 14)}`);
    }
    if (f.anyChest) {
      kinds.add('chest');
      lines.push('Found in: many kinds of chest');
    } else if (f.chests.size) {
      kinds.add('chest');
      lines.push(`Found in: ${list([...new Set([...f.chests].map((c) => (c.startsWith(NAMELESS) ? 'unnamed chests' : c)))].sort(), 10)}`);
    }
    if (f.vendors.size) {
      kinds.add('vendor');
      lines.push(`Sold by: ${list([...f.vendors].sort(), 10)}`);
    }
    if (f.formulas.size) {
      kinds.add('crafted');
      for (const formula of [...f.formulas].slice(0, 3)) {
        const b = holders(formula);
        const how = [b.known && 'known to the blacksmith from the start', b.vendors.size > 0 && `sold by ${list([...b.vendors].sort(), 4)}`, (b.random || b.creatures.size > 0 || b.chests.size > 0 || b.anyChest) && 'a drop'].filter(Boolean).join(', or ');
        lines.push(`Crafted${how ? ` (the blueprint is ${how})` : ''}`);
      }
    }
    return { kinds: [...kinds], lines: [...new Set(lines)] };
  };
}

/** The standings at which a faction's quartermaster sells, by the game's own number for each. */
export const STANDINGS = [
  { rank: 5, name: 'Friendly', field: 'friendly' },
  { rank: 6, name: 'Respected', field: 'respected' },
  { rank: 7, name: 'Honored', field: 'honored' },
  { rank: 8, name: 'Revered', field: 'revered' },
] as const;
export const standingName = (rank: number) => STANDINGS.find((s) => s.rank === rank)?.name ?? '';

/** A faction selling an item, or the blueprint for it. */
export interface FactionOffer {
  /** The game's id for the faction: "Survivors", "User0", … */
  faction: string;
  name: string;
  /** The standing it takes (see `STANDINGS`); 0 when the game data does not say. */
  standing: number;
  /** What is sold is the blueprint, not the item. */
  blueprint?: boolean;
}

export interface Faction {
  id: string;
  name: string;
}

/** The name the game shows for a faction id. */
export function factionName(db: GameDB, id: string): string {
  const tag = 'tagFaction' + id;
  const name = db.tag(tag);
  return name && name !== tag ? name : id;
}

/**
 * What each faction's quartermaster sells and at what standing, read down from the
 * merchants' tables. An item whose blueprint is sold counts too, marked as such.
 */
export function factionStock(db: GameDB): { factions: Faction[]; of: (record: string) => FactionOffer[] } {
  const by = new Map<string, Map<string, FactionOffer>>();
  const add = (record: string, o: FactionOffer) => {
    const key = record.toLowerCase();
    const mine = by.get(key) ?? new Map<string, FactionOffer>();
    by.set(key, mine);
    const k = `${o.faction}|${o.blueprint ? 1 : 0}`;
    const had = mine.get(k);
    if (!had || (o.standing && (!had.standing || o.standing < had.standing))) mine.set(k, o);
  };
  const walk = (path: string, o: FactionOffer, seen: Set<string>) => {
    const key = path.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const rec = db.get(key);
    if (!rec) return;
    const cls = String(rec.Class ?? '');
    if (cls === 'ItemArtifactFormula') {
      add(key, o);
      for (const made of [rec.artifactName].flat()) if (typeof made === 'string' && made.endsWith('.dbr')) add(made, { ...o, blueprint: true });
    } else if (cls === '' || /^Loot|^LevelTable$/.test(cls)) {
      for (const [field, v] of Object.entries(rec)) {
        if (field.startsWith('_') || !LOOT_FIELD.test(field)) continue;
        for (const x of Array.isArray(v) ? v : [v]) if (typeof x === 'string' && x.endsWith('.dbr')) walk(x, o, seen);
      }
    } else add(key, o);
  };
  const ids = new Set<string>();
  for (const path of db.names()) {
    const rec = db.get(path);
    if (!rec || String(rec.Class ?? '') !== 'NpcMerchant') continue;
    const market = typeof rec.marketFileName === 'string' ? db.get(rec.marketFileName.toLowerCase()) : undefined;
    const faction = typeof rec.factions === 'string' ? String(db.get(rec.factions.toLowerCase())?.myFaction ?? '') : '';
    if (!market || !faction) continue;
    for (const s of STANDINGS) {
      for (const [field, v] of Object.entries(market)) {
        if (!field.toLowerCase().startsWith(s.field) || !/table$/i.test(field) || typeof v !== 'string') continue;
        ids.add(faction);
        walk(v, { faction, name: factionName(db, faction), standing: s.rank }, new Set());
      }
    }
  }
  // an item that names its faction but is on no quartermaster's table: the standing is not known
  for (const path of db.names()) {
    if (!path.startsWith('records/items/')) continue;
    const source = db.get(path)?.factionSource;
    if (typeof source !== 'string' || !source) continue;
    ids.add(source);
    if (![...(by.get(path.toLowerCase())?.values() ?? [])].some((o) => o.faction === source)) add(path, { faction: source, name: factionName(db, source), standing: 0 });
  }
  const factions = [...ids].map((id) => ({ id, name: factionName(db, id) })).sort((a, b) => a.name.localeCompare(b.name));
  return { factions, of: (record) => [...(by.get(record.toLowerCase())?.values() ?? [])].sort((a, b) => a.name.localeCompare(b.name) || a.standing - b.standing) };
}

/** The order factions are kept in a character save. */
export const SAVE_FACTIONS = ['Player', 'Survivors', 'Aetherials', 'Cthonians', 'Outlaws', 'Beasts', ...Array.from({ length: 23 }, (_, i) => `User${i}`)];

export interface Renown extends Faction {
  /** Reputation points, negative when hostile. */
  value: number;
  /** The standing reached (see `STANDINGS`), or 0 below Friendly. */
  rank: number;
  standing: string;
}

/** A character's standing with each faction that sells something, from the reputation in its save. */
export function renown(db: GameDB, saved: { value: number }[] | undefined, factions: Faction[]): Renown[] {
  const game = db.get('records/game/gamefactions.dbr');
  const at = STANDINGS.map((s) => ({ ...s, from: Number(game?.[`factionValue${s.rank}`]) })).filter((s) => Number.isFinite(s.from));
  return factions.map((f) => {
    const i = SAVE_FACTIONS.indexOf(f.id);
    const value = (i >= 0 && saved?.[i]?.value) || 0;
    const top = at.filter((s) => value >= s.from).pop();
    return { ...f, value, rank: top?.rank ?? 0, standing: top?.name ?? '' };
  });
}
