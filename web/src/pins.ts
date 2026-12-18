import { createContext, useSyncExternalStore } from 'react';
import type { Pin } from '../../src/server/pins.ts';
import { api } from './api.ts';

/** Whether the tab a component sits in is the one on screen: a hidden tab keeps its state but asks the server nothing. */
export const TabActive = createContext(true);

// one list for the whole page: pinning on one tab shows on the others
let pins: Pin[] = [];
let records = new Set<string>();
let loading = false;
let loaded = false;
/** Counts the answers to pinning and unpinning: a list that was asked for before one of them is out of date. */
let changes = 0;
/** Pinning and unpinning go one after the other, each seeing what the one before left. */
let queue: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();
function set(next: Pin[]) {
  pins = next;
  records = new Set(next.map((p) => p.record.toLowerCase()));
  for (const l of listeners) l();
}
function read() {
  if (loaded || loading) return;
  loading = true;
  const asked = changes;
  api
    .pins()
    .then((r) => {
      loaded = true;
      if (changes === asked) set(r.pins);
    })
    // tried again while anything on the page still shows pins
    .catch(() => void setTimeout(() => listeners.size > 0 && read(), 5000))
    .finally(() => (loading = false));
}
function subscribe(l: () => void) {
  listeners.add(l);
  read();
  return () => listeners.delete(l);
}

export interface Pins {
  list: Pin[];
  /** Whether any of these database records is pinned. */
  has: (...records: (string | undefined)[]) => boolean;
  toggle: (record: string) => Promise<void>;
}

export function usePins(): Pins {
  const list = useSyncExternalStore(subscribe, () => pins);
  return {
    list,
    has: (...r) => r.some((x) => !!x && records.has(x.toLowerCase())),
    toggle: (record) => {
      const mine = queue.then(async () => {
        const r = await api.setPin(record, !records.has(record.toLowerCase()));
        changes++;
        loaded = true;
        set(r.pins);
      });
      // one that fails does not hold up the next
      queue = mine.catch(() => undefined);
      return mine;
    },
  };
}
