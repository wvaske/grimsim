import type { Rec } from './arz.ts';
import { awakenedFromLine, awakenings, awakenLine, type AwakenItem, type Awakening } from './awaken.ts';
import { factionStock, itemSources, standingName, type FactionOffer, type SourceKind } from './sources.ts';
import { cleanText, num, str, type GameDB } from './gamedb.ts';
import { Bag } from './engine/bag.ts';
import { extractSkillBonuses, extractStats, type SkillBonuses } from './engine/collect.ts';
import { debuffEffects, targetsEnemy } from './engine/debuffs.ts';
import { bagLines, grantedSkill, skillDisplayName, skillLines, type GrantedSkill } from './engine/sim.ts';
import { affixKinds } from './roll.ts';
import { FITS, fitLabel, fitOfClass } from './fits.ts';
import { setMembers, type SetMember } from './candidates.ts';
import { attrAt, attrGroup, attrLabel, GROUPS, isRange, matchTerms, parseTerms, SCOPES, SKILL_FIELDS, type Scope, ANY_POINTED, ANY_SKILL_IN, attrFor } from './itemattrs.ts';

/** Where an item can go. Weapons carry their weapon kind in `subtype`. */
export type ItemType = 'head' | 'shoulders' | 'chest' | 'hands' | 'legs' | 'feet' | 'waist' | 'amulet' | 'ring' | 'medal' | 'weapon' | 'offhand' | 'shield' | 'relic' | 'component' | 'augment' | 'prefix' | 'suffix';

/** Attribute id -> value. */
export type Attrs = Record<string, number>;

/** What a skill bonus goes to. */
export interface SkillRef {
  /** The record of the one skill, lower case. */
  skill?: string;
  /** The class of that skill, or the class whose skills all get it. */
  cls?: string;
  /** Levels the bonus gives. */
  levels?: number;
  /** Every skill of every class. */
  all?: boolean;
}

