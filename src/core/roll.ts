import { num, str, type GameDB } from './gamedb.ts';
import type { Rec } from './arz.ts';
import { Bag } from './engine/bag.ts';
import { extractStats } from './engine/collect.ts';
import { bagLines, skillDisplayName, skillLines } from './engine/sim.ts';
import { FITS, fitOfClass, type Fit } from './fits.ts';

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

const kindsOf = new WeakMap<GameDB, Map<string, Fit[]>>();
/**
 * The kinds of equipment each prefix and suffix can drop on, by the affix's record (lower case):
 * the kinds of the items in the loot tables that draw from a list with the affix in it, at any level.
 * An affix no loot table gives is not in the map.
 */
export function affixKinds(db: GameDB): Map<string, Fit[]> {
  let out = kindsOf.get(db);
  if (out) return out;
  const found = new Map<string, Set<Fit>>();
  const inTable = new Map<string, Set<string>>();
  const affixesIn = (name: string): Set<string> => {
    let s = inTable.get(name);
    if (s) return s;
    s = new Set();
    inTable.set(name, s);
    const t = db.get(name);
    if (!t) return s;
    for (const field of [...Object.values(FIELD.prefix), ...Object.values(FIELD.suffix)].filter((f) => f && f !== 'brokenTable')) {
      for (let i = 1; i <= 60; i++) {
        const list = num(t[`${field}Weight${i}`]) > 0 ? db.get(str(t[`${field}Name${i}`])) : undefined;
        if (!list) continue;
        for (const k of Object.keys(list)) {
          const m = /^randomizerName(\d+)$/.exec(k);
          if (m && num(list[`randomizerWeight${m[1]}`]) > 0 && str(list[k])) s.add(str(list[k]).toLowerCase());
        }
      }
    }
    return s;
  };
  for (const [item, tables] of lootTables(db)) {
    const kind = fitOfClass(db.classOf(item) ?? '');
    if (!kind) continue;
    for (const t of tables) for (const a of affixesIn(t)) (found.get(a) ?? (found.set(a, new Set()), found.get(a)!)).add(kind);
  }
  out = new Map([...found].map(([a, s]) => [a, FITS.filter((f) => s.has(f))]));
  kindsOf.set(db, out);
  return out;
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

/** What to hold a roll to: an affix's record, 'none' for no affix on that side, 'rare' for whichever of the rare ones comes up, or nothing to leave it to chance. */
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
    if (w === 'rare') return kind === 'rare' ? 1 : 0;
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
    if (w !== undefined && w !== 'rare') return w.toLowerCase();
    return pick([...dist], random);
  };
  return { prefix: side(wish.prefix, way.prefix, way.t.prefix[way.prefix] ?? new Map()), suffix: side(wish.suffix, way.suffix, way.t.suffix[way.suffix] ?? new Map()) };
}

// ---------- ascended bonuses ----------

/** One bonus an item can get when it is ascended. */
export interface AscendChance {
  record: string;
  /** What it gives, in a line. */
  label: string;
  /** Its lines one by one. */
  lines: string[];
  /** Its chance among the bonuses listed. */
  chance: number;
  /** A general bonus, or one that changes a skill of a class. */
  group: 'general' | 'class';
  /** The class, for a class bonus. */
  cls?: string;
}

export interface AscendInfo {
  /** False for what the game cannot ascend (a relic, a component). */
  can: boolean;
  /** The chance of a general bonus and of a class bonus, before one is drawn within them. */
  general: number;
  ofClass: number;
  list: AscendChance[];
  /** The classes that have bonuses for this kind of item. */
  classes: string[];
}

/** The part of the ascension formula's field names for each class of equipment. */
function ascendKind(itemClass: string): string | undefined {
  if (/^ArmorProtective_/i.test(itemClass)) return 'armor';
  if (/^ArmorJewelry_/i.test(itemClass)) return 'accessory';
  if (/^WeaponArmor_Offhand$/i.test(itemClass)) return 'offhand';
  if (/^WeaponArmor_Shield$/i.test(itemClass)) return 'shield';
  if (/^WeaponMelee_\w+2h$/i.test(itemClass)) return 'twoHandMelee';
  if (/^WeaponMelee_/i.test(itemClass)) return 'oneHandMelee';
  if (/^WeaponHunting_Ranged1h$/i.test(itemClass)) return 'oneHandRanged';
  if (/^WeaponHunting_Ranged2h$/i.test(itemClass)) return 'twoHandRanged';
  return undefined;
}

const ASCEND_WINDOW = 'records/ui/itemascension/itemascension_table.dbr';
const SRC_ASC = { kind: 'item' as const, name: '' };
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v ? [String(v)] : []).filter(Boolean);

export function ascendLines(db: GameDB, rec: Record<string, unknown>): string[] {
  const bag = new Bag();
  extractStats(rec as Rec, 1, SRC_ASC, bag);
  const out = bagLines(bag);
  const pb = db.get(str(rec.petBonusName as string));
  if (pb) {
    const pet = new Bag();
    extractStats(pb, 1, SRC_ASC, pet);
    out.push(...bagLines(pet).map((l) => `Pets: ${l}`));
  }
  for (let i = 1; i <= 6; i++) {
    const target = str(rec['modifiedSkillName' + i] as string);
    const mod = db.get(str(rec['modifierSkillName' + i] as string));
    if (!target || !mod) continue;
    const { lines, petLines } = skillLines(db, mod, 1, SRC_ASC);
    out.push(`${skillDisplayName(db, target)}: ${[...lines, ...petLines.map((l) => `Pets: ${l}`)].join(', ') || 'changed'}`);
  }
  return out;
}

