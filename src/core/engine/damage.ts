import type { Contribution, Conversion, Source } from './types.ts';
import { BASE_OF, DOT_OF, ELEMENTAL } from './types.ts';

/** [min, max] */
export type Vec = [number, number];

export interface Flow {
  /** 0 = skill-specific conversion, 1 = global conversion (gear, buffs, pet bonuses). */
  stage: number;
  from: string;
  to: string;
  /** Effective percentage of the source type that was converted (after normalising totals above 100%). */
  pct: number;
  min: number;
  max: number;
  /** Average converted amount after the target type's damage bonuses. */
  finalAvg: number;
  /** What the same amount would have dealt had it stayed the source type. */
  unconvertedAvg: number;
  source: Source;
}

export interface DamageLine {
  type: string;
  /** Before any conversion. */
  baseMin: number;
  baseMax: number;
  /** After conversion, before % bonuses. */
  min: number;
  max: number;
  /** Total % bonus applied to this type. */
  pct: number;
  pctParts: Contribution[];
  finalMin: number;
  finalMax: number;
}

export interface DamageResult {
  lines: DamageLine[];
  flows: Flow[];
  /** Direct (non duration) damage per hit after bonuses. */
  totalMin: number;
  totalMax: number;
  /** Duration damage per second after bonuses. */
  dotPerSecond: number;
}

const isElemental = (t: string) => (ELEMENTAL as readonly string[]).includes(t);

/** Rules of one stage that apply to damage of type `t`, as [target type, pct, source]. */
function rulesFor(t: string, stage: Conversion[]): [string, number, Source][] {
  const out: [string, number, Source][] = [];
  const dot = BASE_OF[t];
  const baseType = dot ?? t;
  for (const c of stage) {
    for (const from of c.from.split(';')) {
      if (!(from === baseType || (from === 'Elemental' && isElemental(baseType)))) continue;
      const targets = c.to === 'Elemental' ? [...ELEMENTAL] : [c.to];
      for (const to0 of targets) {
        // duration damage follows its base type to the target's duration counterpart, when there is one
        const to = dot ? DOT_OF[to0] : to0;
        if (!to || to === t) continue;
        out.push([to, c.pct / targets.length, c.source]);
      }
    }
  }
  return out;
}

/**
 * Run flat damage through conversion stages and then apply % bonuses.
 * Within a stage, conversions of one type that total more than 100% are scaled down
 * proportionally. Damage converted in a stage is not converted again by the same stage.
 */
export function runDamage(base: Map<string, Vec>, stages: Conversion[][], bonus: (type: string) => { pct: number; parts: Contribution[] }): DamageResult {
  let cur = new Map<string, Vec>();
  for (const [t, v] of base) if (v[0] || v[1]) cur.set(t, [v[0], v[1]]);
  const flows: Flow[] = [];
  stages.forEach((stage, si) => {
    if (!stage.length) return;
    const next = new Map<string, Vec>();
    const put = (t: string, a: number, b: number) => {
      const v = next.get(t);
      if (v) {
        v[0] += a;
        v[1] += b;
      } else next.set(t, [a, b]);
    };
    for (const [t, v] of cur) {
      const rules = rulesFor(t, stage);
      const total = rules.reduce((s, r) => s + r[1], 0);
      const scale = total > 100 ? 100 / total : 1;
      let keep = 1;
      for (const [to, pct, source] of rules) {
        const f = (pct * scale) / 100;
        keep -= f;
        put(to, v[0] * f, v[1] * f);
        flows.push({ stage: si, from: t, to, pct: pct * scale, min: v[0] * f, max: v[1] * f, finalAvg: 0, unconvertedAvg: 0, source });
      }
      if (keep > 1e-9) put(t, v[0] * keep, v[1] * keep);
    }
    cur = next;
  });
  const types = new Set([...base.keys(), ...cur.keys()]);
  const lines: DamageLine[] = [];
  let totalMin = 0;
  let totalMax = 0;
  let dotPerSecond = 0;
  const mult = new Map<string, number>();
  for (const t of types) {
    const b = base.get(t) ?? [0, 0];
    const v = cur.get(t) ?? [0, 0];
    if (!b[0] && !b[1] && !v[0] && !v[1]) continue;
    const { pct, parts } = bonus(t);
    const m = 1 + pct / 100;
    mult.set(t, m);
    lines.push({ type: t, baseMin: b[0], baseMax: b[1], min: v[0], max: v[1], pct, pctParts: parts, finalMin: v[0] * m, finalMax: v[1] * m });
    if (t.startsWith('Slow')) dotPerSecond += ((v[0] + v[1]) / 2) * m;
    else {
      totalMin += v[0] * m;
      totalMax += v[1] * m;
    }
  }
  for (const f of flows) {
    const avg = (f.min + f.max) / 2;
    f.finalAvg = avg * (mult.get(f.to) ?? 1 + bonus(f.to).pct / 100);
    f.unconvertedAvg = avg * (mult.get(f.from) ?? 1 + bonus(f.from).pct / 100);
  }
  lines.sort((a, b) => b.finalMin + b.finalMax - (a.finalMin + a.finalMax));
  return { lines, flows, totalMin, totalMax, dotPerSecond };
}
