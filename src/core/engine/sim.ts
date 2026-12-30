import type { Rec } from '../arz.ts';
import { at, cleanText, num, str, type GameDB } from '../gamedb.ts';
import { awakenedFromLine, awakenings, awakenLine } from '../awaken.ts';
import { Bag } from './bag.ts';
import { evalEquation, extractSkillBonuses, extractStats, fmt, type SkillBonuses } from './collect.ts';
import { runDamage, type DamageResult, type Vec } from './damage.ts';
import { keyLabel } from './labels.ts';
import { skillTotals, type SkillTotals } from './skilltotals.ts';
import { debuffEffects, debuffTiming, summarizeDebuffs, targetsEnemy, type DebuffSource, type DebuffSummary } from './debuffs.ts';
import type { Build, Contribution, Conversion, ItemRef, Slot, Source } from './types.ts';
import { DAMAGE_TYPES, DOT_TYPES, ELEMENTAL, SLOTS, TYPE_LABEL } from './types.ts';

// ---------- result types ----------

export interface StatValue {
  key: string;
  label: string;
  unit: string;
  value: number;
  parts: Contribution[];
  note?: string;
}

export interface ResistView {
  type: string;
  label: string;
  /** Sum of all sources including the difficulty penalty. */
  total: number;
  cap: number;
  effective: number;
  parts: Contribution[];
  capParts: Contribution[];
}

export interface ItemPartView {
  role: string;
  record: string;
  name: string;
  lines: string[];
  /** The skill this part grants, if any. */
  skill?: GrantedSkill;
}

export interface ItemView {
  slot: Slot;
  name: string;
  rarity: string;
  level: number;
  itemClass: string;
  set?: string;
  /** Inventory picture (a resource path for /api/tex). */
  bitmap?: string;
  /** "Can be awakened into ..." with what it takes, or "Awakened version of ..." (see `awakenings`). */
  awakening?: string;
  parts: ItemPartView[];
}

export interface AttackView {
  name: string;
  record?: string;
  level?: number;
  weaponPct: number;
  cooldown?: number;
  notes: string[];
  damage: DamageResult;
}

/** One row of the damage summary: the weapon attack or a skill that deals damage. */
export interface AttackRow {
  key: string;
  name: string;
  /** Where it comes from: "Weapons", a mastery, "Granted by items" or "Devotion". */
  group: string;
  level?: number;
  weaponPct: number;
  cooldown?: number;
  /** Average direct damage of one hit after conversion, before % bonuses. */
  base: number;
  /** Average direct damage of one hit after % bonuses. */
  total: number;
  /** Effective % bonus on the hit and its damage over time together. */
  bonusPct: number;
  /** Damage over time per second, before and after % bonuses. */
  dotBase: number;
  dotTotal: number;
  /** Uses per second and what that figure is based on; undefined when there is no sensible rate. */
  rate?: number;
  rateNote?: string;
  /** The rate and damage per second are upper bounds: the attack is a proc that fires by chance. */
  ceiling?: boolean;
  /** Sustained damage per second at that rate, hits plus damage over time. */
  dps?: number;
  attack: AttackView;
}

export interface UseRate {
  perSecond: number;
  note: string;
  /** The rate is an upper bound (a proc that also has to trigger). */
  ceiling?: boolean;
}

/** A skill an item grants, with what it does at the granted level. */
export interface GrantedSkill {
  record: string;
  name: string;
  level: number;
  /** When it fires, for skills the item casts by itself. */
  trigger?: string;
  description: string;
  lines: string[];
  petLines: string[];
}

/** Summary numbers of an attack from its damage lines. */
export function attackRow(key: string, group: string, attack: AttackView, use?: UseRate): AttackRow {
  let base = 0;
  let dotBase = 0;
  for (const l of attack.damage.lines) {
    const avg = (l.min + l.max) / 2;
    if (l.type.startsWith('Slow')) dotBase += avg;
    else base += avg;
  }
  const total = (attack.damage.totalMin + attack.damage.totalMax) / 2;
  const dotTotal = attack.damage.dotPerSecond;
  const before = base + dotBase;
  const row: AttackRow = { key, name: attack.name, group, level: attack.level, weaponPct: attack.weaponPct, cooldown: attack.cooldown, base, total, bonusPct: before > 0 ? ((total + dotTotal) / before - 1) * 100 : 0, dotBase, dotTotal, attack };
  if (use && use.perSecond > 0) {
    row.rate = use.perSecond;
    row.rateNote = use.note;
    if (use.ceiling) row.ceiling = true;
    // damage over time is refreshed, not stacked: it only runs all the time when the attack comes at least every 3 seconds
    row.dps = total * use.perSecond + dotTotal * Math.min(1, 3 * use.perSecond);
  }
  return row;
}

export interface SkillView {
  record: string;
  name: string;
  cls: string;
  group: string;
  base: number;
  level: number;
  cap: number;
  levelParts: Contribution[];
  /** Whether the skill's stats are applied to the character. */
  applied: boolean;
  /** Can be switched on/off in the build's toggles. */
  toggleable: boolean;
  boundProc?: string;
  /** For a celestial power: the record and name of the skill it is bound to. Unset means it is not bound and never fires. */
  power?: { boundTo?: string; boundToName?: string };
  /** A celestial power can be bound to this skill. */
  bindable: boolean;
  parent?: string;
  /** For a modifier: the record of the skill it changes. */
  parentRecord?: string;
  lines: string[];
  petLines: string[];
  attack?: AttackView;
  /** For a skill that is not a modifier: its numbers with every modifier counted in. */
  totals?: SkillTotals;
}

export interface PetVariant {
  record: string;
  name: string;
  /** Share of spawns that are this variant (0..1). */
  share: number;
  level: number;
  stats: StatValue[];
  resistances: { type: string; label: string; value: number; parts: Contribution[] }[];
  attacks: AttackView[];
  /** Rough sustained damage per second: basic attacks plus special attacks on their delay. */
  dpsEstimate: number;
  /** The same estimate split by damage type: before and after % bonuses, per second. */
  damage: PetDamageType[];
  /** Attack speed in % (100 is the pet's base rate). */
  attackSpeed: number;
  /** Attacks this pet makes per second: its basic swings plus each ability on its recharge. */
  attacksPerSecond: number;
  passives: { name: string; level: number; lines: string[] }[];
  /** What this pet's abilities put on enemies. */
  debuffs: DebuffSource[];
  /** Every damage conversion that applies to this pet: its own, its owner's for all pets, or the player's when it scales with the player. */
  conversions?: Conversion[];
}

export interface PetDamageType {
  type: string;
  /** Damage per second after conversion, before % bonuses. */
  base: number;
  /** Damage per second after % bonuses. */
  total: number;
}

/** One summon skill in the pet summary: damage per second of a single pet, averaged over its variants. */
export interface PetSummaryRow {
  skill: string;
  name: string;
  count: number;
  health: number;
  base: number;
  total: number;
  /** Effective % bonus: total over base. */
  bonusPct: number;
  types: PetDamageType[];
  /** Attack speed of one pet in % (100 is its base rate). */
  attackSpeed: number;
  /** Attacks one pet makes per second. */
  attacksPerSecond: number;
}

export interface PetSummary {
  rows: PetSummaryRow[];
  /** Attacks per second of all summoned pets together. */
  attacksPerSecond: number;
  /** All summoned pets together, per second. */
  base: number;
  total: number;
  bonusPct: number;
  types: PetDamageType[];
  /** Health of all summoned pets together. */
  health: number;
  /** Resistances averaged over all summoned pets, weighted by their health. */
  resistances: { type: string; label: string; value: number }[];
  /** Damage conversions that reach the summoned pets, with which of them each one reaches. */
  conversions: PetConversion[];
}

export interface PetConversion {
  from: string;
  to: string;
  pct: number;
  /** Where it comes from. */
  source: string;
  /** The summons it applies to, by name. */
  pets: string[];
  /** It applies to every summoned pet. */
  all: boolean;
}

export interface PetView {
  skill: string;
  skillName: string;
  source: Source;
  level: number;
  count: number;
  countParts: Contribution[];
  timeToLive?: number;
  cooldown?: number;
  scalesWithPlayer: boolean;
  variants: PetVariant[];
}

export interface SimResult {
  name: string;
  level: number;
  className: string;
  difficulty: number;
  sheet: { title: string; stats: StatValue[] }[];
  resistances: ResistView[];
  damageBonuses: StatValue[];
  allStats: StatValue[];
  conversions: { from: string; to: string; pct: number; source: Source }[];
  items: ItemView[];
  sets: { name: string; count: number; total: number; lines: string[]; skill?: GrantedSkill; /** The set's record. */ record: string; /** Its items' records, with whether each is worn. */ members: { record: string; worn: boolean }[] }[];
  skills: SkillView[];
  /** The weapon attack and every skill that deals damage, one row each. */
  attacks: AttackRow[];
  pets: PetView[];
  petBonuses: StatValue[];
  petConversions: { from: string; to: string; pct: number; source: Source }[];
  petSummary: PetSummary;
  /** Stats of the character's active buffs that also land on pets (already included in the pets' numbers). */
  allyBuffs: StatValue[];
  /** Everything the character and the pets can put on an enemy, and the resistance reduction it adds up to. */
  debuffs: DebuffSummary;
  /** Levels the gear and constellations add to skills: by skill record, by mastery folder, and to every skill. All lower case. */
  skillBonus: { skills: Record<string, number>; masteries: Record<string, number>; all: number };
  warnings: string[];
}

// ---------- helpers ----------

const ARMOR_REGION: Record<string, string> = {
  ArmorProtective_Head: 'Head',
  ArmorProtective_Shoulders: 'Shoulders',
  ArmorProtective_Chest: 'Torso',
  ArmorProtective_Hands: 'Arms',
  ArmorProtective_Legs: 'Legs',
  ArmorProtective_Feet: 'Feet',
};
const SLOT_LABEL: Record<Slot, string> = {
  head: 'Head',
  amulet: 'Amulet',
  chest: 'Chest',
  legs: 'Legs',
  feet: 'Feet',
  hands: 'Hands',
  ring1: 'Ring 1',
  ring2: 'Ring 2',
  waist: 'Belt',
  shoulders: 'Shoulders',
  medal: 'Medal',
  relic: 'Relic',
  mainhand: 'Main hand',
  offhand: 'Off hand',
};
const RESISTS = ['Fire', 'Cold', 'Lightning', 'Poison', 'Pierce', 'Bleeding', 'Life', 'Aether', 'Chaos', 'Physical', 'Stun', 'Freeze', 'Petrify', 'Trap', 'TotalSpeedResistance', 'Knockdown', 'Sleep', 'Disruption', 'SlowLifeLeach', 'SlowManaLeach', 'Reflect', 'PercentCurrentLife'];
export const MODIFIER_CLASS = /^(Skill_Modifier|Skill_Transmuter|SkillSecondary_|Skill_ProjectileModifier|Skill_ProjectileTransmuter|Skill_SpawnPetTransmuter)/;
const ALWAYS_ON = /^(Skill_Mastery$|Skill_Passive$|SkillBuff_Passive$|Skill_PassiveDualWieldWeapon$|Skill_PassiveShield$|Skill_Buff.*Toggled$)/;
const NON_STAT_SKILL_FIELDS: [string, string][] = [
  ['weaponDamagePct', '% Weapon Damage'],
  ['skillCooldownTime', 's Skill Recharge'],
  ['skillActiveDuration', 's Duration'],
  ['skillManaCost', ' Energy Cost'],
  ['skillTargetRadius', 'm Radius'],
  ['skillTargetNumber', ' Target Maximum'],
  ['skillProjectileNumber', ' Projectile(s)'],
  ['spawnObjectsTimeToLive', 's Summon Lifespan'],
  ['skillChanceWeight', '% Chance to be Used'],
  ['damageAbsorptionPercent', '% Damage Absorption'],
  ['lifeMonitorPercent', '% Health activation threshold'],
  ['skillLifePercent', '% Health Restored'],
  ['skillLifeBonus', ' Health Restored'],
  ['skillTargetAngle', '° Arc'],
  ['projectileLaunchNumber', ' Projectile(s)'],
  ['projectilePiercingChance', '% Chance to pass through Enemies'],
];

