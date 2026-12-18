import type { GameDB } from './gamedb.ts';
import { simulate, type SimResult } from './engine/sim.ts';
import type { Build } from './engine/types.ts';
import { masteryLayouts, type MasteryLayout, type SkillNode } from './layout.ts';

/** Points taken from one skill and put in another. */
export interface SkillMove {
  from: string;
  fromName: string;
  to: string;
  toName: string;
  points: number;
}

export interface Rebalanced {
  /** The build with the points moved. */
  build: Build;
  sim: SimResult;
  moves: SkillMove[];
  /** Points that were past a cap. */
  freed: number;
  /** Of those, the points nothing on the list had room for; they are put back where they were. */
  left: number;
}

/** A skill with more levels than its cap lets it use, and how many invested points that wastes. */
export interface OverCap {
  record: string;
  name: string;
  /** Points that can come out: the levels past the cap, but always leaving one point in the skill. */
  points: number;
}

const layoutsOf = new WeakMap<GameDB, MasteryLayout[]>();
function layouts(db: GameDB): MasteryLayout[] {
  let l = layoutsOf.get(db);
  if (!l) layoutsOf.set(db, (l = masteryLayouts(db)));
  return l;
}

/** Skills of the simulated build that gear has taken past their cap. */
export function overCap(sim: SimResult): OverCap[] {
  const out: OverCap[] = [];
  for (const s of sim.skills) {
    // only skills with points of the build's own in them: not mastery bars, stars or what items grant
    if (s.base <= 1 || s.cls === 'Skill_Mastery' || s.group === 'Devotion' || s.group === 'Granted by items') continue;
    const want = s.levelParts.reduce((a, p) => a + p.value, 0);
    const points = Math.min(want - s.cap, s.base - 1);
    if (points > 0) out.push({ record: s.record, name: s.name, points });
  }
  return out;
}

/** The levels gear adds to a skill. */
function bonusOn(sim: SimResult, record: string): number {
  const r = record.toLowerCase();
  return (sim.skillBonus.skills[r] ?? 0) + (sim.skillBonus.masteries[r.replace(/\/[^/]+$/, '')] ?? 0) + sim.skillBonus.all;
}

/**
 * Move the points that gear has pushed past a skill's cap to the skills on the build's priority
 * list, in order. A skill takes points up to what can be put in it, and no further than its cap
 * with the gear's bonus counted. It must be open: its mastery high enough, and for a modifier a
 * point in the skill it changes. Only over-cap points move; nothing else is taken from any skill.
 * Undefined when the build has no list or nothing moves.
 */
export function rebalance(db: GameDB, build: Build, sim: SimResult = simulate(db, build)): Rebalanced | undefined {
  const list = build.skillPriority ?? [];
  if (!list.length) return undefined;
  const over = overCap(sim);
  if (!over.length) return undefined;

  const skills = { ...build.skills };
  const keyOf = (record: string) => {
    const r = record.toLowerCase();
    return Object.keys(skills).find((k) => k.toLowerCase() === r) ?? record;
  };
  const has = (record: string) => skills[keyOf(record)] ?? 0;
  const nodes = new Map<string, { node?: SkillNode; layout: MasteryLayout }>();
  for (const l of layouts(db)) {
    nodes.set(l.record.toLowerCase(), { layout: l });
    for (const n of l.skills) nodes.set(n.record.toLowerCase(), { node: n, layout: l });
  }

  // the pool, remembering where each point came from
  const pool = over.map((o) => ({ ...o }));
  const freed = pool.reduce((a, o) => a + o.points, 0);
  for (const o of over) skills[keyOf(o.record)] -= o.points;
  const fromOver = new Set(over.map((o) => o.record.toLowerCase()));

  const moves: SkillMove[] = [];
  const seen = new Set<string>();
  for (const record of list) {
    const r = record.toLowerCase();
    const at = nodes.get(r);
    // once each; a skill that was itself over its cap has no room by definition
    if (!at || seen.has(r) || fromOver.has(r)) continue;
    seen.add(r);
    const { node, layout } = at;
    const bar = has(layout.record);
    if (bar <= 0) continue;
    let room: number;
    if (!node) room = layout.maxLevel - bar;
    else {
      if (bar < node.masteryLevel) continue;
      if (node.parent && has(node.parent) <= 0) continue;
      const mine = has(node.record);
      room = Math.min(node.maxLevel - mine, (node.ultimateLevel || node.maxLevel) - mine - bonusOn(sim, node.record));
    }
    while (room > 0 && pool.length) {
      const src = pool[0];
      const n = Math.min(room, src.points);
      const k = keyOf(node?.record ?? layout.record);
      skills[k] = (skills[k] ?? 0) + n;
      moves.push({ from: src.record, fromName: src.name, to: node?.record ?? layout.record, toName: node?.name ?? layout.name, points: n });
      room -= n;
      src.points -= n;
      if (!src.points) pool.shift();
    }
    if (!pool.length) break;
  }
  // what found no home goes back: the build never ends up with fewer points spent
  const left = pool.reduce((a, o) => a + o.points, 0);
  for (const o of pool) skills[keyOf(o.record)] += o.points;
  if (!moves.length) return undefined;
  const next: Build = { ...build, skills };
  return { build: next, sim: simulate(db, next), moves, freed, left };
}

/** What a page needs of a rebalance: the numbers with the points moved, and what moved. Undefined when nothing does. */
export function movedOf(db: GameDB, build: Build, sim: SimResult): { sim: SimResult; moves: SkillMove[]; left: number } | undefined {
  const m = rebalance(db, build, sim);
  return m && { sim: m.sim, moves: m.moves, left: m.left };
}
