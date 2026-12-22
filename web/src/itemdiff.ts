import type { Build, ItemRef, Slot } from '../../src/core/engine/types.ts';

export type PartKey = 'base' | 'prefix' | 'suffix' | 'component' | 'augment';

/** Put a record into a slot of a build, the way the item picker does. */
export function applyPick(b: Build, slot: Slot, part: PartKey, record: string): void {
  const cur: ItemRef | undefined = b.equipment[slot];
  // a different item keeps what was attached to the slot, but not the old item's own affixes
  if (part === 'base') b.equipment[slot] = { base: record, component: cur?.component, relicBonus: cur?.relicBonus, augment: cur?.augment };
  else if (cur) {
    // a completion bonus belongs to the component it was rolled on
    if (part === 'component' && cur.component?.toLowerCase() !== record.toLowerCase()) delete cur.relicBonus;
    cur[part] = record;
  }
}

export interface DiffRow {
  /** same: on both, word for word. changed: the same line with other numbers. added: only on the new item. removed: only on the worn one. */
  status: 'same' | 'changed' | 'added' | 'removed';
  next?: string;
  current?: string;
}

/** A line with its numbers taken out: two lines with the same key say the same thing with other values. */
export const lineKey = (l: string) => l.replace(/\d[\d,.]*/g, '#').replace(/\s+/g, ' ').trim().toLowerCase();

/** Pair up the lines of a new and a worn part: the new one's lines in their order, then what only the worn one has. */
export function diffLines(next: string[], current: string[]): DiffRow[] {
  const left = current.map((line) => ({ line, used: false }));
  const take = (test: (l: string) => boolean) => {
    const hit = left.find((c) => !c.used && test(c.line));
    if (hit) hit.used = true;
    return hit?.line;
  };
  // word-for-word matches first, so a changed line never takes the partner of an unchanged one
  const exact = next.map((l) => take((c) => c === l));
  const rows: DiffRow[] = next.map((l, i) => {
    if (exact[i] !== undefined) return { status: 'same', next: l, current: l };
    const other = take((c) => lineKey(c) === lineKey(l));
    return other === undefined ? { status: 'added', next: l } : { status: 'changed', next: l, current: other };
  });
  for (const c of left) if (!c.used) rows.push({ status: 'removed', current: c.line });
  return rows;
}

interface Part {
  role: string;
  name: string;
  lines: string[];
}
interface Item {
  name: string;
  parts: Part[];
}
export interface DiffSection {
  role: string;
  /** Set on the sections of a second worn item that goes too (the off-hand, for a two-handed weapon). */
  also?: string;
  /** Which of the worn items that one is. */
  alsoIndex?: number;
  nextName?: string;
  currentName?: string;
  rows: DiffRow[];
}

const ROLES = ['base', 'prefix', 'suffix', 'ascended affix', 'crafting bonus', 'component', 'completion bonus', 'augment'];

/**
 * A new item beside what it replaces, part by part (the item itself, affixes, component, augment).
 * The first worn item is lined up with the new one; any other is listed after it as removed.
 */
export function diffItems(next: Item | undefined, current: Item[]): DiffSection[] {
  const [first, ...rest] = current;
  const order = (r: string) => (ROLES.indexOf(r) + 1 || ROLES.length + 1);
  const roles = [...new Set([...(next?.parts ?? []), ...(first?.parts ?? [])].map((p) => p.role))].sort((a, b) => order(a) - order(b));
  const out: DiffSection[] = roles.map((role) => {
    const a = next?.parts.find((p) => p.role === role);
    const b = first?.parts.find((p) => p.role === role);
    return { role, nextName: a?.name, currentName: b?.name, rows: diffLines(a?.lines ?? [], b?.lines ?? []) };
  });
  rest.forEach((it, i) => it.parts.forEach((p) => out.push({ role: p.role, also: it.name, alsoIndex: i + 1, currentName: p.name, rows: diffLines([], p.lines) })));
  return out;
}

/** How many lines are added, removed and changed. */
export function diffCount(sections: DiffSection[]): Record<DiffRow['status'], number> {
  const n = { same: 0, changed: 0, added: 0, removed: 0 };
  for (const s of sections) for (const r of s.rows) n[r.status]++;
  return n;
}