export interface ItemEntry {
  record: string;
  name: string;
  type: ItemType;
  subtype: string;
  rarity: string;
  level: number;
  set?: string;
  /** Heavy, Light or Caster armor. */
  armor?: string;
  /** The faction that sells it. */
  faction?: string;
  /** Every faction whose quartermaster sells it or its blueprint, and the standing that takes. */
  factions?: FactionOffer[];
  /** How it can be come by (see `SOURCE_KINDS`); not set for affixes. */
  sources?: SourceKind[];
  /** The same in words: who drops it, who sells it, whether it is crafted. */
  sourceLines?: string[];
  /** What a component or augment can be attached to: kinds of equipment, see `FITS`. */
  fits?: string[];
  /** For a piece of equipment: the kind it counts as for components and augments, see `FITS`. */
  fitsAs?: string;
  /** The item's own text, such as what an augment can be applied to. */
  note?: string;
  /** Inventory picture (a resource path for /api/tex). */
  bitmap?: string;
  /** Everything the item has, by where it sits; ids are explained at `attrLabel`. Bonuses to pets are `pet:` ids. */
  attrs: Partial<Record<Scope, Attrs>>;
  /** "+2 to Raise Skeletons" style lines. */
  skills: string[];
  /** What each of those lines is a bonus to: a skill (its record, lower case) and its class, a whole class, or every skill. */
  skillRefs: SkillRef[];
  /** Levels given, by what they are given to: a skill's name, "All skills in <mastery>" or "All skills". */
  skillLevels: Record<string, number>;
  grants?: string;
  /** Details of the granted skill. */
  skill?: GrantedSkill;
  /** Changes the item makes to the character's skills. */
  modifiers: { skill: string; /** The skill's record, lower case. */ record?: string; /** The class the skill belongs to. */ mastery?: string; lines: string[]; /** What this one modifier gives, by attribute id. */ attrs?: Record<string, number> }[];
  /** What the item's set gives, each line with the number of pieces it needs. */
  setBonus?: { pieces: number; lines: string[]; /** The set's record and its items by name. */ record: string; members: SetMember[] };
  /** The better version this item can be made into (an awakened recipe). */
  awakens?: Awakening;
  /** For an awakened item: what it is made from. */
  awakenedFrom?: AwakenItem;
  lines: string[];
  petLines: string[];
  /** Lower-case lines of everything written on the item, for text search. */
  text: string[];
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
export { ANY_POINTED };
/** "Any skill in <class>": the item helps at least one skill of the class, whichever it is. */
export { ANY_SKILL_IN };
/** How a filter counts: the item must match it, must match at least one of the `or` filters, or must not match it. */
export type FilterMode = 'and' | 'or' | 'not';
export const FILTER_MODES: readonly FilterMode[] = ['and', 'or', 'not'];

const classNames = new WeakMap<GameDB, Map<string, string>>();
/** The class a skill belongs to, by its mastery's name; undefined for a skill that is not a class skill. */
function classOfSkill(db: GameDB, path: string): string | undefined {
  let m = classNames.get(db);
  if (!m) {
    m = new Map();
    // each class keeps its skills in one folder, beside its mastery bar
    for (const p of db.names()) if (/\/_classtraining_[^/]*$/.test(p)) m.set(p.replace(/[^/]+$/, ''), skillName(db, p));
    classNames.set(db, m);
  }
  return m.get(path.toLowerCase().replace(/[^/]+$/, ''));
}

const skillName = skillDisplayName;

const SRC = { kind: 'item' as const, name: '' };
const round = (v: number) => Math.round(v * 100) / 100;

/** Set an attribute, keeping the value furthest from zero when it is given more than once. */
function put(out: Attrs, id: string, v: number): void {
  if (!v) return;
  if (!Object.hasOwn(out, id) || Math.abs(v) > Math.abs(out[id])) out[id] = round(v);
}

/** Negative resistances on something that lands on enemies are resistance reduction, not the wearer's resistance. */
const ENEMY_RESIST = /^defensive(Physical|Pierce|Fire|Cold|Lightning|Poison|Life|Aether|Chaos|Bleeding|ElementalResistance|AllResistance)$/;

export function bagAttrs(bag: Bag, onEnemy: boolean, out: Attrs, prefix: string): void {
  const done = new Set<string>();
  for (const key of bag.keys()) {
    const m = key.match(/^(.*)(Min|Max)$/);
    if (m && isRange(m[1])) {
      const stem = m[1];
      if (done.has(stem)) continue;
      done.add(stem);
      // listed as resistance reduction instead
      if (/ResistanceReduction(Absolute|Percent)$/.test(stem)) continue;
      // a bound that is not there takes the other's value; one that is there counts even at zero
      const lo = bag.stats.has(stem + 'Min') ? bag.sum(stem + 'Min') : bag.sum(stem + 'Max');
      const hi = bag.stats.has(stem + 'Max') ? bag.sum(stem + 'Max') : lo;
      put(out, prefix + stem, (lo + hi) / 2);
      continue;
    }
    const v = bag.sum(key);
    if (onEnemy && v < 0 && ENEMY_RESIST.test(key)) continue;
    put(out, prefix + key, v);
  }
  for (const c of bag.conversions) {
    if (!c.pct) continue;
    for (const f of c.from.split(';'))
      for (const t of c.to.split(';')) {
        put(out, `${prefix}conv:${f}>${t}`, c.pct);
        put(out, `${prefix}conv:${f}>*`, c.pct);
        put(out, `${prefix}conv:*>${t}`, c.pct);
      }
  }
}

/** Attributes of one record at a level: stats (a range as its average), conversions, and resistance reduction. */
export function recAttrs(rec: Rec, level: number, onEnemy: boolean, out: Attrs, prefix = ''): void {
  const bag = new Bag();
  extractStats(rec, level, SRC, bag);
  bagAttrs(bag, onEnemy, out, prefix);
  for (const e of debuffEffects(rec, level, onEnemy)) {
    if (!e.reduction) continue;
    for (const t of e.types) put(out, `${prefix}rr:${e.reduction}:${t}`, e.value);
    put(out, `${prefix}rr:${e.reduction}:any`, e.value);
  }
}

/** Attributes of a skill at a level: the skill, its buff or pet ability, and its bonuses to pets. */
export function skillAttrs(db: GameDB, rec: Rec, level: number, out: Attrs, hitsEnemy = false): void {
  const buff = db.get(str(rec.buffSkillName));
  const petSkill = db.get(str(rec.petSkillName));
  const petBuff = !buff && petSkill ? db.get(str(petSkill.buffSkillName)) : undefined;
  const onEnemy = hitsEnemy || targetsEnemy(rec) || targetsEnemy(buff ?? petSkill);
  for (const r of !buff && petSkill ? [petSkill, petBuff] : [rec, buff]) {
    if (!r) continue;
    recAttrs(r, level, onEnemy, out);
    for (const f of Object.keys(SKILL_FIELDS)) put(out, 'skill:' + f, num(r[f], level));
  }
  // a skill that works through a pet ability still has its own recharge and cost
  if (!buff && petSkill) for (const f of Object.keys(SKILL_FIELDS)) put(out, 'skill:' + f, num(rec[f], level));
  const seen = new Set<string>();
  for (const r of [rec, buff ?? petSkill, petBuff]) {
    const name = r ? str(r.petBonusName).toLowerCase() : '';
    const pb = name && !seen.has(name) ? db.get(name) : undefined;
    seen.add(name);
    if (pb) recAttrs(pb, level, false, out, 'pet:');
  }
}

interface SetInfo {
  name: string;
  record: string;
  members: SetMember[];
  pieces: number;
  lines: string[];
  attrs: Attrs;
}

/** A set's bonuses: each line with the number of pieces that first gives it, and the attributes of the full set. */
function setInfo(db: GameDB, path: string, cache: Map<string, SetInfo | undefined>): SetInfo | undefined {
  const key = path.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  const rec = db.get(path);
  const name = db.tag(rec?.setName);
  let info: SetInfo | undefined;
  if (rec && name) {
    const pieces = Array.isArray(rec.setMembers) ? rec.setMembers.length : rec.setMembers ? 1 : 0;
    const lines: string[] = [];
    let before = new Set<string>();
    for (let c = 1; c <= pieces; c++) {
      const { lines: own, petLines } = skillLines(db, rec, c, SRC);
      const now = [...own, ...petLines.map((l) => `Pets: ${l}`)];
      for (let i = 1; i <= 6; i++) {
        const l = num(rec['augmentSkillLevel' + i], c);
        if (str(rec['augmentSkillName' + i]) && l) now.push(`+${l} to ${skillName(db, str(rec['augmentSkillName' + i]))}`);
        const ml = num(rec['augmentMasteryLevel' + i], c);
        if (str(rec['augmentMasteryName' + i]) && ml) now.push(`+${ml} to all skills in ${skillName(db, str(rec['augmentMasteryName' + i]))}`);
      }
      const all = num(rec.augmentAllLevel, c);
      if (all) now.push(`+${all} to all skills`);
      const skill = grantedSkill(db, rec, c);
      if (skill) now.push(`Grants skill: ${skill.name} (level ${skill.level})${skill.trigger ? `, ${skill.trigger}` : ''}`, ...skill.lines.map((l) => `${skill.name}: ${l}`), ...skill.petLines.map((l) => `${skill.name}: Pets: ${l}`));
      for (const l of now) if (!before.has(l)) lines.push(`(${c}) ${l}`);
      before = new Set(now);
    }
    const attrs: Attrs = {};
    recAttrs(rec, pieces, false, attrs);
    const pb = db.get(str(rec.petBonusName));
    if (pb) recAttrs(pb, pieces, false, attrs, 'pet:');
    const skill = grantedSkill(db, rec, pieces);
    const sr = skill && db.get(skill.record);
    if (skill && sr) {
      put(attrs, 'has:skill', 1);
      skillAttrs(db, sr, skill.level, attrs);
    }
    info = { name, pieces, lines, attrs, record: (rec._path as string | undefined) ?? path, members: setMembers(db, path) };
  }
  cache.set(key, info);
  return info;
}

function entry(db: GameDB, path: string, rec: Rec, type: ItemType, subtype: string, sets: Map<string, SetInfo | undefined>): ItemEntry | undefined {
  const affix = type === 'prefix' || type === 'suffix';
  const name = affix
    ? db.tag(rec.lootRandomizerName)
    : [db.tag(rec.itemQualityTag), db.tag(rec.itemStyleTag), db.tag(rec.itemNameTag) || db.tag(rec.description)].filter(Boolean).join(' ');
  if (!name || /^tag/i.test(name)) return undefined;
  const item: Attrs = {};
  const bag = new Bag();
  extractStats(rec, 1, SRC, bag);
  const pet = new Bag();
  const pb = db.get(str(rec.petBonusName));
  if (pb) extractStats(pb, 1, SRC, pet);
  recAttrs(rec, 1, false, item);
  if (pb) recAttrs(pb, 1, false, item, 'pet:');
  const lines = bagLines(bag);

  // bonuses against kinds of enemy
  const races = ([] as unknown[]).concat(rec.racialBonusRace ?? []).map(String).filter(Boolean);
  for (const race of races) {
    const kind = db.tag('tag' + race);
    const who = kind && kind !== 'tag' + race ? kind : race;
    const dmg = num(rec.racialBonusPercentDamage);
    const flat = num(rec.racialBonusAbsoluteDamage);
    const def = num(rec.racialBonusPercentDefense);
    if (dmg) (put(item, `race:damage:${who}`, dmg), lines.push(`+${dmg}% Damage to ${who}`));
    if (flat) (put(item, `race:flat:${who}`, flat), lines.push(`+${flat} Damage to ${who}`));
    if (def) (put(item, `race:defense:${who}`, def), lines.push(`${def}% Less Damage from ${who}`));
  }

  const sb: SkillBonuses = { skills: [], masteries: [], all: [] };
  extractSkillBonuses(rec, SRC, sb);
  const skills = [...sb.skills.map((s) => `+${s.levels} to ${skillName(db, s.skill)}`), ...sb.masteries.map((s) => `+${s.levels} to all skills in ${skillName(db, s.mastery)}`), ...sb.all.map((s) => `+${s.levels} to all skills`)];
  const skillRefs: SkillRef[] = [
    ...sb.skills.map((s) => ({ skill: s.skill.toLowerCase(), cls: classOfSkill(db, s.skill), levels: s.levels })),
    ...sb.masteries.map((s) => ({ cls: skillName(db, s.mastery), levels: s.levels })),
    ...sb.all.map((s) => ({ all: true, levels: s.levels })),
  ];
  const skillLevels: Record<string, number> = {};
  const give = (to: string, levels: number) => (skillLevels[to] = (skillLevels[to] ?? 0) + levels);
  // "any skill in a class": the most levels the item gives to one skill of the class. Bonuses to the
  // same skill add up, and so does a bonus to all of the class's skills. A bonus to all skills of every
  // class is left out: it says nothing about this class, and "All skills" is there to ask for it.
  const perSkill = new Map<string, { cls: string; levels: number }>();
  const wide = new Map<string, number>();
  for (const b of sb.skills) {
    give(skillName(db, b.skill), b.levels);
    const cls = classOfSkill(db, b.skill);
    const k = b.skill.toLowerCase();
    if (cls) perSkill.set(k, { cls, levels: (perSkill.get(k)?.levels ?? 0) + b.levels });
  }
  for (const b of sb.masteries) {
    const cls = skillName(db, b.mastery);
    give(`${ALL_SKILLS} in ${cls}`, b.levels);
    wide.set(cls, (wide.get(cls) ?? 0) + b.levels);
  }
  for (const [cls, levels] of wide) skillLevels[ANY_SKILL_IN + cls] = levels;
  for (const { cls, levels } of perSkill.values()) skillLevels[ANY_SKILL_IN + cls] = Math.max(skillLevels[ANY_SKILL_IN + cls] ?? 0, levels + (wide.get(cls) ?? 0));
  for (const b of sb.all) give(ALL_SKILLS, b.levels);

  // the skill it grants
  const grants = rec.itemSkillName ? skillName(db, str(rec.itemSkillName)) : undefined;
  const skill = grantedSkill(db, rec, 1);
  const skillRec = skill && db.get(skill.record);
  const ofSkill: Attrs = {};
  if (skill && skillRec) skillAttrs(db, skillRec, skill.level, ofSkill);

  // what it changes about the character's skills
  const modifiers: ItemEntry['modifiers'] = [];
  const ofMods: Attrs = {};
  for (let i = 1; i <= 6; i++) {
    const target = db.get(str(rec['modifiedSkillName' + i]));
    const mod = db.get(str(rec['modifierSkillName' + i]));
    if (!target || !mod) continue;
    const { lines: own, petLines } = skillLines(db, mod, 1, SRC);
    // a lowered resistance on a skill that places something (a mine, a seal, a wind devil) is what that thing does to enemies
    const onEnemy = targetsEnemy(target) || targetsEnemy(db.get(str(target.buffSkillName))) || /SpawnPet/.test(str(target.Class) || target._class || '');
    // once for this modifier alone, once among all the item's modifiers
    const alone: Attrs = {};
    skillAttrs(db, mod, 1, alone, onEnemy);
    modifiers.push({ skill: skillName(db, str(rec['modifiedSkillName' + i])), record: str(rec['modifiedSkillName' + i]).toLowerCase(), mastery: classOfSkill(db, str(rec['modifiedSkillName' + i])), lines: [...own, ...petLines.map((l) => `Pets: ${l}`)], attrs: Object.keys(alone).length ? alone : undefined });
    skillAttrs(db, mod, 1, ofMods, onEnemy);
  }

  const set = rec.itemSetName ? setInfo(db, str(rec.itemSetName), sets) : undefined;
  if (!Object.keys(item).length && !skills.length && !grants && !modifiers.length && !set) return undefined;
  if (grants) item['has:skill'] = 1;
  if (modifiers.length) item['has:modifier'] = modifiers.length;
  if (set) item['has:set'] = 1;
  if (skills.length) item['has:skillbonus'] = 1;
  // its own conversions, its pets', its granted skill's and its modifiers'; not the set's
  if ([item, ofSkill, ofMods].some((a) => Object.keys(a).some((k) => k.includes('conv:')))) item['has:conversion'] = 1;

  const attrs: ItemEntry['attrs'] = { item };
  if (Object.keys(ofSkill).length) attrs.skill = ofSkill;
  if (Object.keys(ofMods).length) attrs.mod = ofMods;
  if (set && Object.keys(set.attrs).length) attrs.set = set.attrs;

  const petLines = bagLines(pet);
  const armor = str(rec.armorClassification) || undefined;
  const source = str(rec.factionSource);
  const factionTag = source ? db.tag('tagFaction' + source) : '';
  const faction = source ? (factionTag && factionTag !== 'tagFaction' + source ? factionTag : source) : undefined;
  // a component or augment: what the game marks it for; a prefix or suffix: what the loot tables put it on
  const fits = type === 'component' || type === 'augment' ? FITS.filter((f) => num(rec[f]) > 0) : affix ? (affixKinds(db).get(path.toLowerCase()) ?? []) : [];
  const note = cleanText(db.tag(rec.itemText)) || undefined;
  const rarity = affix ? (path.includes('/b_') || /\/b[a-z]?\d/.test(path.split('/').pop()!) ? 'Rare' : 'Magical') : str(rec.itemClassification) || 'Common';
  const text = [
    name,
    set?.name,
    `${type} ${subtype}`,
    rarity,
    armor && `${armor} armor`,
    faction && `faction: ${faction}`,
    fits.length ? `fits: ${fits.map(fitLabel).join(', ')}` : '',
    note,
    ...lines,
    ...petLines.map((l) => `pets: ${l}`),
    ...skills,
    ...(skill ? [`grants skill: ${skill.name}`, skill.trigger, skill.description, ...skill.lines.map((l) => `${skill.name}: ${l}`), ...skill.petLines.map((l) => `${skill.name}: pets: ${l}`)] : grants ? [`grants skill: ${grants}`] : []),
    ...modifiers.flatMap((m) => (m.lines.length ? m.lines.map((l) => `${m.skill}: ${l}`) : [m.skill])),
    ...(set?.lines ?? []).map((l) => `set: ${l}`),
  ]
    .filter((l): l is string => !!l)
    .map((l) => l.toLowerCase());
  return {
    record: path,
    name,
    type,
    subtype,
    rarity,
    level: num(rec.levelRequirement) || num(rec.itemLevel),
    set: set?.name,
    armor,
    faction,
    fits: fits.length ? fits : undefined,
    fitsAs: fitOfClass(str(rec.Class) || rec._class || ''),
    note,
    bitmap: str(rec.bitmap) || str(rec.artifactBitmap) || str(rec.relicBitmap) || undefined,
    attrs,
    skills,
    skillRefs,
    skillLevels,
    grants,
    skill,
    modifiers,
    setBonus: set && set.lines.length ? { pieces: set.pieces, lines: set.lines, record: set.record, members: set.members } : undefined,
    lines,
    petLines,
    text,
  };
}

/** Every equippable item, component, augment, relic and affix in the game database. */
/** The larger of two values that are there; below zero, the lower. */
const larger = (a: number, b: number) => (!a ? b : !b ? a : a > 0 || b > 0 ? Math.max(a, b) : Math.min(a, b));

/**
 * Attributes that stand for several: resistance reduction of whichever kind (`rr:any:<type>`), and
 * everything some item gives to pets as "to the character or to pets" (`either:<id>`), which an item
 * has when it gives the one or the other.
 */
function grouped(index: ItemEntry[]): void {
  const bags = new Set<Attrs>();
  for (const e of index) {
    for (const s of SCOPES) if (e.attrs[s]) bags.add(e.attrs[s]!);
    for (const m of e.modifiers) if (m.attrs) bags.add(m.attrs);
  }
  groupAttrs(bags);
}

/** The same for any collection of attributes (each one once): what "pets get somewhere" is taken from the collection itself. */
export function groupAttrs(bags: Iterable<Attrs>): void {
  for (const bag of bags)
    for (const [k, v] of Object.entries(bag)) {
      const m = k.match(/^((?:pet:)?rr:)(?:stack|flat|percent):(\w+)$/);
      if (m) bag[`${m[1]}any:${m[2]}`] = larger(bag[`${m[1]}any:${m[2]}`] ?? 0, v);
    }
  // what pets get from some item, somewhere
  const forPets = new Set<string>();
  for (const bag of bags) for (const k of Object.keys(bag)) if (k.startsWith('pet:')) forPets.add(k.slice(4));
  for (const bag of bags)
    for (const id of forPets) {
      const v = larger(Object.hasOwn(bag, id) ? bag[id] : 0, Object.hasOwn(bag, 'pet:' + id) ? bag['pet:' + id] : 0);
      if (v) bag['either:' + id] = v;
    }
}

export function buildItemIndex(db: GameDB): ItemEntry[] {
  const out: ItemEntry[] = [];
  const sets = new Map<string, SetInfo | undefined>();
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
    const e = entry(db, path, rec, type, subtype, sets);
    if (e) out.push(e);
  }
  grouped(out);
  const from = itemSources(db);
  const stock = factionStock(db);
  const awaken = awakenings(db);
  for (const e of out) {
    if (e.type === 'prefix' || e.type === 'suffix') continue;
    e.awakens = awaken.of(e.record);
    e.awakenedFrom = awaken.from(e.record);
    if (e.awakens) e.text.push(awakenLine(e.awakens).toLowerCase());
    if (e.awakenedFrom) e.text.push(awakenedFromLine(e.awakenedFrom).toLowerCase());
    const s = from(e.record);
    const offers = stock.of(e.record);
    if (offers.length) e.factions = offers;
    const kinds: SourceKind[] = [...s.kinds, ...(e.faction || offers.length ? (['faction'] as const) : [])];
    e.sources = kinds.length ? kinds : ['none'];
    e.sourceLines = [...offers.map(offerLine), ...s.lines];
    e.text.push(...e.sourceLines.map((l) => l.toLowerCase()));
  }
  return out;
}

