import type { SimResult } from './engine/sim.ts';

/** The numbers an item swap is judged by. */
export interface Metrics {
  /** Damage per second of the character's best attack with a known rate (procs left out). */
  own: number;
  /** All summoned pets together, per second. */
  pets: number;
  health: number;
  oa: number;
  da: number;
  armor: number;
  /** Effective resistance by type, after the cap and the difficulty penalty. */
  resist: Record<string, number>;
}

export const RESIST_ORDER = ['Fire', 'Cold', 'Lightning', 'Poison', 'Pierce', 'Bleeding', 'Life', 'Aether', 'Chaos', 'Physical'] as const;

export function metricsOf(sim: SimResult): Metrics {
  const sheet = new Map(sim.sheet.flatMap((s) => s.stats).map((s) => [s.key, s.value]));
  const resist: Record<string, number> = {};
  for (const r of sim.resistances) if ((RESIST_ORDER as readonly string[]).includes(r.type)) resist[r.type] = r.effective;
  return {
    own: Math.max(0, ...sim.attacks.filter((a) => !a.ceiling && a.dps !== undefined).map((a) => a.dps!)),
    pets: sim.petSummary.total,
    health: sheet.get('health') ?? 0,
    oa: sheet.get('oa') ?? 0,
    da: sheet.get('da') ?? 0,
    armor: sheet.get('armor') ?? 0,
    resist,
  };
}

export type Verdict = 'better' | 'worse' | 'mixed' | 'same';

const pct = (after: number, before: number) => (before > 0 ? (after / before - 1) * 100 : after > 0 ? 100 : 0);

/** How wearing something changes the numbers: up in any, down in any. */
export function judge(now: Metrics, after: Metrics): { score: number; verdict: Verdict } {
  const changes = [pct(after.own, now.own), pct(after.pets, now.pets), pct(after.health, now.health), pct(after.oa, now.oa), pct(after.da, now.da), pct(after.armor, now.armor)];
  for (const t of RESIST_ORDER) changes.push((after.resist[t] ?? 0) - (now.resist[t] ?? 0));
  const up = changes.some((c) => c > 0.05);
  const down = changes.some((c) => c < -0.05);
  const resistChange = RESIST_ORDER.reduce((a, t) => a + (after.resist[t] ?? 0) - (now.resist[t] ?? 0), 0);
  return { score: pct(after.own + after.pets, now.own + now.pets) + changes[2] + resistChange / 4, verdict: up && down ? 'mixed' : up ? 'better' : down ? 'worse' : 'same' };
}

/** How a change of gear moves the levels of the skills the build has points in. */
export interface SkillPoints {
  /** Levels gained and lost, each summed over those skills. Levels above a skill's cap do not count. */
  gained: number;
  lost: number;
  changes: { name: string; from: number; to: number }[];
}

/**
 * Skill levels gained and lost between two simulations of the same build with other gear:
 * only skills with points put into them, by their level after every bonus and the cap.
 */
export function skillPointChange(now: SimResult, after: SimResult): SkillPoints {
  const before = new Map(now.skills.map((s) => [s.record, s]));
  const out: SkillPoints = { gained: 0, lost: 0, changes: [] };
  for (const s of after.skills) {
    const b = before.get(s.record);
    if (!b || s.base <= 0 || s.level === b.level) continue;
    if (s.level > b.level) out.gained += s.level - b.level;
    else out.lost += b.level - s.level;
    out.changes.push({ name: s.name, from: b.level, to: s.level });
  }
  out.changes.sort((x, y) => y.to - y.from - (x.to - x.from) || x.name.localeCompare(y.name));
  return out;
}
