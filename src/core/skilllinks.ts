import type { SkillNode } from './layout.ts';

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