/**
 * The bonuses an item can get when it is ascended, with their chances. The game has a formula for
 * each rarity: it draws a general bonus or a class bonus by the formula's two weights, then a table
 * of that group, then a bonus from the table by weight. With `classes` (names), class bonuses are
 * only those of these classes. The tables are taken as equally likely; the game data gives them no weights.
 */
export function ascendInfo(db: GameDB, record: string, classes?: string[]): AscendInfo {
  const none: AscendInfo = { can: false, general: 0, ofClass: 0, list: [], classes: [] };
  const item = db.get(record);
  const kind = item && ascendKind(str(item.Class) || item._class || '');
  const window = db.get(ASCEND_WINDOW);
  if (!item || !kind || !window) return none;
  const rarity = str(item.itemClassification) || 'Common';
  const formula = db.get(str(window[rarity === 'Legendary' ? 'legendaryRecipe' : rarity === 'Epic' ? 'epicRecipe' : rarity === 'Rare' ? 'rareRecipe' : 'commonRecipe']));
  if (!formula) return none;
  const level = num(item.itemLevel) || num(item.levelRequirement) || 1;
  const want = classes?.length ? new Set(classes.map((c) => c.toLowerCase())) : undefined;

  const entries = (table: string): [string, number][] => {
    const t = db.get(table);
    const out: [string, number][] = [];
    for (const k of Object.keys(t ?? {})) {
      const m = /^randomizerName(\d+)$/.exec(k);
      if (!m) continue;
      const w = num(t![`randomizerWeight${m[1]}`]);
      const rec = str(t![k]).toLowerCase();
      if (!rec || w <= 0 || !db.get(rec)) continue;
      if (level < num(t![`randomizerLevelMin${m[1]}`]) || level > (num(t![`randomizerLevelMax${m[1]}`]) || Infinity)) continue;
      out.push([rec, w]);
    }
    return out;
  };
  /** The class a bonus belongs to: the class of the skill it changes, or of the folder it is kept in. */
  const classOf = (rec: string): string | undefined => {
    const r = db.get(rec);
    const folder = [1, 2, 3, 4, 5, 6].map((i) => str(r?.['modifiedSkillName' + i])).concat(rec).map((p) => /playerclass(\d+)/.exec(p)?.[1]).find(Boolean);
    const training = folder && db.get(`records/skills/playerclass${folder}/_classtraining_class${folder}.dbr`);
    return (training && db.tag(training.skillDisplayName)) || undefined;
  };

  const groups: { group: 'general' | 'class'; weight: number; tables: [string, number][][] }[] = [
    { group: 'general', weight: num(formula.affixWeight), tables: list(formula[`${kind}TablesAffix`]).map(entries) },
    { group: 'class', weight: num(formula.masteryWeight), tables: list(formula[`${kind}TablesMastery`]).map(entries) },
  ];
  const all = new Set<string>();
  for (const t of groups[1].tables) for (const [rec] of t) all.add(classOf(rec) ?? '');
  all.delete('');
  if (want) groups[1].tables = groups[1].tables.map((t) => t.filter(([rec]) => want.has((classOf(rec) ?? '').toLowerCase())));
  for (const g of groups) g.tables = g.tables.filter((t) => t.length);
  const live = groups.filter((g) => g.weight > 0 && g.tables.length);
  const total = live.reduce((a, g) => a + g.weight, 0);
  if (!total) return { ...none, classes: [...all].sort() };

  const chance = new Map<string, { chance: number; group: 'general' | 'class' }>();
  for (const g of live)
    for (const t of g.tables) {
      const sum = t.reduce((a, e) => a + e[1], 0);
      for (const [rec, w] of t) {
        const c = chance.get(rec) ?? { chance: 0, group: g.group };
        c.chance += (g.weight / total / g.tables.length) * (w / sum);
        chance.set(rec, c);
      }
    }
  const out: AscendChance[] = [...chance].map(([rec, c]) => {
    const lines = ascendLines(db, db.get(rec)!);
    return { record: rec, label: lines.join(', ') || str(db.get(rec)!.FileDescription) || rec.split('/').pop()!, lines, chance: c.chance, group: c.group, cls: c.group === 'class' ? classOf(rec) : undefined };
  });
  out.sort((a, b) => Number(a.group === 'class') - Number(b.group === 'class') || (a.cls ?? '').localeCompare(b.cls ?? '') || a.label.localeCompare(b.label));
  const share = (g: 'general' | 'class') => (live.find((x) => x.group === g)?.weight ?? 0) / total;
  return { can: true, general: share('general'), ofClass: share('class'), list: out, classes: [...all].sort() };
}

/** Draw one ascended bonus by the chances of `ascendInfo`; undefined when the item cannot be ascended. */
export function rollAscended(info: AscendInfo, random: () => number = Math.random): string | undefined {
  let x = random() * info.list.reduce((a, e) => a + e.chance, 0);
  for (const e of info.list) if ((x -= e.chance) < 0) return e.record;
  return info.list[info.list.length - 1]?.record;
}