/** Format the stats in a bag as tooltip-style lines. */
export function bagLines(bag: Bag): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of bag.keys()) {
    const m = key.match(/^(.*)(Min|Max)$/);
    if (m && /^(offensive|retaliation)/.test(key)) {
      const stem = m[1];
      if (seen.has(stem)) continue;
      seen.add(stem);
      const mn = bag.sum(stem + 'Min');
      const mx = bag.sum(stem + 'Max') || mn;
      const { label, unit } = keyLabel(stem + 'Min');
      const l = label.replace(/ \(min\)$/, '');
      const v = Math.abs(mn - mx) < 1e-9 || !mn ? fmt(mx || mn) : `${fmt(mn)}-${fmt(mx)}`;
      out.push(unit === '%' ? `${v}% ${l}` : `${v} ${l}`);
      continue;
    }
    const v = bag.sum(key);
    if (!v) continue;
    const { label, unit } = keyLabel(key);
    const sign = v > 0 ? '+' : '';
    if (unit === '%') out.push(`${sign}${fmt(v)}% ${label}`);
    else if (unit === '-%') out.push(`-${fmt(v)}% ${label}`);
    else out.push(`${sign}${fmt(v)} ${label}`);
  }
  for (const c of bag.conversions) if (c.pct) out.push(`${fmt(c.pct)}% ${typeList(c.from)} converted to ${typeList(c.to)}`);
  return out;
}

function typeList(t: string): string {
  return t
    .split(';')
    .map((x) => TYPE_LABEL[x] ?? x)
    .join('/');
}

function recLines(rec: Rec, level: number, src: Source): string[] {
  const b = new Bag();
  extractStats(rec, level, src, b);
  const lines: string[] = [];
  for (const [k, suffix] of NON_STAT_SKILL_FIELDS) {
    if (k === 'damageAbsorptionPercent') continue;
    const v = num(rec[k], level);
    if (v) lines.push(`${fmt(v)}${suffix}`);
  }
  return [...lines, ...bagLines(b)];
}

/** The skill a record (item part or set) grants at an index, and its level. */
function grantOf(rec: Rec, level: number): { path: string; level: number } | undefined {
  const sk = str(rec.itemSkillName, level);
  if (!sk) return undefined;
  if (Array.isArray(rec.itemSkillLevel) && !(num(rec.itemSkillLevel, level) > 0)) return undefined;
  const lv = num(rec.itemSkillLevel, level) || evalEquation(rec.itemSkillLevelEq, { itemLevel: num(rec.itemLevel) }) || 1;
  return { path: sk.toLowerCase(), level: Math.max(1, Math.round(lv)) };
}

const TRIGGER: Record<string, string> = {
  AttackEnemy: 'on attack',
  AttackEnemyCrit: 'on a critical attack',
  HitByEnemy: 'when hit',
  HitByMelee: 'when hit by a melee attack',
  Block: 'on block',
  OnKill: 'on enemy death',
  LowHealth: 'at low health',
};

/** Details of the skill an item part or set grants: what it does at the granted level and when it fires. */
export function grantedSkill(db: GameDB, rec: Rec, level: number): GrantedSkill | undefined {
  const g = grantOf(rec, level);
  const sr = g && db.get(g.path);
  if (!g || !sr) return undefined;
  const linked = db.get(str(sr.buffSkillName)) ?? db.get(str(sr.petSkillName));
  const ctl = db.get(str(rec.itemSkillAutoController, level));
  const chance = num(ctl?.chanceToRun);
  const when = ctl ? TRIGGER[str(ctl.triggerType)] ?? str(ctl.triggerType) : '';
  const { lines, petLines } = skillLines(db, sr, g.level, { kind: 'skill', name: '' });
  return {
    record: g.path,
    name: skillDisplayName(db, g.path),
    level: g.level,
    trigger: ctl ? `${chance ? `${fmt(chance)}% chance ` : ''}${when}`.trim() : undefined,
    description: cleanText(db.tag(sr.skillBaseDescription) || db.tag(linked?.skillBaseDescription)),
    lines,
    petLines,
  };
}

/**
 * What a skill does at a level: its own lines and its bonuses to all pets. A pet modifier has no
 * numbers of its own; it is described by the pet ability it unlocks (and that ability's buff).
 */
export function skillLines(db: GameDB, rec: Rec, level: number, src: Source, playerLevel = 1): { lines: string[]; petLines: string[] } {
  const buff = db.get(str(rec.buffSkillName));
  const petSkill = db.get(str(rec.petSkillName));
  // a skill and its buff record can both carry numbers (the skill its recharge and cost, the buff its stats): show both
  const both = (skill: Rec, itsBuff: Rec | undefined) => (itsBuff ? [...new Set([...recLines(skill, level, src), ...recLines(itsBuff, level, src)])] : recLines(skill, level, src));
  const petBuff = !buff && petSkill ? db.get(str(petSkill.buffSkillName)) : undefined;
  const lines = !buff && petSkill ? both(petSkill, petBuff) : both(rec, buff);
  const petLines: string[] = [];
  const seen = new Set<string>();
  for (const r of [rec, buff ?? petSkill, petBuff]) {
    const name = r && str(r.petBonusName).toLowerCase();
    const pb = name && !seen.has(name) ? db.get(name) : undefined;
    if (name) seen.add(name);
    if (pb) petLines.push(...recLines(pb, level, src));
  }
  return { lines: [...lines, ...summonLines(db, rec, level, src, playerLevel), ...grantedLines(db, rec, level, src)], petLines };
}

/**
 * What the thing a skill summons does itself: a seal's or totem's aura, a pet's own abilities.
 * Each line carries the ability's name. Only what the game itself shows on the summon, at the
 * level the summon has it; abilities that come from other skills of the player are those skills' lines.
 */
/** The abilities a shape-changing skill gives while it lasts, each line under the ability's name. */
function grantedLines(db: GameDB, rec: Rec, level: number, src: Source): string[] {
  const granted = Array.isArray(rec.grantedSkills) ? rec.grantedSkills : rec.grantedSkills ? [rec.grantedSkills] : [];
  const out: string[] = [];
  for (const g of granted) {
    const gr = db.get(String(g));
    const name = gr && db.tag(gr.skillDisplayName);
    if (!gr || !name) continue;
    const buff = db.get(str(gr.buffSkillName));
    for (const l of new Set([...recLines(gr, level, src), ...(buff ? recLines(buff, level, src) : [])])) out.push(`${name}: ${l}`);
  }
  return out;
}

export function summonLines(db: GameDB, rec: Rec, level: number, src: Source, playerLevel = 1): string[] {
  // a transmuter that swaps the summon for another: its numbers follow the level of the skill it changes, which is not known here
  const swapped = db.get(str(rec.modSpawnObjects, level));
  if (swapped && !rec.spawnObjects) {
    const called = db.tag(swapped.description);
    return called ? [`Changes what is summoned to: ${called}`] : [];
  }
  const out: string[] = [];
  for (const a of summonAbilities(db, rec, level, playerLevel)) {
    const who = a.buff ? (a.onEnemies ? ' (enemies near it)' : ' (allies near it)') : '';
    const lines = a.buff ? [...new Set([...recLines(a.rec, a.level, src), ...recLines(a.buff, a.level, src)])] : recLines(a.rec, a.level, src);
    for (const l of lines) out.push(`${a.name}${who}: ${l}`);
  }
  return out;
}

/** The abilities the game shows on what a skill summons, each at the level the summon has it. */
export function summonAbilities(db: GameDB, rec: Rec, level: number, playerLevel = 1): { name: string; rec: Rec; buff?: Rec; level: number; onEnemies: boolean }[] {
  const path = str(rec.spawnObjects, level);
  const pet = path ? db.get(path) : undefined;
  if (!pet) return [];
  const petLevel = Math.max(1, Math.round(evalEquation(pet.charLevel, { charLevel: playerLevel, averagePlayerLevel: playerLevel }) || playerLevel));
  const vars = { charLevel: petLevel, averagePlayerLevel: playerLevel };
  const out: ReturnType<typeof summonAbilities> = [];
  const seen = new Set<string>();
  for (let i = 1; i <= 30; i++) {
    const sp = str(pet['skillName' + i]).toLowerCase();
    const sr = sp ? db.get(sp) : undefined;
    if (!sr || seen.has(sp)) continue;
    const lvl = Math.round(evalEquation(pet['skillLevel' + i], vars));
    if (!Number.isFinite(lvl) || lvl <= 0) continue;
    // marked only once it is listed: the same ability can stand twice, at no level and then at one
    seen.add(sp);
    const buff = db.get(str(sr.buffSkillName));
    if (!num(sr.isPetDisplayable) && !num(buff?.isPetDisplayable)) continue;
    const name = db.tag(sr.skillDisplayName) || db.tag(buff?.skillDisplayName);
    if (!name) continue;
    // an aura on enemies is told from one on allies by the game's own flag
    out.push({ name, rec: sr, buff, level: lvl, onEnemies: !!num(buff?.debufSkill) || /Debuf/.test(str(buff?.Class)) });
  }
  return out;
}

function stat(key: string, label: string, unit: string, value: number, parts: Contribution[], note?: string): StatValue {
  return { key, label, unit, value, parts: parts.filter((p) => p.value), note };
}

// ---------- the simulation ----------