/** "Faction: Rovers sells it at Honored". */
export const offerLine = (o: FactionOffer) => `Faction: ${o.name} sells ${o.blueprint ? 'the blueprint' : 'it'}${o.standing ? ` at ${standingName(o.standing)}` : ''}`;

export interface AttrFilter {
  /** An attribute id, as listed by `attrOptions`. */
  id: string;
  /** Look only here; otherwise anywhere on the item. */
  where?: Scope;
  /**
   * Only on a modifier the item gives to one of these skills: names from `skillOptions`, a skill or
   * "Any skill in <class>". Any one is enough. With it, nothing but skill modifiers is looked at.
   */
  on?: string[];
  min?: number;
  max?: number;
  /** The item must not have it (within the range, when one is given). The same as mode `not`. */
  not?: boolean;
  /** How this filter counts; `and` when not given. */
  mode?: FilterMode;
}

/** The class skills a character has points in. */
export interface Pointed {
  /** Their records, lower case. */
  skills: string[];
  /** How many of them each class has, by the class's name. */
  classes: Record<string, number>;
}

/**
 * The levels an item adds to the skills a character has points in, summed over those skills:
 * a bonus to one of them counts once, a bonus to all skills of a class once for each of them in
 * the class, and a bonus to all skills once for every one of them.
 */
