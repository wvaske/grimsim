import type { Rec } from './arz.ts';
import { num, str, type GameDB } from './gamedb.ts';
import { Bag } from './engine/bag.ts';
import { extractSkillBonuses, extractStats, type SkillBonuses } from './engine/collect.ts';
import { bagLines, grantedSkill, type GrantedSkill } from './engine/sim.ts';

/** Where an item can go. Weapons carry their weapon kind in `subtype`. */
export type ItemType = 'head' | 'shoulders' | 'chest' | 'hands' | 'legs' | 'feet' | 'waist' | 'amulet' | 'ring' | 'medal' | 'weapon' | 'offhand' | 'shield' | 'relic' | 'component' | 'augment' | 'prefix' | 'suffix';

export interface ItemEntry {
  record: string;
  name: string;
  type: ItemType;
  subtype: string;
  rarity: string;
  level: number;
  set?: string;
  /** Inventory picture (a resource path for /api/tex). */
  bitmap?: string;
  /** Stat key -> value for the player. */
  stats: Record<string, number>;
  /** Stat key -> value granted to pets. */
  petStats: Record<string, number>;
  /** "+2 to Raise Skeletons" style lines. */
  skills: string[];
  /** Levels given, by what they are given to: a skill's name, "All skills in <mastery>" or "All skills". */
  skillLevels: Record<string, number>;
  grants?: string;
  /** Details of the granted skill. */
  skill?: GrantedSkill;
  lines: string[];
  petLines: string[];
  /** Lower-case text for searching: name, set, skill names, granted skill. */
  text: string;
}

const CLASS_TYPE: Record<string, [ItemType, string]> = {
  ArmorProtective_Head: ['head', ''],
  ArmorProtective_Shoulders: ['shoulders', ''],
  ArmorProtective_Chest: ['chest', ''],
  ArmorProtective_Hands: ['hands', ''],
  ArmorProtective_Legs: ['legs', ''],
  ArmorProtective_Feet: ['feet', ''],
  ArmorProtective_Waist: ['waist', ''],
  ArmorJewelry_Amulet: ['amulet', ''],
  ArmorJewelry_Ring: ['ring', ''],
  ArmorJewelry_Medal: ['medal', ''],
  WeaponArmor_Offhand: ['offhand', ''],
  WeaponArmor_Shield: ['shield', ''],
  WeaponMelee_Dagger: ['weapon', 'Dagger'],
  WeaponMelee_Sword: ['weapon', 'Sword'],
  WeaponMelee_Mace: ['weapon', 'Mace'],
  WeaponMelee_Scepter: ['weapon', 'Scepter'],
  WeaponMelee_Axe: ['weapon', 'Axe'],
  WeaponMelee_Sword2h: ['weapon', 'Two-handed Sword'],
  WeaponMelee_Mace2h: ['weapon', 'Two-handed Mace'],
  WeaponMelee_Axe2h: ['weapon', 'Two-handed Axe'],
  WeaponMelee_Spear2h: ['weapon', 'Spear'],
  WeaponHunting_Ranged1h: ['weapon', 'One-handed Ranged'],
  WeaponHunting_Ranged2h: ['weapon', 'Two-handed Ranged'],
  ItemArtifact: ['relic', ''],
  ItemRelic: ['component', ''],
  ItemEnchantment: ['augment', ''],
};
const SKIP_DIR = /^records\/items\/(enemygear|loottables|lootchests|loreobjects|questitems|transmutes|lootsets|crafting|misc|bonusitems|rewards)\//;

export const ALL_SKILLS = 'All skills';

function skillName(db: GameDB, path: string): string {
  const r = db.get(path);
  if (!r) return path.split('/').pop() ?? path;
  const linked = db.get(str(r.buffSkillName)) ?? db.get(str(r.petSkillName));
  return db.tag(r.skillDisplayName) || db.tag(linked?.skillDisplayName) || str(r.FileDescription) || path;
}

function sums(bag: Bag): Record<string, number> {
  const out: Record<string, number> = {};
  for (const k of bag.keys()) out[k] = Math.round(bag.sum(k) * 100) / 100;
  return out;
}