interface SkillState {
  path: string;
  rec: Rec;
  /** Record carrying the stats (the buff record for buff skills). */
  statRec: Rec;
  linked?: Rec;
  cls: string;
  name: string;
  group: string;
  base: number;
  level: number;
  cap: number;
  levelParts: Contribution[];
  parent?: SkillState;
  children: SkillState[];
  applied: boolean;
  toggleable: boolean;
  source: Source;
  kind: 'class' | 'devotion' | 'item';
  /** A celestial power that is not bound to a skill the character has: it never fires. */
  unbound?: boolean;
  /** Fires by itself on a trigger (devotion powers, item skills with an auto-cast controller), not when the player uses it. */
  proc?: boolean;
}

export function simulate(db: GameDB, build: Build): SimResult {
  const warnings: string[] = [];
  const player = new Bag();
  const petBag = new Bag();
  const bonuses: SkillBonuses = { skills: [], masteries: [], all: [] };
  const L = build.level;
  const pc = db.get('records/creatures/pc/malepc01.dbr') ?? {};
  const levels = db.get('records/creatures/pc/playerlevels.dbr') ?? {};
  const formulas = db.get('records/game/combatformulas.dbr') ?? {};
  const engine = db.get('records/game/gameengine.dbr') ?? {};

  // ----- items -----
  const items: ItemView[] = [];
  const armorBySlot = new Map<string, Contribution[]>();
  const setCounts = new Map<string, Set<string>>();
  const itemSkills: { path: string; level: number; auto: boolean; source: Source }[] = [];
  const itemModifiers: { target: string; modifier: string; source: Source }[] = [];

  const addPetBonus = (rec: Rec, level: number, source: Source, into = petBag) => {
    const pb = db.get(str(rec.petBonusName));
    if (pb) extractStats(pb, level, source, into);
  };

  const scanGrants = (rec: Rec, level: number, source: Source) => {
    const g = grantOf(rec, level);
    if (g) itemSkills.push({ ...g, auto: !!str(rec.itemSkillAutoController, level), source });
    for (let i = 1; i <= 6; i++) {
      const target = str(rec['modifiedSkillName' + i], level);
      const modifier = str(rec['modifierSkillName' + i], level);
      if (target && modifier) itemModifiers.push({ target: target.toLowerCase(), modifier: modifier.toLowerCase(), source });
    }
  };

  for (const slot of SLOTS) {
    const ref: ItemRef | undefined = build.equipment[slot];
    if (!ref) continue;
    const base = db.get(ref.base);
    if (!base) {
      warnings.push(`${SLOT_LABEL[slot]}: unknown item record ${ref.base}`);
      continue;
    }
    const cls = str(base.Class);
    const isWeapon = cls.startsWith('Weapon');
    const view: ItemView = { slot, name: '', rarity: str(base.itemClassification) || 'Common', level: num(base.levelRequirement), itemClass: cls, bitmap: str(base.bitmap) || str(base.artifactBitmap) || str(base.relicBitmap) || undefined, parts: [] };
    const better = awakenings(db).of(ref.base);
    const lesser = awakenings(db).from(ref.base);
    if (better) view.awakening = awakenLine(better);
    else if (lesser) view.awakening = awakenedFromLine(lesser);
    const nameOf = (rec: Rec, role: string): string => {
      if (role === 'base') {
        return [db.tag(base.itemQualityTag), db.tag(base.itemStyleTag), db.tag(base.itemNameTag) || db.tag(base.description)].filter(Boolean).join(' ');
      }
      return db.tag(rec.lootRandomizerName) || db.tag(rec.itemNameTag) || db.tag(rec.description) || str(rec.FileDescription) || role;
    };
    const partDefs: [string, string | undefined][] = [
      ['base', ref.base],
      ['prefix', ref.prefix],
      ['suffix', ref.suffix],
      ['ascended affix', ref.ascendant],
      ['crafting bonus', ref.modifier],
      ['component', ref.component],
      ['completion bonus', ref.relicBonus],
      ['augment', ref.augment],
    ];
    const names: Record<string, string> = {};
    for (const [role, path] of partDefs) {
      if (!path) continue;
      const rec = role === 'base' ? base : db.get(path);
      if (!rec) {
        warnings.push(`${SLOT_LABEL[slot]}: unknown ${role} record ${path}`);
        continue;
      }
      names[role] = nameOf(rec, role);
    }
    view.name = [names.prefix, names.base, names.suffix].filter(Boolean).join(' ');
    for (const [role, path] of partDefs) {
      if (!path) continue;
      const rec = role === 'base' ? base : db.get(path);
      if (!rec) continue;
      const source: Source = { kind: 'item', name: view.name, detail: role === 'base' ? SLOT_LABEL[slot] : `${SLOT_LABEL[slot]}, ${role}: ${names[role]}` };
      const region = ARMOR_REGION[cls];
      const partBag = new Bag();
      extractStats(rec, 1, source, partBag, {
        skip: (k) => {
          // armor on an armor piece (and on its component) protects only that hit location
          if (k === 'defensiveProtection' && region && (role === 'base' || role === 'component' || role === 'prefix' || role === 'suffix')) return true;
          // an off-hand weapon's own damage is not part of main-hand attacks
          if (slot === 'offhand' && isWeapon && role === 'base' && /^offensive\w+(Min|Max)$/.test(k) && !/Modifier/.test(k)) return true;
          return false;
        },
      });
      if (region) {
        const a = num(rec.defensiveProtection);
        if (a && (role === 'base' || role === 'component' || role === 'prefix' || role === 'suffix')) {
          const l = armorBySlot.get(region) ?? [];
          l.push({ value: a, source });
          armorBySlot.set(region, l);
        }
      }
      player.merge(partBag);
      extractSkillBonuses(rec, source, bonuses);
      addPetBonus(rec, 1, source);
      scanGrants(rec, 1, source);
      const lines = recLines(rec, 1, source);
      const sb: SkillBonuses = { skills: [], masteries: [], all: [] };
      extractSkillBonuses(rec, source, sb);
      for (const s of sb.skills) lines.push(`+${s.levels} to ${skillDisplayName(db, s.skill)}`);
      for (const s of sb.masteries) lines.push(`+${s.levels} to all skills in ${skillDisplayName(db, s.mastery)}`);
      for (const s of sb.all) lines.push(`+${s.levels} to all skills`);
      const pb = db.get(str(rec.petBonusName));
      if (pb) for (const l of recLines(pb, 1, source)) lines.push(`Pets: ${l}`);
      const skill = grantedSkill(db, rec, 1);
      if (skill) lines.push(`Grants skill: ${skill.name} (level ${skill.level})`);
      // what it changes about the character's skills, line by line under the skill's name
      for (let i = 1; i <= 6; i++) {
        const target = str(rec['modifiedSkillName' + i]);
        const mod = db.get(str(rec['modifierSkillName' + i]));
        if (!target || !mod || !db.get(target)) continue;
        const what = skillLines(db, mod, 1, source);
        const all = [...what.lines, ...what.petLines.map((l) => `Pets: ${l}`)];
        const to = `Modifies ${skillDisplayName(db, target)}`;
        if (all.length) for (const l of all) lines.push(`${to}: ${l}`);
        else lines.push(to);
      }
      // a plain item has no level of its own: its affixes set what is needed to wear it
      if (role === 'base' || role === 'prefix' || role === 'suffix') view.level = Math.max(view.level, num(rec.levelRequirement));
      view.parts.push({ role, record: path, name: names[role] ?? role, lines, skill });
    }
    const setName = str(base.itemSetName);
    if (setName) {
      const s = setCounts.get(setName.toLowerCase()) ?? new Set<string>();
      s.add(ref.base.toLowerCase());
      setCounts.set(setName.toLowerCase(), s);
      view.set = db.tag(db.get(setName)?.setName);
    }
    items.push(view);
  }

  // ----- set bonuses -----
  const sets: SimResult['sets'] = [];
  for (const [path, members] of setCounts) {
    const rec = db.get(path);
    if (!rec) continue;
    const count = members.size;
    const name = db.tag(rec.setName) || path;
    const source: Source = { kind: 'set', name, detail: `${count} pieces` };
    extractStats(rec, count, source, player);
    const sb: SkillBonuses = { skills: [], masteries: [], all: [] };
    for (let i = 1; i <= 6; i++) {
      const s = str(rec['augmentSkillName' + i]);
      const l = num(rec['augmentSkillLevel' + i], count);
      if (s && l) sb.skills.push({ skill: s.toLowerCase(), levels: l, source });
      const m = str(rec['augmentMasteryName' + i]);
      const ml = num(rec['augmentMasteryLevel' + i], count);
      if (m && ml) sb.masteries.push({ mastery: m.toLowerCase(), levels: ml, source });
    }
    const all = num(rec.augmentAllLevel, count);
    if (all) sb.all.push({ levels: all, source });
    bonuses.skills.push(...sb.skills);
    bonuses.masteries.push(...sb.masteries);
    bonuses.all.push(...sb.all);
    addPetBonus(rec, count, source);
    scanGrants(rec, count, source);
    const lines = recLines(rec, count, source);
    for (const s of sb.skills) lines.push(`+${s.levels} to ${skillDisplayName(db, s.skill)}`);
    const skill = grantedSkill(db, rec, count);
    if (skill) lines.push(`Grants skill: ${skill.name} (level ${skill.level})`);
    const every = (Array.isArray(rec.setMembers) ? rec.setMembers : rec.setMembers ? [rec.setMembers] : []).map(String);
    sets.push({ name, count, total: every.length, lines, skill, record: path, members: every.map((r) => ({ record: r, worn: members.has(r.toLowerCase()) })) });
  }

  // ----- skills: discover, link modifiers to their base skill, compute levels -----
  const skills = new Map<string, SkillState>();
  const mkSkill = (path: string, base: number, kind: SkillState['kind'], source?: Source): SkillState | undefined => {
    const rec = db.get(path);
    if (!rec) {
      if (!path.includes('/default/')) warnings.push(`unknown skill record ${path}`);
      return undefined;
    }
    const linked = db.get(str(rec.buffSkillName)) ?? db.get(str(rec.petSkillName));
    const cls = str(rec.Class) || rec._class || '';
    const name = skillDisplayName(db, path);
    const group = kind === 'devotion' ? 'Devotion' : kind === 'item' ? 'Granted by items' : masteryName(db, path);
    const s: SkillState = {
      path,
      rec,
      linked,
      statRec: rec.buffSkillName && linked ? linked : rec,
      cls,
      name,
      group,
      base,
      level: base,
      cap: base,
      levelParts: [],
      children: [],
      applied: false,
      toggleable: false,
      kind,
      source: source ?? { kind: kind === 'devotion' ? 'devotion' : cls === 'Skill_Mastery' ? 'mastery' : 'skill', name },
    };
    skills.set(path, s);
    return s;
  };

  for (const [path, pts] of Object.entries(build.skills)) {
    if (pts <= 0 || path.includes('/default/') || path.includes('potionmodifiers')) continue;
    const kind = path.includes('/devotion/') ? 'devotion' : 'class';
    const made = mkSkill(path, pts, kind);
    if (made && kind === 'devotion') made.proc = true;
  }
  // class tree order gives each modifier its base skill
  const trees = new Set<string>();
  for (const p of skills.keys()) {
    const m = p.match(/^(records\/skills\/playerclass(\d+)\/)_classtraining_class\d+\.dbr$/);
    if (m) trees.add(`${m[1]}_classtree_class${m[2]}.dbr`);
  }
  const parentOf = new Map<string, string>();
  for (const t of trees) {
    const tree = db.get(t);
    if (!tree) continue;
    let last: string | undefined;
    for (let i = 1; i <= 80; i++) {
      const p = str(tree['skillName' + i]).toLowerCase();
      if (!p) continue;
      const c = db.classOf(p) ?? '';
      if (MODIFIER_CLASS.test(c)) {
        if (last) parentOf.set(p, last);
      } else last = p;
    }
  }
  for (const s of skills.values()) {
    const pp = parentOf.get(s.path);
    const parent = pp ? skills.get(pp) : undefined;
    if (parent) {
      s.parent = parent;
      parent.children.push(s);
    }
  }
  // effective levels
  for (const s of skills.values()) {
    if (s.kind === 'devotion') {
      s.level = build.devotionLevels[s.path] && s.cls !== 'Skill_Passive' ? build.devotionLevels[s.path] : 1;
      s.cap = s.level;
      continue;
    }
    // a pet modifier keeps its levels one record further on, in its pet skill's buff
    const far = s.linked ? db.get(str(s.linked.buffSkillName)) : undefined;
    const max = num(s.rec.skillMaxLevel) || num(s.linked?.skillMaxLevel) || num(far?.skillMaxLevel);
    const ult = num(s.rec.skillUltimateLevel) || num(s.linked?.skillUltimateLevel) || num(far?.skillUltimateLevel);
    s.cap = ult || max || s.base;
    s.levelParts = [{ value: s.base, source: { kind: 'skill', name: 'Invested points' } }];
    if (s.cls === 'Skill_Mastery') {
      s.cap = max || s.base;
      continue;
    }
    const mastery = s.path.replace(/[^/]+$/, '').replace(/\/$/, '');
    for (const b of bonuses.skills) if (b.skill === s.path) s.levelParts.push({ value: b.levels, source: b.source });
    for (const b of bonuses.masteries) if (b.mastery.startsWith(mastery + '/')) s.levelParts.push({ value: b.levels, source: b.source });
    for (const b of bonuses.all) s.levelParts.push({ value: b.levels, source: b.source });
    const want = s.levelParts.reduce((a, p) => a + p.value, 0);
    s.level = Math.min(want, Math.max(s.cap, s.base));
  }
  // item-granted skills and item skill modifiers
  for (const g of itemSkills) {
    if (skills.has(g.path)) continue;
    const s = mkSkill(g.path, g.level, 'item', { kind: 'skill', name: '', detail: `granted by ${g.source.name}` });
    if (s) {
      s.source.name = s.name;
      s.proc = g.auto;
      s.level = g.level;
      s.cap = g.level;
      s.levelParts = [{ value: g.level, source: g.source }];
    }
  }
  const petSkillLevels = new Map<string, { level: number; source: Source }>();
  for (const m of itemModifiers) {
    const target = skills.get(m.target);
    if (!target) continue; // modifies a skill this character does not have
    const s = mkSkill(m.modifier, 1, 'item', { kind: 'skill', name: '', detail: `from ${m.source.name}` });
    if (!s) continue;
    s.name = `${target.name} modifier (${m.source.name})`;
    s.source.name = s.name;
    s.group = target.group;
    s.levelParts = [{ value: 1, source: m.source }];
    s.parent = target;
    target.children.push(s);
  }

  // which skills apply their stats to the character
  // a celestial power only fires through the skill it is bound to
  const isPower = (s: SkillState) => s.kind === 'devotion' && !/Passive/.test(s.cls) && !MODIFIER_CLASS.test(s.cls);
  /** A power can sit on an active skill: not a passive, a modifier, a mastery or another devotion skill. */
  const bindable = (s: SkillState) => s.kind !== 'devotion' && !MODIFIER_CLASS.test(s.cls) && s.cls !== 'Skill_Mastery' && !/Passive/.test(s.cls);
  // record paths compare without case
  const bindings = new Map(Object.entries(build.bindings).map(([k, v]) => [k.toLowerCase(), v.toLowerCase()]));
  const skillByLower = new Map([...skills.values()].map((s) => [s.path.toLowerCase(), s]));
  const boundTarget = (s: SkillState): SkillState | undefined => {
    const t = skillByLower.get(bindings.get(s.path.toLowerCase()) ?? '');
    return t && bindable(t) ? t : undefined;
  };
  for (const s of skills.values()) {
    if (!isPower(s)) continue;
    if (!boundTarget(s)) {
      s.unbound = true;
      warnings.push(`${s.name} is not bound to a skill, so it never fires and is not counted. Bind it on the Devotions tab.`);
    }
  }
  /** Stats of the character's active buffs that also land on allies. */
  const allyBag = new Bag();
  const explicit = (s: SkillState) => build.toggles[s.path];
  for (const s of skills.values()) {
    if (MODIFIER_CLASS.test(s.cls) && s.parent) continue; // decided with the parent below
    const def = ALWAYS_ON.test(s.cls) || (s.kind === 'devotion' && s.cls === 'Skill_Passive');
    // buffs, auras and conditional passives can be switched on or off; attacks and summons cannot
    const buffLike = /Buff|PassiveOn|Shield/.test(s.cls) || !!s.rec.petBonusName || !!s.linked?.petBonusName;
    s.toggleable = !/^(Skill_Mastery|Skill_Passive)$/.test(s.cls) && buffLike && !isDebuff(s) && !isSpawn(s.statRec) && hasCharacterStats(s.statRec, db);
    // a buff the player casts counts as up when it can be kept up: it lasts at least as long as it takes to recharge
    const duration = num(s.rec.skillActiveDuration, s.level) || num(s.statRec.skillActiveDuration, s.level);
    const recharge = num(s.rec.skillCooldownTime, s.level) || num(s.statRec.skillCooldownTime, s.level);
    const keptUp = s.toggleable && !s.proc && s.kind !== 'devotion' && /^Skill_Buff/.test(s.cls) && duration > 0 && duration >= recharge;
    s.applied = !s.unbound && !isDebuff(s) && (explicit(s) ?? (def || keptUp));
  }
  // only one exclusive skill can be active
  const excl = [...skills.values()].filter((s) => s.applied && (num(s.rec.exclusiveSkill) || num(s.linked?.exclusiveSkill)));
  if (excl.length > 1) {
    const keep = excl.find((s) => explicit(s) === true) ?? excl.sort((a, b) => b.base - a.base)[0];
    for (const s of excl) if (s !== keep) s.applied = false;
    warnings.push(`Several exclusive skills are learned; using ${keep.name}.`);
  }
  for (const s of skills.values()) if (MODIFIER_CLASS.test(s.cls) && s.parent) s.applied = s.parent.applied && !isDebuff(s);

  for (const s of skills.values()) {
    if (s.cls === 'SkillSecondary_PetModifier' && s.rec.petSkillName) {
      petSkillLevels.set(str(s.rec.petSkillName).toLowerCase(), { level: s.level, source: s.source });
      continue;
    }
    if (!s.applied) continue;
    const src: Source = { ...s.source, detail: s.kind === 'devotion' ? s.source.detail : join(s.source.detail, `level ${s.level}`) };
    // a modifier of an attack skill changes that skill, not the character sheet
    const affectsCharacter = !s.parent || ALWAYS_ON.test(s.parent.cls) || s.parent.applied;
    if (affectsCharacter && !isSpawn(s.statRec)) extractStats(s.statRec, s.level, src, player, { skip: (k) => k === 'petLimit' || k === 'petBurstSpawn' });
    // a buff with a radius lands on allies too, so pets get it (with its modifiers) as well
    const radiusBuff = (x: SkillState) => /^Skill_BuffRadius/.test(x.cls) && !isDebuff(x);
    if (affectsCharacter && !isSpawn(s.statRec) && (radiusBuff(s) || (!!s.parent && radiusBuff(s.parent)))) {
      extractStats(s.statRec, s.level, { ...src, detail: join(src.detail, 'buff on allies') }, allyBag, { skip: (k) => k === 'petLimit' || k === 'petBurstSpawn' || /^skill|Mana/.test(k) });
    }
    addPetBonus(s.rec, s.level, src);
    if (s.linked && s.linked !== s.rec) addPetBonus(s.linked, s.level, src);
  }

  // ----- character sheet -----
  const base = (name: string): Source => ({ kind: 'base', name });
  const attr = (label: string, invested: number, flatKey: string, modKey: string) => {
    const flat = player.sum(flatKey);
    const mod = player.sum(modKey);
    const value = (invested + flat) * (1 + mod / 100);
    const parts: Contribution[] = [{ value: invested, source: base('Level and attribute points') }, ...player.list(flatKey)];
    if (mod) parts.push({ value: value - invested - flat, source: { kind: 'attribute', name: `+${fmt(mod)}% ${label}`, detail: player.list(modKey).map((c) => `${c.source.name} ${fmt(c.value)}%`).join(', ') } });
    return { value, parts, bonus: value - invested };
  };
  const phys = attr('Physique', build.physique, 'characterStrength', 'characterStrengthModifier');
  const cun = attr('Cunning', build.cunning, 'characterDexterity', 'characterDexterityModifier');
  const spi = attr('Spirit', build.spirit, 'characterIntelligence', 'characterIntelligenceModifier');
  const lifePerPhys = num(levels.lifeIncrement) / (num(levels.strengthIncrement) || 8) || 2.5;
  const lifePerCun = num(levels.lifeIncrementDexterity) / (num(levels.dexterityIncrement) || 8) || 1;
  const lifePerSpi = num(levels.lifeIncrementIntelligence) / (num(levels.intelligenceIncrement) || 8) || 1.5;
  const manaPerSpi = num(levels.manaIncrement) / (num(levels.intelligenceIncrement) || 8) || 2;

  const scaled = (flatParts: Contribution[], modKey: string, label: string) => {
    const flat = flatParts.reduce((a, p) => a + p.value, 0);
    const mod = player.sum(modKey);
    const value = flat * (1 + mod / 100);
    const parts = [...flatParts];
    if (mod) parts.push({ value: value - flat, source: { kind: 'attribute', name: `+${fmt(mod)}% ${label}`, detail: player.list(modKey).map((c) => `${c.source.name} ${fmt(c.value)}%`).join(', ') } });
    return { value, parts };
  };
  const health = scaled(
    [
      { value: build.baseHealth, source: base('Level and attribute points') },
      { value: phys.bonus * lifePerPhys, source: { kind: 'attribute', name: `Bonus Physique (${fmt(lifePerPhys)} per point)` } },
      { value: cun.bonus * lifePerCun, source: { kind: 'attribute', name: `Bonus Cunning (${fmt(lifePerCun)} per point)` } },
      { value: spi.bonus * lifePerSpi, source: { kind: 'attribute', name: `Bonus Spirit (${fmt(lifePerSpi)} per point)` } },
      ...player.list('characterLife'),
    ],
    'characterLifeModifier',
    'Health',
  );
  const energy = scaled(
    [{ value: build.baseEnergy, source: base('Level and attribute points') }, { value: spi.bonus * manaPerSpi, source: { kind: 'attribute', name: `Bonus Spirit (${fmt(manaPerSpi)} per point)` } }, ...player.list('characterMana')],
    'characterManaModifier',
    'Energy',
  );
  const abilityEq = (eq: unknown, flatKey: string, modKey: string, attrVal: number, attrName: string, label: string) => {
    const flat = num(pc[flatKey]) + player.sum(flatKey);
    const mod = player.sum(modKey);
    const vars = { offensiveAbilityDV: flat, defensiveAbilityDV: flat, characterLevelDV: L, dexterityDV: attrVal, strengthDV: attrVal, bonusDV: 0, offensiveAbilityModifierDV: mod, defensiveAbilityModifierDV: mod };
    const value = evalEquation(eq, vars);
    const noMod = evalEquation(eq, { ...vars, offensiveAbilityModifierDV: 0, defensiveAbilityModifierDV: 0 });
    const noAttr = evalEquation(eq, { ...vars, offensiveAbilityModifierDV: 0, defensiveAbilityModifierDV: 0, dexterityDV: 0, strengthDV: 0 });
    const noFlat = evalEquation(eq, { ...vars, offensiveAbilityModifierDV: 0, defensiveAbilityModifierDV: 0, dexterityDV: 0, strengthDV: 0, offensiveAbilityDV: num(pc[flatKey]), defensiveAbilityDV: num(pc[flatKey]) });
    const parts: Contribution[] = [{ value: noFlat, source: base(`Base at level ${L}`) }, ...player.list(flatKey), { value: noMod - noAttr, source: { kind: 'attribute', name: `${attrName} (${fmt(attrVal)})` } }];
    if (mod) parts.push({ value: value - noMod, source: { kind: 'attribute', name: `+${fmt(mod)}% ${label}`, detail: player.list(modKey).map((c) => `${c.source.name} ${fmt(c.value)}%`).join(', ') } });
    return { value, parts };
  };
  const oa = abilityEq(formulas.offensiveAbilityEquation, 'characterOffensiveAbility', 'characterOffensiveAbilityModifier', cun.value, 'Cunning', 'Offensive Ability');
  const da = abilityEq(formulas.defensiveAbilityEquation, 'characterDefensiveAbility', 'characterDefensiveAbilityModifier', phys.value, 'Physique', 'Defensive Ability');

  // armor: per hit location, then the average weighted by the chance to be hit there
  const regionChance: [string, number][] = [
    ['Head', num(formulas.combatRegionHeadChance)],
    ['Shoulders', num(formulas.combatRegionShouldersChance)],
    ['Torso', num(formulas.combatRegionTorsoChance)],
    ['Arms', num(formulas.combatRegionArmsChance)],
    ['Legs', num(formulas.combatRegionLegsChance)],
    ['Feet', num(formulas.combatRegionFeetChance)],
  ];
  const bonusArmor = player.sum('defensiveProtection');
  const armorMod = player.sum('defensiveProtectionModifier');
  const armorStats: StatValue[] = [];
  let armorAvg = 0;
  const chanceTotal = regionChance.reduce((a, r) => a + r[1], 0) || 100;
  for (const [region, chance] of regionChance) {
    const own = armorBySlot.get(region) ?? [];
    const flat = own.reduce((a, p) => a + p.value, 0) + bonusArmor;
    const value = flat * (1 + armorMod / 100);
    armorAvg += (value * chance) / chanceTotal;
    const parts = [...own, ...player.list('defensiveProtection')];
    if (armorMod) parts.push({ value: value - flat, source: { kind: 'attribute', name: `+${fmt(armorMod)}% Armor` } });
    armorStats.push(stat(`armor:${region}`, `${region} (${fmt(chance)}% of hits)`, '', value, parts));
  }
  const absorption = num(engine.armorDefensiveAbsorption) || 70;
  const absorb = absorption * (1 + player.sum('defensiveAbsorptionModifier') / 100);

  // resistances
  const diffIdx = Math.max(0, Math.min(2, build.difficulty)) * 4;
  const pak = db.get(str(engine.playerAttributePak)) ?? {};
  const capBase = num(engine.playerDefenseCap, build.difficulty + 1) || 80;
  const DIFF = ['Normal', 'Elite', 'Ultimate'][build.difficulty] ?? 'Normal';
  const resistances: ResistView[] = [];
  for (const t of RESISTS) {
    const key = 'defensive' + t;
    const parts = [...player.list(key)];
    if ((ELEMENTAL as readonly string[]).includes(t)) parts.push(...player.list('defensiveElementalResistance'));
    const pen = num(pak[key], diffIdx + 1);
    if (pen) parts.push({ value: pen, source: { kind: 'setting', name: `${DIFF} difficulty penalty` } });
    const total = parts.reduce((a, p) => a + p.value, 0);
    const capped = !['Stun', 'Freeze', 'Petrify', 'Trap', 'Knockdown', 'Sleep', 'Disruption', 'Reflect', 'PercentCurrentLife'].includes(t);
    const capParts: Contribution[] = capped ? [{ value: capBase, source: base('Base maximum') }, ...player.list(`defensive${t}MaxResist`), ...(t === 'Physical' ? [] : player.list('defensiveAllMaxResist'))] : [];
    const cap = capped ? capParts.reduce((a, p) => a + p.value, 0) : 100;
    if (!total && !['Fire', 'Cold', 'Lightning', 'Poison', 'Pierce', 'Bleeding', 'Life', 'Aether', 'Chaos', 'Physical', 'Stun'].includes(t)) continue;
    resistances.push({ type: t, label: keyLabel(key).label, total, cap, effective: Math.min(total, cap), parts, capParts });
  }

  // damage bonuses per type (also used for skill damage)
  const cunPhys = evalEquation(formulas.physicalDamageEquation, { physicalDamageDV: 100, dexterityDV: cun.value }) - 100;
  const cunDot = evalEquation(formulas.physicalDurationDamageEquation, { physicalDamageDV: 100, dexterityDV: cun.value }) - 100;
  const spiMag = evalEquation(formulas.magicalDamageEquation, { magicalDamageDV: 100, intelligenceDV: spi.value }) - 100;
  const spiDot = evalEquation(formulas.magicalDurationDamageEquation, { magicalDamageDV: 100, intelligenceDV: spi.value }) - 100;
  const playerBonus = makeBonus(player, { cunPhys, cunDot, spiMag, spiDot, cun: cun.value, spi: spi.value, cunLabel: 'Cunning', spiLabel: 'Spirit' });
  const damageBonuses: StatValue[] = [...DAMAGE_TYPES, ...DOT_TYPES].map((t) => {
    const b = playerBonus(t);
    return stat('dmg:' + t, `${TYPE_LABEL[t]} Damage`, '%', b.pct, b.parts);
  });

  const speed = (key: string, label: string, capKey: string) => {
    const parts = [...player.list(key), ...player.list('characterTotalSpeedModifier')];
    const v = 100 + parts.reduce((a, p) => a + p.value, 0);
    const cap = num(engine[capKey]) || 200;
    return stat(key, label, '%', Math.min(v, cap), [{ value: 100, source: base('Base') }, ...parts], v > cap ? `capped at ${cap}% (uncapped ${fmt(v)}%)` : undefined);
  };
  const simple = (key: string, label?: string) => {
    const k = keyLabel(key);
    return stat(key, label ?? k.label, k.unit, player.sum(key), player.list(key));
  };
  const lifeRegenFlat: Contribution[] = [{ value: num(pc.characterLifeRegen), source: base('Base') }, ...player.list('characterLifeRegen')];
  const lifeRegen = scaled(lifeRegenFlat, 'characterLifeRegenModifier', 'Health Regeneration');
  const manaRegen = scaled([{ value: num(pc.characterManaRegen), source: base('Base') }, ...player.list('characterManaRegen')], 'characterManaRegenModifier', 'Energy Regeneration');

  const sheet: SimResult['sheet'] = [
    {
      title: 'Attributes',
      stats: [
        stat('physique', 'Physique', '', phys.value, phys.parts),
        stat('cunning', 'Cunning', '', cun.value, cun.parts),
        stat('spirit', 'Spirit', '', spi.value, spi.parts),
        stat('health', 'Health', '', health.value, health.parts),
        stat('energy', 'Energy', '', energy.value, energy.parts),
        stat('healthRegen', 'Health Regeneration per Second', '', lifeRegen.value, lifeRegen.parts, 'does not yet include the regeneration that comes from Physique'),
        stat('energyRegen', 'Energy Regeneration per Second', '', manaRegen.value, manaRegen.parts, 'does not yet include the regeneration that comes from Spirit'),
      ],
    },
    {
      title: 'Offense',
      stats: [
        stat('oa', 'Offensive Ability', '', oa.value, oa.parts),
        simple('offensiveCritDamageModifier', 'Crit Damage'),
        speed('characterAttackSpeedModifier', 'Attack Speed', 'playerAttackSpeedCapMax'),
        speed('characterSpellCastSpeedModifier', 'Casting Speed', 'playerSpellCastSpeedCapMax'),
        simple('skillCooldownReduction'),
        simple('skillManaCostReduction'),
        simple('offensiveLifeLeechMin'),
        simple('offensiveTotalDamageModifier'),
      ],
    },
    {
      title: 'Defense',
      stats: [
        stat('da', 'Defensive Ability', '', da.value, da.parts),
        stat('armor', 'Armor (average over hit locations)', '', armorAvg, [...[...armorBySlot.values()].flat(), ...player.list('defensiveProtection')], `${fmt(absorb)}% absorption`),
        ...armorStats,
        speed('characterRunSpeedModifier', 'Movement Speed', 'playerRunSpeedCapMax'),
        simple('characterDodgePercent'),
        simple('characterDeflectProjectile'),
        simple('defensiveBlockChance'),
        simple('defensiveBlock'),
        simple('characterHealIncreasePercent'),
        simple('damageAbsorptionPercent'),
        simple('damageAbsorption'),
      ].filter((s) => s.value || ['da', 'armor'].includes(s.key)),
    },
  ];

  const allStats: StatValue[] = player.keys().map((k) => {
    const kl = keyLabel(k);
    return stat(k, kl.label, kl.unit, player.sum(k), player.list(k));
  });

  // ----- skills view + player skill damage -----
  const playerPool = flatPool(player);
  const skillViews: SkillView[] = [];
  const attacks: AttackRow[] = [];
  const debuffSources: DebuffSource[] = [];
  // how often things can be used: weapon swings, casts, and recharge times after cooldown reduction
  const sheetValue = (key: string) => sheet.flatMap((g) => g.stats).find((x) => x.key === key)?.value ?? 100;
  // a weapon's base attack speed is an offset on the character's rate: 0 for none, down to about -0.24 for very slow weapons
  const weaponSpeed = num(db.get(build.equipment.mainhand?.base)?.characterBaseAttackSpeed);
  const swings = Math.max(0.1, (num(pc.characterAttackSpeed) || 1) + weaponSpeed) * (sheetValue('characterAttackSpeedModifier') / 100);
  const casts = (num(pc.characterSpellCastSpeed) || 1) * (sheetValue('characterSpellCastSpeedModifier') / 100);
  const cdr = Math.min(90, player.sum('skillCooldownReduction'));
  const useRate = (weaponPct: number, cooldown?: number, procOnly = false): UseRate | undefined => {
    if (cooldown) {
      const cd = cooldown * (1 - cdr / 100);
      // a proc still has to trigger: its recharge only says how often it can fire at most
      return { perSecond: 1 / cd, ceiling: procOnly, note: `${procOnly ? 'at most ' : ''}every ${fmt(cd)}s${cdr ? ` (${fmt(cooldown)}s recharge, ${fmt(cdr)}% cooldown reduction)` : ''}${procOnly ? '; it fires by chance, so the real figure is lower' : ''}` };
    }
    // a devotion or item proc with no recharge fires by chance: no honest rate for it
    if (procOnly) return undefined;
    if (weaponPct) return { perSecond: swings, note: `${fmt(swings)} attacks per second at ${fmt(sheetValue('characterAttackSpeedModifier'))}% attack speed` };
    return { perSecond: casts, note: `${fmt(casts)} casts per second at ${fmt(sheetValue('characterSpellCastSpeedModifier'))}% casting speed` };
  };
  const weaponHit = runDamage(playerPool, [[], player.conversions], playerBonus);
  if (weaponHit.lines.length) {
    const held = items.filter((i) => i.slot === 'mainhand' || i.slot === 'offhand').map((i) => i.name);
    const notes = ['100% weapon damage', 'flat damage from every equipped item and active skill counts as weapon damage'];
    if (held.length) notes.unshift(held.join(' + '));
    attacks.push(attackRow('weapon', 'Weapons', { name: 'Weapon attack', weaponPct: 100, notes, damage: weaponHit }, useRate(100)));
  }
  const order = (s: SkillState) => (s.kind === 'class' ? 0 : s.kind === 'item' ? 1 : 2);
  const sorted = [...skills.values()].sort((a, b) => order(a) - order(b));
  for (const s of sorted) {
    const src: Source = { ...s.source, detail: `level ${s.level}` };
    const { lines, petLines } = skillLines(db, s.rec, s.level, src, build.level);
    const bound = [...bindings].find(([, to]) => to === s.path.toLowerCase())?.[0];
    const view: SkillView = {
      record: s.path,
      name: s.name,
      cls: s.cls,
      group: s.group,
      base: s.base,
      level: s.level,
      cap: s.cap,
      levelParts: s.levelParts,
      applied: s.applied,
      toggleable: s.toggleable,
      boundProc: bound ? skillByLower.get(bound)?.name : undefined,
      power: isPower(s) ? (s.unbound ? {} : { boundTo: boundTarget(s)!.path, boundToName: boundTarget(s)!.name }) : undefined,
      bindable: bindable(s),
      parent: s.parent?.name,
      parentRecord: s.parent?.path,
      lines,
      petLines,
    };
    // debuffs: a modifier lands where its base skill lands; pet abilities are listed with the pet
    if (s.cls !== 'SkillSecondary_PetModifier' && !isSpawn(s.statRec) && !s.unbound) {
      const hits = (x: SkillState) => isDebuff(x) || targetsEnemy(x.rec) || targetsEnemy(x.linked);
      const onEnemy = hits(s) || (!!s.parent && hits(s.parent));
      const effects = [...new Set([s.rec, s.statRec])].flatMap((r) => debuffEffects(r, s.level, onEnemy));
      if (effects.length) debuffSources.push({ owner: 'You', name: s.parent ? `${s.parent.name}: ${s.name}` : s.name, via: s.source.detail && s.kind === 'item' ? `${s.group}, ${s.source.detail}` : s.group, level: s.level, effects, timing: debuffTiming([s.rec, s.statRec, s.parent?.rec, s.parent?.statRec], s.level, effects, { cdr }) });
    }
    // a buff's flat damage is added to the attacks of whoever has the buff; the buff itself hits nothing
    const isBuff = /^Skill_Buff/.test(s.cls) && !isDebuff(s);
    const isAttack = !MODIFIER_CLASS.test(s.cls) && !ALWAYS_ON.test(s.cls) && !isSpawn(s.statRec) && !isBuff && !s.unbound;
    // the skill and its modifiers together, each stat under the part it comes from
    const shown = (m: SkillState): Source => (m.kind === 'item' && m.parent ? { kind: 'item', name: m.levelParts[0]?.source.name ?? m.name, detail: 'item modifier' } : { ...m.source, detail: `level ${m.level}` });
    const own = new Bag();
    let weaponPct = 0;
    if (!s.parent) {
      for (const m of [s, ...s.children]) {
        extractStats(m.statRec, m.level, shown(m), own);
        weaponPct += num(m.statRec.weaponDamagePct, m.level);
      }
    }
    if (isAttack) {
      const baseDmg = flatPool(own);
      if (baseDmg.size || weaponPct) {
        // "Total Damage Modified" on the skill or a modifier scales everything the skill deals
        const mult = 1 + own.sum('offensiveDamageMultModifier') / 100;
        const dmg = new Map<string, Vec>();
        for (const [t, v] of baseDmg) dmg.set(t, [v[0], v[1]]);
        for (const [t, v] of playerPool) {
          const d = dmg.get(t) ?? [0, 0];
          d[0] += (v[0] * weaponPct) / 100;
          d[1] += (v[1] * weaponPct) / 100;
          dmg.set(t, d);
        }
        if (mult !== 1) for (const v of dmg.values()) (v[0] *= mult), (v[1] *= mult);
        const bonus = (t: string) => {
          const b = playerBonus(t);
          const extra = bonusParts(own, t);
          return { pct: b.pct + extra.reduce((a, p) => a + p.value, 0), parts: [...b.parts, ...extra] };
        };
        const damage = runDamage(dmg, [own.conversions, player.conversions], bonus);
        const notes: string[] = [];
        if (weaponPct) notes.push(`${fmt(weaponPct)}% weapon damage`);
        if (mult !== 1) notes.push(`${fmt((mult - 1) * 100)}% total damage modified`);
        view.attack = { name: s.name, record: s.path, level: s.level, weaponPct, cooldown: num(s.statRec.skillCooldownTime, s.level) || undefined, notes, damage };
        if (damage.lines.length) attacks.push(attackRow(s.path, s.group, view.attack, useRate(weaponPct, view.attack.cooldown, s.proc)));
      }
    }
    if (!s.parent && s.cls !== 'Skill_Mastery' && !(s.kind === 'devotion' && s.cls === 'Skill_Passive')) {
      view.totals = skillTotals({
        members: [s, ...s.children].map((m) => ({ rec: m.rec, statRec: m.statRec, level: m.level, source: shown(m) })),
        own,
        damage: view.attack?.damage,
        weaponPct,
        weaponPool: playerPool,
        player,
        cdr,
        onEnemy: isAttack || isDebuff(s),
      });
    }
    skillViews.push(view);
  }

  // ----- pets -----
  const pets: PetView[] = [];
  // pets that scale with the player use the player's damage bonuses and conversions, nothing else
  const playerDamageBag = new Bag();
  for (const [k, l] of player.stats) if (/^offensive\w*Modifier$/.test(k)) for (const c of l) playerDamageBag.add(k, c.value, c.source);
  playerDamageBag.conversions.push(...player.conversions);
  // what a pet gets from its owner: bonuses to all pets plus the owner's buffs on allies. A pet that scales
  // with the player already has the player's % damage and conversions, the buffs' included.
  const petOwnerBag = petBag.clone();
  petOwnerBag.merge(allyBag);
  for (const [k, l] of allyBag.stats) if (!/^offensive\w*Modifier$/.test(k)) for (const c of l) playerDamageBag.add(k, c.value, c.source);
  for (const s of sorted) {
    if (!isSpawn(s.statRec) || s.unbound) continue;
    const r = s.statRec;
    const countParts: Contribution[] = [{ value: num(r.petLimit, s.level) || 1, source: { ...s.source, detail: `level ${s.level}` } }];
    for (const c of s.children) {
      const pl = num(c.statRec.petLimit, c.level);
      if (pl) countParts.push({ value: pl, source: { ...c.source, detail: `level ${c.level}` } });
    }
    const variants: PetVariant[] = [];
    const defs: { rec: string; weight: number }[] = [];
    for (const sfx of ['', '2', '3', '4', '5', '6']) {
      const p = str(r['spawnObjects' + sfx], s.level);
      if (!p) continue;
      const w = r['spawnObjectWeights' + sfx] === undefined ? (sfx === '' ? 1 : 0) : num(r['spawnObjectWeights' + sfx], s.level);
      if (w > 0 || sfx === '') defs.push({ rec: p.toLowerCase(), weight: w || 1 });
    }
    const wsum = defs.reduce((a, d) => a + d.weight, 0) || 1;
    let scalesWithPlayer = false;
    for (const d of defs) {
      const pr = db.get(d.rec);
      if (!pr) {
        warnings.push(`unknown pet record ${d.rec}`);
        continue;
      }
      if (pr._class === 'PetPlayerScaling') scalesWithPlayer = true;
      const ps = pr._class === 'PetPlayerScaling';
      variants.push(simulatePet(db, pr, d.weight / wsum, L, ps ? playerDamageBag : petOwnerBag, petSkillLevels, ps ? { cunPhys, cunDot, spiMag, spiDot, cun: cun.value, spi: spi.value, cunLabel: 'Player Cunning', spiLabel: 'Player Spirit' } : undefined));
    }
    if (!variants.length) continue;
    pets.push({
      skill: s.path,
      skillName: s.name,
      source: s.source,
      level: s.level,
      count: countParts.reduce((a, p) => a + p.value, 0),
      countParts,
      timeToLive: num(r.spawnObjectsTimeToLive, s.level) || undefined,
      cooldown: num(r.skillCooldownTime, s.level) || undefined,
      scalesWithPlayer,
      variants,
    });
  }

  // debuffs that sit on gear (not on a skill), for the character and as bonuses to all pets
  const gearDebuffs = (bag: Bag, owner: string, via: string) => {
    const bySource = new Map<string, Rec>();
    for (const [k, l] of bag.stats) {
      if (!k.startsWith('offensive')) continue;
      for (const c of l) {
        if (!['item', 'set'].includes(c.source.kind)) continue;
        const r = bySource.get(c.source.name) ?? {};
        r[k] = num(r[k]) + c.value;
        bySource.set(c.source.name, r);
      }
    }
    for (const [name, r] of bySource) {
      const effects = debuffEffects(r, 1, false);
      if (effects.length) debuffSources.push({ owner, name, via, effects });
    }
  };
  gearDebuffs(player, 'You', 'equipment');
  gearDebuffs(petBag, 'All pets', 'bonus to all pets');
  const seenPetDebuff = new Set<string>();
  for (const p of pets)
    for (const v of p.variants)
      for (const d of v.debuffs) {
        const k = `${d.owner}|${d.name}|${d.level}`;
        if (!seenPetDebuff.has(k)) debuffSources.push(d);
        seenPetDebuff.add(k);
      }

  const petBonuses: StatValue[] = petBag.keys().map((k) => {
    const kl = keyLabel(k);
    return stat(k, kl.label, kl.unit, petBag.sum(k), petBag.list(k));
  });

  const masteries = [...skills.values()].filter((s) => s.cls === 'Skill_Mastery').map((s) => s.name);
  return {
    name: build.name,
    level: L,
    className: db.tag(build.classTag) || masteries.join(' + '),
    difficulty: build.difficulty,
    sheet,
    resistances,
    damageBonuses,
    allStats,
    conversions: player.conversions.filter((c) => c.pct),
    items,
    sets,
    skills: skillViews,
    attacks,
    pets,
    petBonuses,
    petConversions: petOwnerBag.conversions.filter((c) => c.pct),
    petSummary: summarizePets(pets),
    allyBuffs: allyBag.keys().map((k) => {
      const kl = keyLabel(k);
      return stat(k, kl.label, kl.unit, allyBag.sum(k), allyBag.list(k));
    }),
    debuffs: summarizeDebuffs(debuffSources),
    skillBonus: {
      skills: bonuses.skills.reduce<Record<string, number>>((m, b) => ((m[b.skill.toLowerCase()] = (m[b.skill.toLowerCase()] ?? 0) + b.levels), m), {}),
      masteries: bonuses.masteries.reduce<Record<string, number>>((m, b) => {
        const dir = b.mastery.toLowerCase().replace(/\/[^/]+$/, '');
        m[dir] = (m[dir] ?? 0) + b.levels;
        return m;
      }, {}),
      all: bonuses.all.reduce((a, b) => a + b.levels, 0),
    },
    warnings,
  };
}