export function pointedLevels(e: ItemEntry, p: Pointed, has: Set<string> = new Set(p.skills)): number {
  let n = 0;
  for (const r of e.skillRefs) {
    const levels = r.levels ?? 0;
    if (r.all) n += levels * has.size;
    else if (r.skill) n += has.has(r.skill) ? levels : 0;
    else if (r.cls && Object.hasOwn(p.classes, r.cls)) n += levels * p.classes[r.cls];
  }
  return n;
}

export interface SkillFilter {
  /** A name from `skillOptions`, or `ANY_POINTED`. */
  name: string;
  /** Fewest levels given. */
  min?: number;
  /** Count items that give levels to the skill (the default), that modify it, or either. */
  how?: 'levels' | 'modifier' | 'either';
  /** How this filter counts; `and` when not given. */
  mode?: FilterMode;
}

export interface ItemQuery {
  /** Search terms, see `parseTerms`. */
  text?: string;
  types?: string[];
  /** Only these records (any case). */
  records?: string[];
  /** Kinds of equipment (see `FITS`): only the components and augments that can go on one of them, and the prefixes and suffixes that drop on one of them. A component or augment marked for nothing passes; an affix no loot table gives does not. */
  fits?: string[];
  rarities?: string[];
  /** Ways of coming by the item (see `SOURCE_KINDS`); any one is enough. */
  sources?: string[];
  /** Faction ids (see `factionStock`); the item must be sold, or its blueprint, by one of them. */
  factions?: string[];
  /** Standing with each faction, by id (see `renown`): only what a faction sells at a standing the character has reached. */
  standing?: Record<string, number>;
  /** Only what the player's characters hold: worn, in a bag or a stash, or on an item that is (an affix, a component, an augment). */
  owned?: boolean;
  /** Only what a save has ever held, as far as the item record goes back: what is owned now, and what was since sold, used or lost. */
  seen?: boolean;
  /** `can`: items that can be awakened into a better version; `made`: the awakened versions. Any one is enough. */
  awakening?: string[];
  minLevel?: number;
  maxLevel?: number;
  /** Attributes the item must have; all of them, or any one with `anyAttr`. Excluded ones always apply. */
  attrs?: AttrFilter[];
  anyAttr?: boolean;
  /** Skills the item must help; all of them, or any one with `anySkill`. */
  skills?: SkillFilter[];
  anySkill?: boolean;
  /** The skills the open character has points in: what `ANY_POINTED` and the order `pointed` go by. */
  pointed?: Pointed;
  /**
   * Order of the results, highest first (names Z to A) unless `asc`. Without it: by the first attribute asked for, else by skill levels, else by level.
   * `skills`: the levels added to the skills asked for, all together, with what a bonus to all skills (of the class, or of every class) adds to each.
   * `pointed`: the levels added to the skills the character has points in, all together.
   */
  sort?: { by: 'level' | 'name' | 'attr' | 'skills' | 'pointed'; id?: string; where?: Scope; on?: string[]; asc?: boolean };
  limit?: number;
}

