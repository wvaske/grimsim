import type { Rec } from './arz.ts';
import { cleanText, num, str, type GameDB } from './gamedb.ts';
import { Bag } from './engine/bag.ts';
import { extractStats } from './engine/collect.ts';
import { PET_SUMMON_CLASS } from './devosearch.ts';
import { targetsEnemy } from './engine/debuffs.ts';
import { bagLines, MODIFIER_CLASS, skillDisplayName, skillLines, summonAbilities } from './engine/sim.ts';
import { bagAttrs, groupAttrs, recAttrs, skillAttrs, type Attrs } from './items.ts';

/** Mastery level that unlocks each skill tier (tier 1 first). */
const TIER_LEVEL = [1, 5, 10, 15, 20, 25, 32, 40, 50];

export interface SkillNode {
  record: string;
  name: string;
  description: string;
  icon: string;
  x: number;
  y: number;
  circular: boolean;
  maxLevel: number;
  ultimateLevel: number;
  /** Mastery level needed before points can go in. */
  masteryLevel: number;
  cls: string;
  /** For a modifier or transmuter: the skill it changes, which needs a point first. */
  parent?: string;
  /** What the skill does with one point in it, and what it gives all pets. */
  preview: string[];
  petPreview: string[];
}

export interface MasteryLayout {
  /** The mastery's own skill record (the mastery bar). */
  record: string;
  name: string;
  maxLevel: number;
  background: string;
  bar: { image: string; x: number; y: number };
  skills: SkillNode[];
}

export interface StarNode {
  record: string;
  x: number;
  y: number;
  /** Index (in this constellation) of the star that must be taken first. */
  after?: number;
  lines: string[];
  petLines: string[];
  /** Name of the celestial power this star grants. */
  power?: string;
  icon?: string;
  /** Highest level the celestial power can reach. */
  powerMaxLevel?: number;
  /** What the power is: the game's own words for it, and its numbers at its highest level (and what it gives pets). */
  powerDescription?: string;
  powerLines?: string[];
  powerPetLines?: string[];
  /** An attack, something cast on the character (a buff, a shield, a heal), or a summon. */
  powerKind?: PowerKind;
  /** The game lets the power be bound to a skill that summons a pet: the pet then sets it off. */
  powerOnPets?: boolean;
}

export type PowerKind = 'attack' | 'buff' | 'summon';
export const POWER_KINDS: readonly PowerKind[] = ['attack', 'buff', 'summon'];

export interface Constellation {
  name: string;
  image: string;
  x: number;
  y: number;
  requires: Record<string, number>;
  grants: Record<string, number>;
  stars: StarNode[];
  /** What a search looks at, by attribute id as for items: the bonuses of all its stars together, and its celestial power at its highest level. */
  attrs: { stars?: Attrs; power?: Attrs };
}

export interface DevotionLayout {
  affinities: string[];
  constellations: Constellation[];
}

const linkedSkill = (db: GameDB, r: Rec | undefined): Rec | undefined => (r ? (db.get(str(r.buffSkillName)) ?? db.get(str(r.petSkillName))) : undefined);

