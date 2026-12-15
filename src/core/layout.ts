import type { Rec } from './arz.ts';
import { cleanText, num, str, type GameDB } from './gamedb.ts';
import { Bag } from './engine/bag.ts';
import { extractStats } from './engine/collect.ts';
import { bagLines, MODIFIER_CLASS } from './engine/sim.ts';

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
}

export interface Constellation {
  name: string;
  image: string;
  x: number;
  y: number;
  requires: Record<string, number>;
  grants: Record<string, number>;
  stars: StarNode[];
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
      layout.skills.push({
        record: path,
        name: chain.map((r) => db.tag(r.skillDisplayName)).find(Boolean) || path,
        description: cleanText(chain.map((r) => db.tag(r.skillBaseDescription)).find(Boolean) ?? ''),
        icon: str(first('skillUpBitmapName')),
        x: num(ui.bitmapPositionX),
        y: num(ui.bitmapPositionY),
        circular: !!num(ui.isCircular),
        maxLevel: num(first('skillMaxLevel')) || 1,
        ultimateLevel: num(first('skillUltimateLevel')),
        masteryLevel: TIER_LEVEL[Math.max(1, Math.min(9, num(first('skillTier')) || 1)) - 1],
        cls: str(linked?.Class) || str(rec.Class),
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
    const con: Constellation = { name: db.tag(c.constellationDisplayTag) || str(c.FileDescription), image: str(bg?.bitmapName), x: num(bg?.bitmapPositionX), y: num(bg?.bitmapPositionY), requires: {}, grants: {}, stars: [] };
    for (let a = 1; a <= 5; a++) {
      const need = str(c[`affinityRequiredName${a}`]);
      if (need) con.requires[need] = num(c[`affinityRequired${a}`]);
      const give = str(c[`affinityGivenName${a}`]);
      if (give) con.grants[give] = num(c[`affinityGiven${a}`]);
      if (need) affinities.add(need);
      if (give) affinities.add(give);
    }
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
      if (rec) {
        const passive = str(rec.Class) === 'Skill_Passive';
        if (passive) {
          extractStats(rec, 1, src, bag);
          const pb = db.get(str(rec.petBonusName));
          if (pb) extractStats(pb, 1, src, pet);
        } else power = db.tag(rec.skillDisplayName) || db.tag(linked?.skillDisplayName) || str(rec.FileDescription);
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
        powerMaxLevel: power ? num(rec?.skillMaxLevel) || num(linked?.skillMaxLevel) || 1 : undefined,
      });
    }
    if (con.stars.length) out.constellations.push(con);
  }
  out.affinities = [...affinities];
  return out;
}

/** Half the size of a skill button, to find its centre. */
const HALF = 20;

export interface SkillLink {
  to: SkillNode;
  base: SkillNode;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * The lines between a skill and the skills that need it, between button centres. Modifiers in the
 * base skill's row are joined one to the next, as the game draws them; one that sits above or
 * below the row (a transmuter) drops straight onto the row's line, or goes to the nearest skill
 * in the row when the line does not reach that far.
 */
export function skillLinks(skills: SkillNode[]): SkillLink[] {
  const byRecord = new Map(skills.map((s) => [s.record, s]));
  const groups = new Map<SkillNode, SkillNode[]>();
  for (const s of skills) {
    const base = s.parent ? byRecord.get(s.parent) : undefined;
    if (!base || base === s) continue;
    const g = groups.get(base);
    if (g) g.push(s);
    else groups.set(base, [s]);
  }
  const out: SkillLink[] = [];
  const c = (v: number) => v + HALF;
  for (const [base, kids] of groups) {
    const row = [base, ...kids.filter((k) => Math.abs(k.y - base.y) <= HALF)].sort((a, b) => a.x - b.x);
    for (let i = 1; i < row.length; i++) {
      // the base may sit in the middle of its row: each line belongs to the skill farther from it
      const to = row.indexOf(base) < i ? row[i] : row[i - 1];
      const from = to === row[i] ? row[i - 1] : row[i];
      out.push({ to, base, x1: c(from.x), y1: c(from.y), x2: c(to.x), y2: c(to.y) });
    }
    for (const k of kids) {
      if (row.includes(k)) continue;
      if (k.x >= row[0].x && k.x <= row[row.length - 1].x) out.push({ to: k, base, x1: c(k.x), y1: c(base.y), x2: c(k.x), y2: c(k.y) });
      else {
        const near = row.reduce((a, b) => (Math.abs(b.x - k.x) < Math.abs(a.x - k.x) ? b : a));
        out.push({ to: k, base, x1: c(near.x), y1: c(near.y), x2: c(k.x), y2: c(k.y) });
      }
    }
  }
  return out;
}
