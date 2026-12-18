import { createContext, useSyncExternalStore } from 'react';
import type { Pin } from '../../src/server/pins.ts';
import { api } from './api.ts';

/** Whether the tab a component sits in is the one on screen: a hidden tab keeps its state but asks the server nothing. */
export const TabActive = createContext(true);

// one list for the whole page: pinning on one tab shows on the others
let pins: Pin[] = [];
let records = new Set<string>();
let loaded = false;
const listeners = new Set<() => void>();
function set(next: Pin[]) {
  pins = next;
  records = new Set(next.map((p) => p.record.toLowerCase()));
  for (const l of listeners) l();
}
function subscribe(l: () => void) {
  listeners.add(l);
  if (!loaded) {
    loaded = true;
    api.pins().then((r) => set(r.pins)).catch(() => (loaded = false));
  }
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
    toggle: async (record) => set((await api.setPin(record, !records.has(record.toLowerCase()))).pins),
  };
}
