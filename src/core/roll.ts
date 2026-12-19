import { num, str, type GameDB } from './gamedb.ts';

/**
 * Rolling an item the way the game drops it. A base item is listed in loot tables; each table says
 * how often a drop comes plain, with a magic or rare prefix, suffix or both, and which affix tables
 * those are drawn from, by weight and by level. An item in several tables gets the mean of them.
 */

type Kind = 'none' | 'magic' | 'rare' | 'broken';
/** What a drop can come with: the table's field, then the kind of prefix and of suffix. */
const OUTCOMES: [string, Kind, Kind][] = [
  ['noPrefixNoSuffix', 'none', 'none'],
  ['prefixOnly', 'magic', 'none'],
  ['suffixOnly', 'none', 'magic'],
  ['bothPrefixSuffix', 'magic', 'magic'],
  ['rarePrefixOnly', 'rare', 'none'],
  ['rareSuffixOnly', 'none', 'rare'],
  ['normalPrefixRareSuffix', 'magic', 'rare'],
  ['rarePrefixNormalSuffix', 'rare', 'magic'],
  ['rareBothPrefixSuffix', 'rare', 'rare'],
  ['brokenOnly', 'broken', 'none'],
];
const FIELD = { prefix: { magic: 'prefixTable', rare: 'rarePrefixTable', broken: 'brokenTable' }, suffix: { magic: 'suffixTable', rare: 'rareSuffixTable', broken: '' } } as const;

type Dist = Map<string, number>;
interface Table {
  outcomes: { chance: number; prefix: Kind; suffix: Kind }[];
  /** Affixes by kind, each with its chance among that kind. Empty when the table has none at the item's level. */
  prefix: Record<string, Dist>;
  suffix: Record<string, Dist>;
}

const tablesOf = new WeakMap<GameDB, Map<string, string[]>>();
/** The loot tables that list each base item. */
function lootTables(db: GameDB): Map<string, string[]> {
  let m = tablesOf.get(db);
  if (!m) {
    m = new Map();
    for (const name of db.names()) {
      if (db.classOf(name) !== 'LootItemTable_DynWeight') continue;
      const r = db.get(name)!;
      for (const k of Object.keys(r)) {
        if (!/^lootName\d+$/.test(k)) continue;
        const item = str(r[k]).toLowerCase();
        if (!item) continue;
        const l = m.get(item);
        if (l) l.includes(name) || l.push(name);
        else m.set(item, [name]);
      }
    }
    tablesOf.set(db, m);
  }
  return m;
}

/** The affixes one kind of one loot table gives at a level, with their chances. */
function affixes(db: GameDB, table: Record<string, unknown>, field: string, level: number): Dist {
  const out: Dist = new Map();
  if (!field) return out;
  const lists: { weight: number; entries: [string, number][] }[] = [];
  for (let i = 1; i <= 60; i++) {
    const list = db.get(str(table[`${field}Name${i}`] as string));
    const weight = num(table[`${field}Weight${i}`] as number);
    if (!list || weight <= 0) continue;
    if (level < num(table[`${field}LevelMin${i}`] as number) || level > (num(table[`${field}LevelMax${i}`] as number) || Infinity)) continue;
    const entries: [string, number][] = [];
    for (const k of Object.keys(list)) {
      const m = /^randomizerName(\d+)$/.exec(k);
      if (!m) continue;
      const w = num(list[`randomizerWeight${m[1]}`]);
      const rec = str(list[k]).toLowerCase();
      if (!rec || w <= 0 || !db.get(rec)) continue;
      if (level < num(list[`randomizerLevelMin${m[1]}`]) || level > (num(list[`randomizerLevelMax${m[1]}`]) || Infinity)) continue;
      entries.push([rec, w]);
    }
    if (entries.length) lists.push({ weight, entries });
  }
  const total = lists.reduce((a, l) => a + l.weight, 0);
  for (const l of lists) {
    const sum = l.entries.reduce((a, e) => a + e[1], 0);
    for (const [rec, w] of l.entries) out.set(rec, (out.get(rec) ?? 0) + (l.weight / total) * (w / sum));
  }
  return out;
}

function tableAt(db: GameDB, name: string, level: number): Table | undefined {
  const r = db.get(name);
  if (!r) return undefined;
  const t: Table = { outcomes: [], prefix: {}, suffix: {} };
  for (const kind of ['magic', 'rare', 'broken'] as const) {
    t.prefix[kind] = affixes(db, r, FIELD.prefix[kind], level);
    t.suffix[kind] = affixes(db, r, FIELD.suffix[kind], level);
  }
  let total = 0;
  for (const [field, p, s] of OUTCOMES) {
    const w = num(r[field]);
    if (w <= 0) continue;
    // a kind the table has nothing of at this level comes out as no affix
    const prefix = p !== 'none' && t.prefix[p].size ? p : 'none';
    const suffix = s !== 'none' && t.suffix[s].size ? s : 'none';
    t.outcomes.push({ chance: w, prefix, suffix });
    total += w;
  }
  if (!total) t.outcomes.push({ chance: 1, prefix: 'none', suffix: 'none' });
  else for (const o of t.outcomes) o.chance /= total;
  return t;
}