// ---------- shared pieces ----------

const bonusOf = (base: number, total: number) => (base > 0 ? (total / base - 1) * 100 : 0);

function addTypes(into: Map<string, PetDamageType>, types: PetDamageType[], weight: number): void {
  for (const t of types) {
    const e = into.get(t.type) ?? { type: t.type, base: 0, total: 0 };
    e.base += t.base * weight;
    e.total += t.total * weight;
    into.set(t.type, e);
  }
}

const sortedTypes = (m: Map<string, PetDamageType>) => [...m.values()].filter((t) => t.base || t.total).sort((a, b) => b.total - a.total);

/** Pet damage per summon skill and for all pets together, plus a health-weighted resistance profile. */
export function summarizePets(pets: PetView[]): PetSummary {
  const all = new Map<string, PetDamageType>();
  const res = new Map<string, { type: string; label: string; sum: number }>();
  let health = 0;
  const rows: PetSummaryRow[] = pets.map((p) => {
    const types = new Map<string, PetDamageType>();
    let hp = 0;
    let attackSpeed = 0;
    let attacksPerSecond = 0;
    for (const v of p.variants) {
      addTypes(types, v.damage, v.share);
      attackSpeed += v.attackSpeed * v.share;
      attacksPerSecond += v.attacksPerSecond * v.share;
      const vhp = v.stats.find((s) => s.key === 'characterLife')?.value ?? 0;
      hp += vhp * v.share;
      for (const r of v.resistances) {
        const e = res.get(r.type) ?? { type: r.type, label: r.label, sum: 0 };
        e.sum += r.value * vhp * v.share * p.count;
        res.set(r.type, e);
      }
    }
    const list = sortedTypes(types);
    addTypes(all, list, p.count);
    health += hp * p.count;
    const base = list.reduce((a, t) => a + t.base, 0);
    const total = list.reduce((a, t) => a + t.total, 0);
    return { skill: p.skill, name: p.skillName, count: p.count, health: hp, base, total, bonusPct: bonusOf(base, total), types: list, attackSpeed, attacksPerSecond };
  });
  // each conversion once, with the summons that have it (on any of their variants)
  const conv = new Map<string, PetConversion & { count: number }>();
  for (const p of pets) {
    const mine = new Set<string>();
    for (const v of p.variants) {
      for (const c of v.conversions ?? []) {
        if (!c.pct) continue;
        // two sources of different kinds can share a name
        const key = [c.from, c.to, c.pct, c.source.kind, c.source.name].join('|');
        if (mine.has(key)) continue;
        mine.add(key);
        const e = conv.get(key) ?? { from: c.from, to: c.to, pct: c.pct, source: c.source.name, pets: [], all: false, count: 0 };
        // counted by summon, named once: two summons can share a name
        e.count++;
        if (!e.pets.includes(p.skillName)) e.pets.push(p.skillName);
        conv.set(key, e);
      }
    }
  }
  const conversions = [...conv.values()].map(({ count, ...c }) => ({ ...c, all: count === pets.length })).sort((a, b) => Number(b.all) - Number(a.all) || b.pct - a.pct);
  const types = sortedTypes(all);
  const base = types.reduce((a, t) => a + t.base, 0);
  const total = types.reduce((a, t) => a + t.total, 0);
  return {
    rows,
    attacksPerSecond: rows.reduce((a, r) => a + r.attacksPerSecond * r.count, 0),
    base,
    total,
    bonusPct: bonusOf(base, total),
    types,
    health,
    resistances: health > 0 ? [...res.values()].map((r) => ({ type: r.type, label: r.label, value: r.sum / health })) : [],
    conversions,
  };
}