/** Check a query that arrived as JSON; returns what is wrong with it, if anything. */
export function queryProblem(q: unknown): string | undefined {
  if (!q || typeof q !== 'object' || Array.isArray(q)) return 'query must be an object';
  const o = q as Record<string, unknown>;
  const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === 'string');
  const number = (v: unknown) => v === undefined || v === null || (typeof v === 'number' && Number.isFinite(v));
  const flag = (v: unknown) => v === undefined || typeof v === 'boolean';
  const mode = (v: unknown) => v === undefined || (FILTER_MODES as readonly unknown[]).includes(v);
  const scope = (v: unknown) => v === undefined || (SCOPES as readonly unknown[]).includes(v);
  if (o.text !== undefined && typeof o.text !== 'string') return 'text must be a string';
  if (o.types !== undefined && !strings(o.types)) return 'types must be a list of strings';
  if (o.records !== undefined && !strings(o.records)) return 'records must be a list of strings';
  if (o.fits !== undefined && !strings(o.fits)) return 'fits must be a list of strings';
  if (o.rarities !== undefined && !strings(o.rarities)) return 'rarities must be a list of strings';
  if (o.sources !== undefined && !strings(o.sources)) return 'sources must be a list of strings';
  if (o.factions !== undefined && !strings(o.factions)) return 'factions must be a list of strings';
  if (o.awakening !== undefined && !strings(o.awakening)) return 'awakening must be a list of strings';
  if (o.standing !== undefined && !(o.standing && typeof o.standing === 'object' && !Array.isArray(o.standing) && Object.values(o.standing).every((v) => typeof v === 'number' && Number.isFinite(v)))) return 'standing must be { faction id: standing number }';
  if (!number(o.minLevel) || !number(o.maxLevel) || !number(o.limit)) return 'minLevel, maxLevel and limit must be numbers';
  if (o.attrs !== undefined && !(Array.isArray(o.attrs) && o.attrs.every((s) => s && typeof s === 'object' && typeof s.id === 'string' && number(s.min) && number(s.max) && flag(s.not) && scope(s.where) && (s.on === undefined || strings(s.on)) && mode(s.mode)))) return 'attrs must be a list of { id, where?, on?, min?, max?, not?, mode? }';
  if (o.skills !== undefined && !(Array.isArray(o.skills) && o.skills.every((s) => s && typeof s === 'object' && typeof s.name === 'string' && number(s.min) && (s.how === undefined || ['levels', 'modifier', 'either'].includes(s.how)) && mode(s.mode)))) return 'skills must be a list of { name, min?, how?, mode? }';
  const p = o.pointed as { skills?: unknown; classes?: unknown } | undefined;
  if (p !== undefined && !(p && typeof p === 'object' && strings(p.skills) && p.classes && typeof p.classes === 'object' && !Array.isArray(p.classes) && Object.values(p.classes).every((v) => typeof v === 'number' && Number.isFinite(v)))) return 'pointed must be { skills: [record], classes: { class name: how many } }';
  if (!flag(o.anySkill) || !flag(o.anyAttr) || !flag(o.owned) || !flag(o.seen)) return 'anySkill, anyAttr, owned and seen must be true or false';
  if (o.sort !== undefined) {
    const s = o.sort as { by?: unknown; id?: unknown; where?: unknown; on?: unknown; asc?: unknown };
    if (!s || typeof s !== 'object' || !['level', 'name', 'attr', 'skills', 'pointed'].includes(s.by as string) || (s.id !== undefined && typeof s.id !== 'string') || (s.by === 'attr' && typeof s.id !== 'string') || !scope(s.where) || (s.on !== undefined && !strings(s.on)) || !flag(s.asc)) return 'sort must be { by: level | name | attr | skills | pointed, id?, where?, on?, asc? }';
  }
  return undefined;
}