/** Skill panels of every mastery, laid out as the game draws them. */
export function masteryLayouts(db: GameDB): MasteryLayout[] {
  const master = db.get('records/ui/skills/skills_mastertable.dbr');
  if (!master) return [];
  const out: MasteryLayout[] = [];
  for (let i = 1; i <= 40; i++) {
    const table = db.get(str(master[`skillCtrlPane${i}`]));
    if (!table) continue;
    const buttons = Array.isArray(table.tabSkillButtons) ? table.tabSkillButtons.map(String) : [str(table.tabSkillButtons)];
    const bar = db.get(str(table.masteryBar));
    const layout: MasteryLayout = {
      record: '',
      name: db.tag(table.skillTabTitle) || `Mastery ${i}`,
      maxLevel: 50,
      background: str(db.get(str(table.skillPaneBaseBitmap))?.bitmapName),
      bar: { image: str(bar?.bitmapFullName), x: num(bar?.bitmapPositionX), y: num(bar?.bitmapPositionY) },
      skills: [],
    };
    for (const b of buttons) {
      const ui = db.get(b);
      const path = str(ui?.skillName).toLowerCase();
      const rec = db.get(path);
      if (!ui || !rec) continue;
      // a pet modifier points at a pet skill, which may in turn point at its buff: the first record that has a field wins
      const linked = linkedSkill(db, rec);
      const chain = [rec, linked, linkedSkill(db, linked)].filter((r): r is Rec => !!r);
      const first = (key: string) => chain.find((r) => r[key] !== undefined && r[key] !== '' && r[key] !== 0)?.[key];
      if (/_classtraining_/.test(path)) {
        layout.record = path;
        layout.maxLevel = num(rec.skillMaxLevel) || 50;
        continue;
      }
      const preview = skillLines(db, rec, 1, { kind: 'skill', name: '' });
      layout.skills.push({
        record: path,
        name: skillDisplayName(db, path),
        description: cleanText(chain.map((r) => db.tag(r.skillBaseDescription)).find(Boolean) ?? ''),
        icon: str(first('skillUpBitmapName')),
        x: num(ui.bitmapPositionX),
        y: num(ui.bitmapPositionY),
        circular: !!num(ui.isCircular),
        maxLevel: num(first('skillMaxLevel')) || 1,
        ultimateLevel: num(first('skillUltimateLevel')),
        masteryLevel: TIER_LEVEL[Math.max(1, Math.min(9, num(first('skillTier')) || 1)) - 1],
        cls: str(linked?.Class) || str(rec.Class),
        preview: preview.lines,
        petPreview: preview.petLines,
      });
    }
    if (!layout.record) continue;
    // the class tree lists each modifier right after the skill it changes
    const tree = db.get(layout.record.replace('_classtraining_', '_classtree_'));
    const shown = new Map(layout.skills.map((k) => [k.record, k]));
    let last: string | undefined;
    for (let n = 1; tree && n <= 80; n++) {
      const p = str(tree['skillName' + n]).toLowerCase();
      if (!p) continue;
      if (MODIFIER_CLASS.test(db.classOf(p) ?? '')) {
        const node = shown.get(p);
        if (node && last) node.parent = last;
      } else last = p;
    }
    out.push(layout);
  }
  return out;
}

/** Character level a power's summon is shown at: its abilities can grow with the character. */
const POWER_SHOWN_AT = 100;

/** Highest level of a celestial power: it grows by experience, one level for each step of its experience table. */
function powerTop(rec: Rec | undefined, linked: Rec | undefined): number {
  const steps = [rec?.skillExperienceLevels, linked?.skillExperienceLevels].find((x) => Array.isArray(x));
  return (Array.isArray(steps) ? steps.length : 0) || num(rec?.skillMaxLevel) || num(linked?.skillMaxLevel) || 1;
}

/**
 * Whether a celestial power may sit on a pet summon. The game lists, on the power or on the buff it
 * works through, a template for each kind of skill it can be bound to.
 */
function bindsToPets(db: GameDB, rec: Rec, linked: Rec | undefined): boolean {
  const list = [rec.skillTemplates, linked?.skillTemplates].find((x) => x !== undefined && x !== '');
  return (Array.isArray(list) ? list : list ? [list] : []).some((t) => PET_SUMMON_CLASS.test(str(db.get(str(t))?.Class)));
}

