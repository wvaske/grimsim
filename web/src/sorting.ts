/** Which column a table is sorted by. No sort means the order the rows came in. */
export interface Sort<K extends string = string> {
  key: K;
  desc: boolean;
}

/**
 * What a click on a column header does: the first click sorts by it (numbers largest first,
 * text from A), the second turns it round, and where the table has an order of its own
 * (`clears`) the third goes back to that.
 */
export function nextSort<K extends string>(now: Sort<K> | undefined, key: K, text: boolean, clears: boolean): Sort<K> | undefined {
  const first = !text;
  if (now?.key !== key) return { key, desc: first };
  if (now.desc === first) return { key, desc: !first };
  return clears ? undefined : { key, desc: first };
}

/** A copy of the rows in the sorted order. Rows with no value for the column go last either way; equal rows keep their order. */
export function sortRows<T, K extends string>(rows: readonly T[], sort: Sort<K> | undefined, value: (row: T, key: K) => number | string | undefined): T[] {
  if (!sort) return [...rows];
  const missing = (v: number | string | undefined) => v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v));
  return rows
    .map((row, i) => ({ row, i, v: value(row, sort.key) }))
    .sort((a, b) => {
      if (missing(a.v) || missing(b.v)) return Number(missing(a.v)) - Number(missing(b.v)) || a.i - b.i;
      const c = typeof a.v === 'string' || typeof b.v === 'string' ? String(a.v).localeCompare(String(b.v), undefined, { numeric: true, sensitivity: 'base' }) : (a.v as number) - (b.v as number);
      return (sort.desc ? -c : c) || a.i - b.i;
    })
    .map((x) => x.row);
}

/** What a line of an item is about, for putting lines in order: the text after its numbers and signs. */
export const lineSortKey = (l: string) => l.replace(/^[^A-Za-z]+/, '').toLowerCase();

/** The item's armor: "+1,050 Armor", not a percent bonus to armor. */
const ARMOR_LINE = /^\+?[\d,.]+ Armor$/;

/** The order to list an item's lines in, as positions in the list: armor first, then A to Z by what each line is about. */
export function lineOrder(lines: readonly string[]): number[] {
  return lines
    .map((l, i) => ({ i, armor: ARMOR_LINE.test(l), key: lineSortKey(l) }))
    .sort((a, b) => Number(b.armor) - Number(a.armor) || a.key.localeCompare(b.key, undefined, { numeric: true, sensitivity: 'base' }) || a.i - b.i)
    .map((x) => x.i);
}