function join(a: string | undefined, b: string): string {
  return a ? `${a}, ${b}` : b;
}

/** Skills whose stats land on enemies (curses, resistance reduction), not on the character. */
function isDebuff(s: { rec: Rec; linked?: Rec }): boolean {
  return /^SkillBuff_Debuf/.test(str(s.linked?.Class)) || !!num(s.rec.debufSkill) || !!num(s.linked?.debufSkill);
}

function isSpawn(rec: Rec): boolean {
  return rec.spawnObjects !== undefined;
}

function hasCharacterStats(rec: Rec, db: GameDB): boolean {
  const b = new Bag();
  extractStats(rec, 1, { kind: 'skill', name: '' }, b);
  return b.stats.size > 0 || !!db.get(str(rec.petBonusName));
}

/** A record's file name made readable, for a skill the game gives no name: "summon_raven2.dbr" is "summon raven2". */
const fileName = (path: string) => (path.split('/').pop() ?? path).replace(/\.dbr$/i, '').replace(/_+/g, ' ').trim();

/**
 * A skill's name. A skill that works through a buff or a pet's skill may keep its name there, or
 * one record further on (a pet modifier points at the pet's skill, and that at its buff). Never a path.
 */
export function skillDisplayName(db: GameDB, path: string): string {
  let r = db.get(path);
  if (!r) return fileName(path);
  const first = r;
  for (let hop = 0; r && hop < 4; hop++) {
    const name = db.tag(r.skillDisplayName);
    if (name) return name;
    r = db.get(str(r.buffSkillName)) ?? db.get(str(r.petSkillName));
  }
  return str(first.FileDescription) || fileName(path);
}