/** The devotion map: constellations, their stars and the links between them. */
export function devotionLayout(db: GameDB): DevotionLayout {
  const master = db.get('records/ui/skills/devotion/devotion_mastertable.dbr');
  const out: DevotionLayout = { affinities: [], constellations: [] };
  if (!master) return out;
  const affinities = new Set<string>();
  for (let i = 1; i <= 400; i++) {
    const c = db.get(str(master[`devotionConstellation${i}`]));
    if (!c) continue;
    const bg = db.get(str(c.constellationBackground));
    const con: Constellation = { name: db.tag(c.constellationDisplayTag) || str(c.FileDescription), image: str(bg?.bitmapName), x: num(bg?.bitmapPositionX), y: num(bg?.bitmapPositionY), requires: {}, grants: {}, stars: [], attrs: {} };
    for (let a = 1; a <= 5; a++) {
      const need = str(c[`affinityRequiredName${a}`]);
      if (need) con.requires[need] = num(c[`affinityRequired${a}`]);
      const give = str(c[`affinityGivenName${a}`]);
      if (give) con.grants[give] = num(c[`affinityGiven${a}`]);
      if (need) affinities.add(need);
      if (give) affinities.add(give);
    }
    const allStars = new Bag();
    const allPets = new Bag();
    for (let s = 1; s <= 20; s++) {
      const ui = db.get(str(c[`devotionButton${s}`]));
      if (!ui) break;
      const path = str(ui.skillName).toLowerCase();
      const rec = db.get(path);
      const linked = linkedSkill(db, rec);
      const src = { kind: 'devotion' as const, name: con.name };
      const bag = new Bag();
      const pet = new Bag();
      let power: string | undefined;
      let told: Pick<StarNode, 'powerDescription' | 'powerLines' | 'powerPetLines' | 'powerKind' | 'powerOnPets'> = {};
      if (rec) {
        const passive = str(rec.Class) === 'Skill_Passive';
        if (passive) {
          extractStats(rec, 1, src, bag);
          extractStats(rec, 1, src, allStars);
          const pb = db.get(str(rec.petBonusName));
          if (pb) extractStats(pb, 1, src, pet);
          if (pb) extractStats(pb, 1, src, allPets);
        } else {
          power = db.tag(rec.skillDisplayName) || db.tag(linked?.skillDisplayName) || str(rec.FileDescription);
          const top = powerTop(rec, linked);
          const { lines, petLines } = skillLines(db, rec, top, src, POWER_SHOWN_AT);
          const cls = str(rec.Class);
          told = {
            powerDescription: cleanText(db.tag(rec.skillBaseDescription) || db.tag(linked?.skillBaseDescription) || ''),
            powerLines: lines,
            powerPetLines: petLines,
            powerKind: /SpawnPet/.test(cls) ? 'summon' : /Attack/.test(cls) ? 'attack' : 'buff',
            powerOnPets: bindsToPets(db, rec, linked),
          };
          const of: Attrs = (con.attrs.power ??= {});
          skillAttrs(db, rec, top, of);
          // what its summon does: an attack or an aura on enemies lands on them, the rest is the summon's own
          for (const a of summonAbilities(db, rec, top, POWER_SHOWN_AT)) for (const r of [a.rec, a.buff]) if (r) recAttrs(r, a.level, a.onEnemies || targetsEnemy(a.rec), of);
        }
      }
      const link = num(c[`devotionLinks${s}`]);
      con.stars.push({
        record: path,
        x: num(ui.bitmapPositionX),
        y: num(ui.bitmapPositionY),
        after: link > 0 ? link - 1 : undefined,
        lines: bagLines(bag),
        petLines: bagLines(pet),
        power,
        icon: power ? str(rec?.skillUpBitmapName) || str(linked?.skillUpBitmapName) : undefined,
        powerMaxLevel: power ? powerTop(rec, linked) : undefined,
        ...told,
      });
    }
    const ofStars: Attrs = {};
    bagAttrs(allStars, false, ofStars, '');
    bagAttrs(allPets, false, ofStars, 'pet:');
    if (Object.keys(ofStars).length) con.attrs.stars = ofStars;
    if (con.stars.length) out.constellations.push(con);
  }
  groupAttrs(out.constellations.flatMap((c) => [c.attrs.stars, c.attrs.power].filter((a): a is Attrs => !!a)));
  out.affinities = [...affinities];
  return out;
}
