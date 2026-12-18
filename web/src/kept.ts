import { useEffect, useState } from 'react';

/** Read something kept in the browser; `ok` says whether what is there can be used. */
export function readKept<T>(key: string, fallback: T, ok: (v: unknown) => boolean = () => true): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const v = JSON.parse(raw) as unknown;
    return ok(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writeKept(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // no room, or not allowed: it then lasts until the page is loaded again
  }
}

/** State that is kept in the browser under `key`, so a reload brings it back; plain state without a key. */
export function useKept<T>(key: string | undefined, initial: T, ok?: (v: unknown) => boolean): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => (key ? readKept(key, initial, ok) : initial));
  useEffect(() => {
    if (key) writeKept(key, value);
  }, [key, value]);
  return [value, setValue];
}