function masteryName(db: GameDB, path: string): string {
  const m = path.match(/^(records\/skills\/playerclass(\d+)\/)/);
  if (!m) return 'Other';
  const r = db.get(`${m[1]}_classtraining_class${m[2]}.dbr`);
  return (r && db.tag(r.skillDisplayName)) || 'Other';
}

/** Flat damage in a bag as type -> [min, max] (elemental split evenly over fire, cold and lightning). */
function flatPool(bag: Bag): Map<string, Vec> {
  const out = new Map<string, Vec>();
  const add = (t: string, a: number, b: number) => {
    if (!a && !b) return;
    const v = out.get(t) ?? [0, 0];
    v[0] += a;
    v[1] += b;
    out.set(t, v);
  };
  for (const t of [...DAMAGE_TYPES, ...DOT_TYPES]) {
    const mn = bag.sum(`offensive${t}Min`) + bag.sum(`offensiveBase${t}Min`);
    const mx = bag.sum(`offensive${t}Max`) + bag.sum(`offensiveBase${t}Max`);
    add(t, mn, Math.max(mx, mn));
  }
  const emn = bag.sum('offensiveElementalMin');
  const emx = Math.max(bag.sum('offensiveElementalMax'), emn);
  for (const t of ELEMENTAL) add(t, emn / 3, emx / 3);
  return out;
}