export interface AffixChance {
  record: string;
  name: string;
  rare: boolean;
  /** Chance that a drop of the item has this affix (0 to 1). */
  chance: number;
}
export interface RollInfo {
  record: string;
  level: number;
  /** How many loot tables drop the item. */
  tables: number;
  /** Chance of a drop with no affix at all, and of one with at least one rare affix. */
  plain: number;
  rare: number;
  prefixes: AffixChance[];
  suffixes: AffixChance[];
  /** The most that stack in one place (1 for gear). */
  maxStack: number;
}

function model(db: GameDB, record: string): { level: number; tables: Table[] } {
  const rec = db.get(record);
  if (!rec) throw new Error(`no such item: ${record}`);
  const level = num(rec.itemLevel) || num(rec.levelRequirement) || 1;
  const names = lootTables(db).get(record.toLowerCase()) ?? [];
  return { level, tables: names.map((n) => tableAt(db, n, level)).filter((t): t is Table => !!t) };
}

const affixName = (db: GameDB, record: string) => db.tag(db.get(record)?.lootRandomizerName) || record.split('/').pop()!.replace(/\.dbr$/, '');

/** What a drop of the item can come with, and how likely each affix is. */
export function rollInfo(db: GameDB, record: string): RollInfo {
  const { level, tables } = model(db, record);
  const pre = new Map<string, { chance: number; rare: boolean }>();
  const suf = new Map<string, { chance: number; rare: boolean }>();
  let plain = tables.length ? 0 : 1;
  let rare = 0;
  for (const t of tables) {
    for (const o of t.outcomes) {
      const share = o.chance / tables.length;
      if (o.prefix === 'none' && o.suffix === 'none') plain += share;
      if (o.prefix === 'rare' || o.suffix === 'rare') rare += share;
      for (const [side, kind, into] of [
        ['prefix', o.prefix, pre],
        ['suffix', o.suffix, suf],
      ] as const) {
        if (kind === 'none') continue;
        for (const [rec, p] of t[side][kind]) {
          const e = into.get(rec) ?? { chance: 0, rare: kind === 'rare' };
          e.chance += share * p;
          into.set(rec, e);
        }
      }
    }
  }
  const list = (m: typeof pre): AffixChance[] => [...m].map(([rec, e]) => ({ record: rec, name: affixName(db, rec), rare: e.rare, chance: e.chance })).sort((a, b) => a.name.localeCompare(b.name) || b.chance - a.chance);
  return { record, level, tables: tables.length, plain, rare, prefixes: list(pre), suffixes: list(suf), maxStack: Math.max(1, num(db.get(record)?.maxStackSize)) };
}

function pick<T>(list: [T, number][], random: () => number): T {
  const total = list.reduce((a, e) => a + e[1], 0);
  let x = random() * total;
  for (const [v, w] of list) {
    x -= w;
    if (x < 0) return v;
  }
  return list[list.length - 1][0];
}

/** What to hold a roll to: an affix's record, 'none' for no affix on that side, or nothing to leave it to chance. */
export interface RollWish {
  prefix?: string;
  suffix?: string;
}

/**
 * One drop of the item. With a wish, the rest is rolled as it would be among the drops that
 * have what was wished for. Throws when no drop of the item can have it.
 */
export function rollDrop(db: GameDB, record: string, wish: RollWish = {}, random: () => number = Math.random): { prefix: string; suffix: string } {
  const { tables } = model(db, record);
  const want = (w: string | undefined, kind: Kind, dist: Dist | undefined): number => {
    if (w === undefined) return 1;
    if (w === 'none') return kind === 'none' ? 1 : 0;
    return kind === 'none' ? 0 : (dist?.get(w.toLowerCase()) ?? 0);
  };
  const ways: [{ t: Table; prefix: Kind; suffix: Kind }, number][] = [];
  for (const t of tables) {
    for (const o of t.outcomes) {
      const w = o.chance * want(wish.prefix, o.prefix, t.prefix[o.prefix]) * want(wish.suffix, o.suffix, t.suffix[o.suffix]);
      if (w > 0) ways.push([{ t, prefix: o.prefix, suffix: o.suffix }, w]);
    }
  }
  if (!ways.length) {
    if ((wish.prefix ?? 'none') === 'none' && (wish.suffix ?? 'none') === 'none' && !tables.length) return { prefix: '', suffix: '' };
    throw new Error('no drop of this item comes with that');
  }
  const way = pick(ways, random);
  const side = (w: string | undefined, kind: Kind, dist: Dist): string => {
    if (kind === 'none') return '';
    if (w !== undefined) return w.toLowerCase();
    return pick([...dist], random);
  };
  return { prefix: side(wish.prefix, way.prefix, way.t.prefix[way.prefix] ?? new Map()), suffix: side(wish.suffix, way.suffix, way.t.suffix[way.suffix] ?? new Map()) };
}
