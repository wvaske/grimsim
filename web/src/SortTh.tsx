import { useState } from 'react';
import { nextSort, type Sort } from './sorting.ts';

/** Sort state for a table whose headers are `SortTh`. With no `initial`, a third click on a header returns to the table's own order. */
export function useSort<K extends string>(initial?: Sort<K>) {
  const [sort, setSort] = useState<Sort<K> | undefined>(initial);
  const click = (key: K, text?: boolean) => setSort((s) => nextSort(s, key, !!text, !initial));
  return { sort, setSort, click };
}

/** A column header that sorts the table when clicked. `text` columns start from A, the others from the largest. */
export function SortTh<K extends string>({ k, sort, onSort, text, title, children, className }: { k: K; sort: Sort<K> | undefined; onSort: (key: K, text?: boolean) => void; text?: boolean; title?: string; children: React.ReactNode; className?: string }) {
  const on = sort?.key === k;
  return (
    <th title={title} className={className} aria-sort={on ? (sort!.desc ? 'descending' : 'ascending') : undefined}>
      <button className="sortbtn" onClick={() => onSort(k, text)}>
        {children}
        <span className="arrow">{on ? (sort!.desc ? ' ▼' : ' ▲') : ''}</span>
      </button>
    </th>
  );
}