function entry(db: GameDB, path: string, rec: Rec, type: ItemType, subtype: string): ItemEntry | undefined {
  const affix = type === 'prefix' || type === 'suffix';
  const name = affix
    ? db.tag(rec.lootRandomizerName)
    : [db.tag(rec.itemQualityTag), db.tag(rec.itemStyleTag), db.tag(rec.itemNameTag) || db.tag(rec.description)].filter(Boolean).join(' ');
  if (!name || /^tag/i.test(name)) return undefined;
  const src = { kind: 'item' as const, name };
  const bag = new Bag();
  extractStats(rec, 1, src, bag);
  const pet = new Bag();
  const pb = db.get(str(rec.petBonusName));
  if (pb) extractStats(pb, 1, src, pet);
  const sb: SkillBonuses = { skills: [], masteries: [], all: [] };
  extractSkillBonuses(rec, src, sb);
  const skills = [...sb.skills.map((s) => `+${s.levels} to ${skillName(db, s.skill)}`), ...sb.masteries.map((s) => `+${s.levels} to all skills in ${skillName(db, s.mastery)}`), ...sb.all.map((s) => `+${s.levels} to all skills`)];
  const skillLevels: Record<string, number> = {};
  const give = (to: string, levels: number) => (skillLevels[to] = (skillLevels[to] ?? 0) + levels);
  for (const b of sb.skills) give(skillName(db, b.skill), b.levels);
  for (const b of sb.masteries) give(`${ALL_SKILLS} in ${skillName(db, b.mastery)}`, b.levels);
  for (const b of sb.all) give(ALL_SKILLS, b.levels);
  const grants = rec.itemSkillName ? skillName(db, str(rec.itemSkillName)) : undefined;
  const set = db.tag(db.get(str(rec.itemSetName))?.setName) || undefined;
  if (!bag.stats.size && !pet.stats.size && !skills.length && !grants && !bag.conversions.length && !pet.conversions.length) return undefined;
  return {
    record: path,
    name,
    type,
    subtype,
    rarity: affix ? (path.includes('/b_') || /\/b[a-z]?\d/.test(path.split('/').pop()!) ? 'Rare' : 'Magical') : str(rec.itemClassification) || 'Common',
    level: num(rec.levelRequirement) || num(rec.itemLevel),
    set,
    bitmap: str(rec.bitmap) || str(rec.artifactBitmap) || str(rec.relicBitmap) || undefined,
    stats: sums(bag),
    petStats: sums(pet),
    skills,
    skillLevels,
    grants,
    skill: grantedSkill(db, rec, 1),
    lines: bagLines(bag),
    petLines: bagLines(pet),
    text: [name, set, grants, ...skills, subtype].filter(Boolean).join(' ').toLowerCase(),
  };
}

/** Every equippable item, component, augment, relic and affix in the game database. */
export function buildItemIndex(db: GameDB): ItemEntry[] {
  const out: ItemEntry[] = [];
  for (const path of db.names()) {
    if (!path.startsWith('records/items/') || SKIP_DIR.test(path)) continue;
    const cls = db.classOf(path) ?? '';
    let type: ItemType | undefined;
    let subtype = '';
    if (cls === 'LootRandomizer') {
      if (path.includes('/lootaffixes/prefix/')) type = 'prefix';
      else if (path.includes('/lootaffixes/suffix/')) type = 'suffix';
      else continue;
    } else if (CLASS_TYPE[cls]) [type, subtype] = CLASS_TYPE[cls];
    else continue;
    const rec = db.get(path);
    if (!rec) continue;
    const e = entry(db, path, rec, type, subtype);
    if (e) out.push(e);
  }
  return out;
}

export interface ItemQuery {
  text?: string;
  types?: string[];
  rarities?: string[];
  minLevel?: number;
  maxLevel?: number;
  /** Stat requirements. `pet` looks at bonuses to pets instead of the player. */
  stats?: { key: string; min?: number; pet?: boolean }[];
  /** Skill bonuses the item must give, by the names in `ItemEntry.skillLevels`; all of them, or any one with `anySkill`. */
  skills?: { name: string; min?: number }[];
  anySkill?: boolean;
  /** Sort by this stat (descending); defaults to level. */
  sort?: { key: string; pet?: boolean };
  limit?: number;
}