/** % damage contributions for a type from a bag (type-specific, elemental, all damage). */
function bonusParts(bag: Bag, t: string): Contribution[] {
  const parts = [...bag.list(`offensive${t}Modifier`), ...bag.list('offensiveTotalDamageModifier')];
  if ((ELEMENTAL as readonly string[]).includes(t)) parts.push(...bag.list('offensiveElementalModifier'));
  return parts;
}

interface AttrBonus {
  cunPhys: number;
  cunDot: number;
  spiMag: number;
  spiDot: number;
  cun: number;
  spi: number;
  cunLabel: string;
  spiLabel: string;
}

function makeBonus(bag: Bag, a: AttrBonus): (t: string) => { pct: number; parts: Contribution[] } {
  const cache = new Map<string, { pct: number; parts: Contribution[] }>();
  return (t: string) => {
    let r = cache.get(t);
    if (r) return r;
    const parts = bonusParts(bag, t);
    const physical = t === 'Physical' || t === 'Pierce';
    const physDot = t === 'SlowPhysical' || t === 'SlowBleeding';
    const v = physical ? a.cunPhys : physDot ? a.cunDot : t.startsWith('Slow') ? a.spiDot : a.spiMag;
    const usesCun = physical || physDot;
    if (v) parts.push({ value: v, source: { kind: 'attribute', name: `${usesCun ? a.cunLabel : a.spiLabel} (${fmt(usesCun ? a.cun : a.spi)})` } });
    r = { pct: parts.reduce((s, p) => s + p.value, 0), parts };
    cache.set(t, r);
    return r;
  };
}