/** Levels an item gives to a skill by name; only its own entries count, not what every object has. */
const given = (e: ItemEntry, name: string) => (Object.hasOwn(e.skillLevels, name) ? e.skillLevels[name] : 0);

/** `owned`: the records the player's characters hold, lower case; `seen`: those a save has ever held. Without them nothing counts as owned or seen. */
export function searchItems(index: ItemEntry[], q: ItemQuery, owned?: { has(record: string): boolean }, seen?: { has(record: string): boolean }): { total: number; items: ItemEntry[] } {
  const terms = parseTerms(q.text ?? '');
  const modeOf = (f: { mode?: FilterMode; not?: boolean }): FilterMode => f.mode ?? (f.not ? 'not' : 'and');
  const wanted = (q.attrs ?? []).filter((f) => modeOf(f) !== 'not');
  const has = (e: ItemEntry, f: AttrFilter) => {
    const v = attrFor(e, f.id, f.where, f.on).value;
    return v !== 0 && (f.min == null || v >= f.min) && (f.max == null || v <= f.max);
  };
  const pointed = q.pointed ?? { skills: [], classes: {} };
  const hasPoints = new Set(pointed.skills.map((r) => r.toLowerCase()));
  const toPointed = (e: ItemEntry) => pointedLevels(e, pointed, hasPoints);
  const helps = (e: ItemEntry, s: SkillFilter) => {
    const levels = (s.name === ANY_POINTED ? toPointed(e) : given(e, s.name)) >= Math.max(s.min ?? 0, Number.MIN_VALUE);
    const modifies = s.name === ANY_POINTED ? e.modifiers.some((m) => !!m.record && hasPoints.has(m.record)) : s.name.startsWith(ANY_SKILL_IN) ? e.modifiers.some((m) => m.mastery === s.name.slice(ANY_SKILL_IN.length)) : e.modifiers.some((m) => m.skill === s.name);
    return s.how === 'modifier' ? modifies : s.how === 'either' ? levels || modifies : levels;
  };
  type Test = (e: ItemEntry) => boolean;
  const must: Test[] = [];
  const either: Test[] = [];
  const never: Test[] = [];
  const anyAttrs: Test[] = [];
  const anySkills: Test[] = [];
  for (const f of q.attrs ?? []) {
    const t: Test = (e) => has(e, f);
    const m = modeOf(f);
    (m === 'not' ? never : m === 'or' ? either : f.mode === undefined && q.anyAttr ? anyAttrs : must).push(t);
  }
  for (const s of q.skills ?? []) {
    const t: Test = (e) => helps(e, s);
    const m = modeOf(s);
    (m === 'not' ? never : m === 'or' ? either : s.mode === undefined && q.anySkill ? anySkills : must).push(t);
  }
  const records = q.records && new Set(q.records.map((r) => r.toLowerCase()));
  const hits = index.filter((e) => {
    if (q.types?.length && !q.types.includes(e.type)) return false;
    if (records && !records.has(e.record.toLowerCase())) return false;
    // a component or augment the game marks for nothing is not held back
    if (q.fits?.length && !((e.type === 'component' || e.type === 'augment') && (!e.fits || e.fits.some((f) => q.fits!.includes(f)))) && !((e.type === 'prefix' || e.type === 'suffix') && e.fits?.some((f) => q.fits!.includes(f)))) return false;
    if (q.rarities?.length && !q.rarities.includes(e.rarity)) return false;
    if (q.sources?.length && !(e.sources ?? []).some((k) => q.sources!.includes(k))) return false;
    if (q.factions?.length && !(e.factions ?? []).some((o) => q.factions!.includes(o.faction))) return false;
    // a standing the game data does not give counts as Friendly, the least any quartermaster asks
    if (q.standing && !(e.factions ?? []).some((o) => (!q.factions?.length || q.factions.includes(o.faction)) && Object.hasOwn(q.standing!, o.faction) && q.standing![o.faction] >= (o.standing || 5))) return false;
    if (q.awakening?.length && !((q.awakening.includes('can') && e.awakens) || (q.awakening.includes('made') && e.awakenedFrom))) return false;
    if (q.owned && !owned?.has(e.record.toLowerCase())) return false;
    if (q.seen && !seen?.has(e.record.toLowerCase()) && !owned?.has(e.record.toLowerCase())) return false;
    if (q.minLevel != null && e.level < q.minLevel) return false;
    if (q.maxLevel != null && e.level > q.maxLevel) return false;
    if (must.some((t) => !t(e)) || never.some((t) => t(e))) return false;
    // at least one of the `or` filters, attributes and skills together
    if (either.length && !either.some((t) => t(e))) return false;
    // the older switches: any one of the attributes, any one of the skills
    if (anyAttrs.length && !anyAttrs.some((t) => t(e))) return false;
    if (anySkills.length && !anySkills.some((t) => t(e))) return false;
    return matchTerms(e.text, terms);
  });
  // the most levels of the skills asked for
  const asked = [...new Set((q.skills ?? []).filter((s) => modeOf(s) !== 'not').map((s) => s.name))];
  // with what reaches a skill from wider bonuses: to all skills of its class, and to all skills
  const classOf = asked.some((n) => n !== ANY_POINTED && !n.startsWith(ALL_SKILLS) && !n.startsWith(ANY_SKILL_IN)) ? skillClasses(index) : undefined;
  const total = (e: ItemEntry, name: string) => {
    if (name === ANY_POINTED) return toPointed(e);
    if (name === ALL_SKILLS || name.startsWith(ANY_SKILL_IN)) return given(e, name);
    if (name.startsWith(ALL_SKILLS)) return given(e, name) + given(e, ALL_SKILLS);
    const cls = classOf?.get(name);
    return given(e, name) + (cls ? given(e, `${ALL_SKILLS} in ${cls}`) : 0) + given(e, ALL_SKILLS);
  };
  const levels = (e: ItemEntry) => asked.reduce((a, name) => a + total(e, name), 0);
  const sort = q.sort ?? (wanted.length ? { by: 'attr' as const, id: wanted[0].id, where: wanted[0].where, on: wanted[0].on } : asked.length ? { by: 'skills' as const } : { by: 'level' as const });
  const dir = sort.asc ? -1 : 1;
  const key = (e: ItemEntry) => (sort.by === 'attr' ? attrFor(e, sort.id ?? '', sort.where, sort.on).value : sort.by === 'skills' ? levels(e) : sort.by === 'pointed' ? toPointed(e) : sort.by === 'level' ? e.level : 0);
  hits.sort((a, b) => (sort.by === 'name' ? -dir * a.name.localeCompare(b.name) : dir * (key(b) - key(a))) || b.level - a.level || a.name.localeCompare(b.name));
  return { total: hits.length, items: hits.slice(0, q.limit ?? 200) };
}