/** Check a query that arrived as JSON; returns what is wrong with it, if anything. */
export function queryProblem(q: unknown): string | undefined {
  if (!q || typeof q !== 'object' || Array.isArray(q)) return 'query must be an object';
  const o = q as Record<string, unknown>;
  const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  const number = (v: unknown) => v === undefined || v === null || (typeof v === 'number' && Number.isFinite(v));
  if (o.text !== undefined && typeof o.text !== 'string') return 'text must be a string';
  if (o.types !== undefined && !strings(o.types)) return 'types must be a list of strings';
  if (o.rarities !== undefined && !strings(o.rarities)) return 'rarities must be a list of strings';
  if (!number(o.minLevel) || !number(o.maxLevel) || !number(o.limit)) return 'minLevel, maxLevel and limit must be numbers';
  if (o.stats !== undefined && !(Array.isArray(o.stats) && o.stats.every((s) => s && typeof s === 'object' && typeof s.key === 'string' && number(s.min)))) return 'stats must be a list of { key, min?, pet? }';
  if (o.skills !== undefined && !(Array.isArray(o.skills) && o.skills.every((s) => s && typeof s === 'object' && typeof s.name === 'string' && number(s.min)))) return 'skills must be a list of { name, min? }';
  if (o.anySkill !== undefined && typeof o.anySkill !== 'boolean') return 'anySkill must be true or false';
  if (o.sort !== undefined && !(o.sort && typeof o.sort === 'object' && typeof (o.sort as { key?: unknown }).key === 'string')) return 'sort must be { key, pet? }';
  return undefined;
}

/** Levels an item gives to a skill by name; only its own entries count, not what every object has. */
const given = (e: ItemEntry, name: string) => (Object.hasOwn(e.skillLevels, name) ? e.skillLevels[name] : 0);

export function searchItems(index: ItemEntry[], q: ItemQuery): { total: number; items: ItemEntry[] } {
  const words = (q.text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const val = (e: ItemEntry, key: string, pet?: boolean) => (pet ? e.petStats : e.stats)[key] ?? 0;
  const hits = index.filter((e) => {
    if (q.types?.length && !q.types.includes(e.type)) return false;
    if (q.rarities?.length && !q.rarities.includes(e.rarity)) return false;
    if (q.minLevel != null && e.level < q.minLevel) return false;
    if (q.maxLevel != null && e.level > q.maxLevel) return false;
    for (const s of q.stats ?? []) {
      const v = val(e, s.key, s.pet);
      if (!v || (s.min != null && v < s.min)) return false;
    }
    if (q.skills?.length) {
      const has = (s: { name: string; min?: number | null }) => given(e, s.name) >= Math.max(s.min ?? 0, Number.MIN_VALUE);
      if (!(q.anySkill ? q.skills.some(has) : q.skills.every(has))) return false;
    }
    for (const w of words) if (!e.text.includes(w) && !e.lines.some((l) => l.toLowerCase().includes(w)) && !e.petLines.some((l) => l.toLowerCase().includes(w)) && !((w === 'pet' || w === 'pets') && e.petLines.length > 0)) return false;
    return true;
  });
  const sort = q.sort ?? q.stats?.[0];
  // with no stat to sort by, the most levels of the skills asked for come first
  const asked = [...new Set((q.skills ?? []).map((s) => s.name))];
  const levels = (e: ItemEntry) => asked.reduce((a, name) => a + given(e, name), 0);
  hits.sort((a, b) => (sort ? val(b, sort.key, sort.pet) - val(a, sort.key, sort.pet) : levels(b) - levels(a)) || b.level - a.level || a.name.localeCompare(b.name));
  return { total: hits.length, items: hits.slice(0, q.limit ?? 200) };
}

/** Everything some item gives skill levels to, for the filter picker: single skills by name, then whole masteries and all skills. */
export function skillOptions(index: ItemEntry[]): { name: string; count: number; wide: boolean }[] {
  const count = new Map<string, number>();
  for (const e of index) for (const k of Object.keys(e.skillLevels)) count.set(k, (count.get(k) ?? 0) + 1);
  return [...count].map(([name, n]) => ({ name, count: n, wide: name.startsWith(ALL_SKILLS) })).sort((a, b) => Number(a.wide) - Number(b.wide) || a.name.localeCompare(b.name));
}