export function simulatePet(db: GameDB, pr: Rec, share: number, playerLevel: number, ownerBag: Bag, overrides: Map<string, { level: number; source: Source }>, ownerAttr?: AttrBonus): PetVariant {
  const formulas = db.get('records/game/combatformulas.dbr') ?? {};
  const name = db.tag(pr.description) || str(pr.FileDescription) || pr._path!.split('/').pop()!;
  const lvl = Math.max(1, Math.round(evalEquation(pr.charLevel, { charLevel: playerLevel, averagePlayerLevel: playerLevel }) || playerLevel));
  const vars = { charLevel: lvl, averagePlayerLevel: playerLevel };
  const bag = new Bag();
  const petSrc: Source = { kind: 'pet', name, detail: 'innate' };
  extractStats(pr, 1, petSrc, bag);
  const passives: PetVariant['passives'] = [];
  const attackSkills: { rec: Rec; level: number; name: string; path: string }[] = [];
  const debuffs: DebuffSource[] = [];
  // a creature waits between uses of its special attacks: that is their recharge when the skill has none
  const useDelay = new Map<string, number>();
  for (const n of ['', '2', '3', '4', '5', '6']) {
    const sp = str(pr[`specialAttack${n}SkillName`]).toLowerCase();
    if (sp) useDelay.set(sp, num(pr[`specialAttack${n}Delay`]));
  }
  for (let i = 1; i <= 40; i++) {
    const p = str(pr['skillName' + i]).toLowerCase();
    if (!p) continue;
    const ov = overrides.get(p);
    const level = ov ? ov.level : Math.floor(evalEquation(pr['skillLevel' + i], vars));
    if (level <= 0) continue;
    const sr = db.get(p);
    if (!sr) continue;
    const linked = db.get(str(sr.buffSkillName));
    const sname = skillDisplayName(db, p);
    const cls = str(sr.Class);
    const src: Source = ov ? { ...ov.source, detail: `level ${level}` } : { kind: 'petskill', name: sname, detail: `level ${level}` };
    const onEnemy = targetsEnemy(sr) || targetsEnemy(linked);
    const effects = [sr, linked].flatMap((r) => (r ? debuffEffects(r, level, onEnemy) : []));
    if (effects.length) debuffs.push({ owner: name, name: sname.replace(/^petskill_/, '').replace(/_/g, ' '), via: 'pet ability', level, effects, timing: debuffTiming([sr, linked], level, effects, { delay: useDelay.get(p) }) });
    if (cls === 'Skill_Passive' || cls === 'SkillBuff_Passive') {
      extractStats(sr, level, src, bag);
      passives.push({ name: sname, level, lines: recLines(sr, level, src) });
    } else if (/Toggled/.test(cls) && linked) {
      passives.push({ name: `${sname} (aura)`, level, lines: recLines(linked, level, src) });
    } else if (!/Spawn|Move|Evade/.test(cls)) {
      attackSkills.push({ rec: linked && sr.buffSkillName ? { ...linked, ...pickNonStat(sr) } : sr, level, name: sname, path: p });
    }
  }
  bag.merge(ownerBag);

  const bio = db.get(str(pr.characterAttributeEquations)) ?? {};
  const attrOf = (key: string, modKey: string) => (evalEquation(bio[key], vars) + bag.sum(key)) * (1 + bag.sum(modKey) / 100);
  const str_ = attrOf('characterStrength', 'characterStrengthModifier');
  const dex = attrOf('characterDexterity', 'characterDexterityModifier');
  const int = attrOf('characterIntelligence', 'characterIntelligenceModifier');
  const scaledStat = (key: string, modKey: string, label: string): StatValue => {
    const b = evalEquation(bio[key], vars);
    const flat = b + bag.sum(key);
    const mod = bag.sum(modKey);
    const value = flat * (1 + mod / 100);
    const parts: Contribution[] = [{ value: b, source: { kind: 'pet', name, detail: `base at level ${lvl}` } }, ...bag.list(key)];
    if (mod) parts.push({ value: value - flat, source: { kind: 'attribute', name: `+${fmt(mod)}% ${label}`, detail: bag.list(modKey).map((c) => `${c.source.name} ${fmt(c.value)}%`).join(', ') } });
    return stat(key, label, '', value, parts);
  };
  const speedStat = (key: string, label: string, baseRate: number): StatValue => {
    const parts = [...bag.list(key), ...bag.list('characterTotalSpeedModifier')];
    const pct = 100 + parts.reduce((a, p) => a + p.value, 0);
    return stat(key, label, '%', pct, [{ value: 100, source: { kind: 'base', name: 'Base' } }, ...parts], baseRate ? `base rate ${fmt(baseRate)}` : undefined);
  };
  const attackSpeed = speedStat('characterAttackSpeedModifier', 'Attack Speed', num(pr.characterAttackSpeed));
  const stats: StatValue[] = [
    stat('level', 'Level', '', lvl, []),
    scaledStat('characterLife', 'characterLifeModifier', 'Health'),
    scaledStat('characterOffensiveAbility', 'characterOffensiveAbilityModifier', 'Offensive Ability'),
    scaledStat('characterDefensiveAbility', 'characterDefensiveAbilityModifier', 'Defensive Ability'),
    stat('physique', 'Physique', '', str_, []),
    stat('cunning', 'Cunning', '', dex, []),
    stat('spirit', 'Spirit', '', int, []),
    attackSpeed,
    speedStat('characterSpellCastSpeedModifier', 'Casting Speed', num(pr.characterSpellCastSpeed)),
    speedStat('characterRunSpeedModifier', 'Movement Speed', 0),
    stat('offensiveCritDamageModifier', 'Crit Damage', '%', bag.sum('offensiveCritDamageModifier'), bag.list('offensiveCritDamageModifier')),
    stat('defensiveProtection', 'Armor', '', bag.sum('defensiveProtection') * (1 + bag.sum('defensiveProtectionModifier') / 100), bag.list('defensiveProtection')),
    stat('offensiveLifeLeechMin', 'Attack Damage Converted to Health', '%', bag.sum('offensiveLifeLeechMin'), bag.list('offensiveLifeLeechMin')),
  ].filter((s) => s.value || s.key === 'level');

  const resistances = ['Physical', 'Pierce', 'Fire', 'Cold', 'Lightning', 'Poison', 'Life', 'Aether', 'Chaos', 'Bleeding', 'Stun', 'Freeze', 'TotalSpeedResistance'].map((t) => {
    const parts = [...bag.list('defensive' + t)];
    if ((ELEMENTAL as readonly string[]).includes(t)) parts.push(...bag.list('defensiveElementalResistance'));
    return { type: t, label: keyLabel('defensive' + t).label, value: parts.reduce((a, p) => a + p.value, 0), parts };
  });

  // damage
  const cunPhys = evalEquation(formulas.physicalDamageEquation, { physicalDamageDV: 100, dexterityDV: dex }) - 100;
  const cunDot = evalEquation(formulas.physicalDurationDamageEquation, { physicalDamageDV: 100, dexterityDV: dex }) - 100;
  const spiMag = evalEquation(formulas.magicalDamageEquation, { magicalDamageDV: 100, intelligenceDV: int }) - 100;
  const spiDot = evalEquation(formulas.magicalDurationDamageEquation, { magicalDamageDV: 100, intelligenceDV: int }) - 100;
  const petBonus = makeBonus(bag, ownerAttr ?? { cunPhys, cunDot, spiMag, spiDot, cun: dex, spi: int, cunLabel: 'Pet Cunning', spiLabel: 'Pet Spirit' });
  const pool = flatPool(bag);
  const attacks: AttackView[] = [];
  const basic = runDamage(pool, [[], bag.conversions], petBonus);
  if (basic.lines.length) attacks.push({ name: 'Basic attack', weaponPct: 100, notes: ['100% of the pet\'s base damage'], damage: basic });
  const rate = (num(pr.characterAttackSpeed) || 1) * (attackSpeed.value / 100);
  // sustained damage per second by type: direct hits at `hits` per second, duration damage scaled by `dots`
  const perType = new Map<string, PetDamageType>();
  const addDps = (d: DamageResult, hits: number, dots: number) => {
    for (const l of d.lines) {
      const w = l.type.startsWith('Slow') ? dots : hits;
      const e = perType.get(l.type) ?? { type: l.type, base: 0, total: 0 };
      e.base += ((l.min + l.max) / 2) * w;
      e.total += ((l.finalMin + l.finalMax) / 2) * w;
      perType.set(l.type, e);
    }
  };
  addDps(basic, rate, 1);
  let attacksPerSecond = rate;
  const special = str(pr.specialAttackSkillName).toLowerCase();
  const defaultAttack = str(pr.attackSkillName).toLowerCase();
  const delay = num(pr.specialAttackDelay);
  for (const a of attackSkills) {
    const own = new Bag();
    const src: Source = { kind: 'petskill', name: a.name, detail: `level ${a.level}` };
    extractStats(a.rec, a.level, src, own);
    const weaponPct = num(a.rec.weaponDamagePct, a.level);
    const dmg = flatPool(own);
    for (const [t, v] of pool) {
      const d = dmg.get(t) ?? [0, 0];
      d[0] += (v[0] * weaponPct) / 100;
      d[1] += (v[1] * weaponPct) / 100;
      dmg.set(t, d);
    }
    if (!dmg.size) continue;
    const bonus = (t: string) => {
      const b = petBonus(t);
      const extra = bonusParts(own, t);
      return { pct: b.pct + extra.reduce((s, p) => s + p.value, 0), parts: [...b.parts, ...extra] };
    };
    const damage = runDamage(dmg, [own.conversions, bag.conversions], bonus);
    const isDefault = a.path === defaultAttack;
    const cd = num(a.rec.skillCooldownTime, a.level) || (a.path === special ? delay : 0);
    const notes: string[] = [];
    if (weaponPct) notes.push(`${fmt(weaponPct)}% of base damage`);
    const targets = num(a.rec.skillTargetNumber, a.level);
    if (targets > 1) notes.push(`up to ${targets} targets`);
    const radius = num(a.rec.skillTargetRadius, a.level);
    if (radius) notes.push(`${fmt(radius)}m radius`);
    if (cd) notes.push(`every ${fmt(cd)}s`);
    attacks.push({ name: a.name, record: a.path, level: a.level, weaponPct, cooldown: cd || undefined, notes, damage });
    if (cd) {
      addDps(damage, 1 / cd, Math.min(1, 3 / cd));
      attacksPerSecond += 1 / cd;
    }
    else if (isDefault) {
      if (weaponPct) addDps(basic, -rate, -1); // replaces the plain basic attack
      addDps(damage, rate, 1);
    }
  }
  const damage = sortedTypes(perType);
  const dps = damage.reduce((a, t) => a + t.total, 0);
  return { record: pr._path!, name, share, level: lvl, stats, resistances, attacks, dpsEstimate: dps, damage, attackSpeed: attackSpeed.value, attacksPerSecond, passives, debuffs, conversions: bag.conversions.filter((c) => c.pct) };
}

/** Timing / targeting fields of a skill record (kept when its stats come from a linked buff record). */
function pickNonStat(rec: Rec): Rec {
  const out: Rec = {};
  for (const k of ['skillCooldownTime', 'skillTargetNumber', 'skillTargetRadius', 'weaponDamagePct', 'skillActiveDuration']) if (rec[k] !== undefined) out[k] = rec[k];
  return out;
}

export { at };