const classesOfIndex = new WeakMap<ItemEntry[], Map<string, string>>();
/** The class of each class skill some item gives levels to, by the skill's name. */
function skillClasses(index: ItemEntry[]): Map<string, string> {
  let m = classesOfIndex.get(index);
  if (!m) {
    m = new Map();
    for (const e of index) e.skillRefs.forEach((r, i) => r.skill && r.cls && m!.set(e.skills[i].replace(/^\+\d+ to /, ''), r.cls));
    classesOfIndex.set(index, m);
  }
  return m;
}

export interface SkillOption {
  name: string;
  /** Items that give it levels. */
  count: number;
  /** Items that modify it. */
  modified: number;
  /** A whole mastery, or all skills. */
  wide: boolean;
}

/** Everything some item gives skill levels to or modifies, for the filter picker: single skills by name, then whole masteries and all skills. */
export function skillOptions(index: ItemEntry[]): SkillOption[] {
  const count = new Map<string, { count: number; modified: number }>();
  const at = (k: string) => count.get(k) ?? (count.set(k, { count: 0, modified: 0 }), count.get(k)!);
  for (const e of index) {
    for (const k of Object.keys(e.skillLevels)) at(k).count++;
    for (const k of new Set(e.modifiers.flatMap((m) => (m.mastery ? [m.skill, ANY_SKILL_IN + m.mastery] : [m.skill])))) at(k).modified++;
  }
  return [...count].map(([name, n]) => ({ name, ...n, wide: name.startsWith(ALL_SKILLS) || name.startsWith(ANY_SKILL_IN) })).sort((a, b) => Number(a.wide) - Number(b.wide) || a.name.localeCompare(b.name));
}

export interface AttrOption {
  id: string;
  label: string;
  group: string;
  /** Items that have it anywhere. */
  count: number;
  /** Items that have it in each place. */
  where: Partial<Record<Scope, number>>;
}

/** Every attribute that appears on some item, for the filter picker, in the order of the groups. */
export function attrOptions(index: ItemEntry[]): AttrOption[] {
  const by = new Map<string, AttrOption>();
  for (const e of index) {
    const seen = new Set<string>();
    for (const s of SCOPES)
      for (const id of Object.keys(e.attrs[s] ?? {})) {
        let o = by.get(id);
        if (!o) by.set(id, (o = { id, label: attrLabel(id), group: attrGroup(id), count: 0, where: {} }));
        o.where[s] = (o.where[s] ?? 0) + 1;
        if (!seen.has(id)) o.count++;
        seen.add(id);
      }
  }
  const order = (g: string) => (GROUPS as readonly string[]).indexOf(g);
  return [...by.values()].sort((a, b) => order(a.group) - order(b.group) || a.label.localeCompare(b.label, undefined, { numeric: true }));
}
