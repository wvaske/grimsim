import type { SimResult } from '../../src/core/engine/sim.ts';
import type { Build } from '../../src/core/engine/types.ts';

/** One line of the comparison that is words rather than a number: what each column has there. */
export interface TextRow {
  group: 'Equipment' | 'Skills' | 'Devotions';
  /** A heading inside the group: the class a skill belongs to. */
  sub?: string;
  label: string;
  /** One per column: the main text and a smaller line under it. Empty text means the column has nothing there. */
  cells: { text: string; small?: string }[];
  /** Whether any column differs from the first. */
  differs: boolean;
}

export interface Side {
  sim: SimResult;
  build: Build;
}

/** A constellation as the comparison needs it. */
export interface Stars {
  name: string;
  stars: { record: string }[];
}

const SLOT_ORDER: [string, string][] = [
  ['head', 'Head'],
  ['shoulders', 'Shoulders'],
  ['chest', 'Chest'],
  ['hands', 'Hands'],
  ['waist', 'Waist'],
  ['legs', 'Legs'],
  ['feet', 'Feet'],
  ['amulet', 'Amulet'],
  ['ring1', 'Ring 1'],
  ['ring2', 'Ring 2'],
  ['medal', 'Medal'],
  ['relic', 'Relic'],
  ['mainhand', 'Main Hand'],
  ['offhand', 'Off Hand'],
];

const same = (cells: { text: string; small?: string }[]) => cells.every((c) => c.text === cells[0].text && (c.small ?? '') === (cells[0].small ?? ''));

/** The points a build has put in a record, whatever the case of its name. */
function invested(build: Build, record: string): number {
  const v = build.skills[record];
  if (v !== undefined) return v;
  const lower = record.toLowerCase();
  const k = Object.keys(build.skills).find((x) => x.toLowerCase() === lower);
  return k ? build.skills[k] : 0;
}

/**
 * What the columns wear, which skills they have points in and which constellations they have taken,
 * as rows to set side by side. Skills are matched by record, so the same skill lines up across builds.
 */
export function textRows(sides: Side[], constellations: Stars[]): TextRow[] {
  const out: TextRow[] = [];
  if (!sides.length) return out;

  for (const [slot, label] of SLOT_ORDER) {
    const cells = sides.map(({ sim }) => {
      const it = sim.items.find((i) => i.slot === slot);
      if (!it) return { text: '' };
      // the item itself is the first part: what is set in it (component, augment) goes underneath
      const extra = it.parts.filter((p) => /component|augment|enchant/i.test(p.role)).map((p) => p.name).filter(Boolean);
      return { text: it.name, small: extra.join(' · ') || undefined };
    });
    if (cells.some((c) => c.text)) out.push({ group: 'Equipment', label, cells, differs: !same(cells) });
  }

  // skills in the order the first column that has them lists them, class by class
  const order: { record: string; name: string; group: string }[] = [];
  const seen = new Set<string>();
  for (const { sim } of sides)
    for (const s of sim.skills) {
      const k = s.record.toLowerCase();
      if (s.group === 'Devotion' || seen.has(k)) continue;
      seen.add(k);
      order.push({ record: k, name: s.name, group: s.group });
    }
  const groups = [...new Set(order.map((o) => o.group))];
  for (const g of groups)
    for (const o of order.filter((x) => x.group === g)) {
      const cells = sides.map(({ sim }) => {
        const s = sim.skills.find((x) => x.record.toLowerCase() === o.record);
        if (!s || (s.base <= 0 && s.level <= 0)) return { text: '' };
        // points put in, and where items and other bonuses take it
        return { text: String(s.base > 0 ? s.base : s.level), small: s.base > 0 && s.level !== s.base ? `${s.level} with bonuses` : s.base > 0 ? undefined : 'from items' };
      });
      if (cells.some((c) => c.text)) out.push({ group: 'Skills', sub: g, label: o.name, cells, differs: !same(cells) });
    }

  for (const c of constellations) {
    if (!c.stars.length) continue;
    const cells = sides.map(({ build }) => {
      const n = c.stars.filter((s) => invested(build, s.record) > 0).length;
      return n ? { text: n === c.stars.length ? 'complete' : `${n} of ${c.stars.length}` } : { text: '' };
    });
    if (cells.some((x) => x.text)) out.push({ group: 'Devotions', label: c.name, cells, differs: !same(cells) });
  }
  return out;
}
