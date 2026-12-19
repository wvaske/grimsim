import { WORN_PLACE } from './candidates.ts';
import { MOVE_WINDOW, SESSION_GAP, newLedger, type Ledger, type LedgerEvent } from './ledger.ts';
import type { SaveItem } from './save/types.ts';

/**
 * The record the watcher on the game's machine keeps (tools/steam-watcher): one line per change,
 * for every character and the shared stashes together. Here it is read as one character's item
 * record, so the Live page can show it like its own.
 */
export interface WatcherLine {
  t: number;
  what: string;
  key?: string;
  from?: Record<string, number>;
  to?: Record<string, number>;
  item?: SaveItem | null;
  /** By character name: how the money changed in the same look. */
  money?: Record<string, number>;
}

/** The lines of a record file; a line that is not one (cut short by a crash) is passed over. */
export function parseWatcherLines(text: string): WatcherLine[] {
  const out: WatcherLine[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const j = JSON.parse(line) as WatcherLine | null;
      if (j && typeof j === 'object' && typeof j.t === 'number' && Number.isFinite(j.t) && typeof j.what === 'string') out.push(j);
    } catch {
      // not a whole line
    }
  }
  return out;
}

const counts = (p: unknown): Record<string, number> => {
  const out: Record<string, number> = {};
  if (p && typeof p === 'object' && !Array.isArray(p)) for (const [k, n] of Object.entries(p)) if (typeof n === 'number' && n > 0) out[k] = n;
  return out;
};

/** A watcher place as this character's record names it; undefined for another character's bags or the other kind of shared stash. */
function placeFor(place: string, who: { name: string; hardcore: boolean }): string | undefined {
  const shared = who.hardcore ? 'Shared stash (hardcore), tab ' : 'Shared stash, tab ';
  if (place.startsWith(shared)) return 'Shared stash, tab ' + place.slice(shared.length);
  const mine = who.name + ': ';
  if (!place.startsWith(mine)) return undefined;
  const rest = place.slice(mine.length);
  if (rest === 'Worn') return WORN_PLACE;
  if (rest.startsWith('Stash, tab ')) return 'Your stash, tab ' + rest.slice(11);
  return rest.startsWith('Bag ') ? rest : undefined;
}

const same = (a: Record<string, number>, b: Record<string, number>) => Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);
const total = (p: Record<string, number>) => Object.values(p).reduce((a, n) => a + n, 0);

/** One character's item record, from the watcher's lines: its own bags, what it wears, its stash and its kind of shared stash. */
export function ledgerFromWatcher(lines: WatcherLine[], who: { name: string; hardcore: boolean }): Ledger {
  const l = newLedger();
  const note = (at: number) => {
    const last = l.sessions[l.sessions.length - 1];
    if (last && at - last.end <= SESSION_GAP) last.end = Math.max(last.end, at);
    else l.sessions.push({ start: at, end: at });
  };
  for (const line of lines) {
    if (line.what === 'start') {
      if (!l.started) l.started = line.t;
      continue;
    }
    if (typeof line.key !== 'string') continue;
    const to: Record<string, number> = {};
    for (const [place, n] of Object.entries(counts(line.to))) {
      const p = placeFor(place, who);
      if (p) to[p] = (to[p] ?? 0) + n;
    }
    const known = l.items[line.key];
    const from = known?.places ?? {};
    if (same(from, to)) continue;
    const at = line.t;
    // an item nothing is known about is passed over, and leaves no trace
    if (!known && (!line.item || typeof line.item !== 'object' || typeof line.item.base !== 'string' || !Array.isArray(line.item.extra))) continue;
    if (!l.started) l.started = at;
    note(at);
    if (!known) {
      l.items[line.key] = { key: line.key, item: line.item!, first: at, last: at, places: to, ...(line.what === 'initial' ? { initial: true as const } : {}) };
      if (line.what === 'initial') continue;
    } else {
      known.places = to;
      if (total(to) > 0) known.last = at;
      if (line.item && typeof line.item === 'object' && typeof line.item.base === 'string' && Array.isArray(line.item.extra)) known.item = line.item;
    }
    // gone a moment ago and back: one move, as in the app's own record
    let last: LedgerEvent | undefined;
    for (let i = l.events.length - 1; i >= 0 && !last; i--) if (l.events[i].key === line.key) last = l.events[i];
    if (last && last.to.length === 0 && total(from) === 0 && at - last.at <= MOVE_WINDOW) {
      l.events.splice(l.events.lastIndexOf(last), 1);
      // back where it was: nothing happened
      if (last.from.length === Object.keys(to).length && last.from.every((p) => p in to)) continue;
      last.to = Object.keys(to);
      last.at = at;
      delete last.money;
      l.events.push(last);
      continue;
    }
    const copies = total(from) > 0 && total(to) > 0 ? total(to) - total(from) : 0;
    const fewer = total(to) === 0 || copies < 0;
    const money = fewer && line.money && typeof line.money === 'object' ? line.money[who.name] : undefined;
    l.events.push({ at, key: line.key, from: Object.keys(from), to: Object.keys(to), ...(copies ? { copies } : {}), ...(typeof money === 'number' && money ? { money } : {}) });
  }
  return l;
}

/**
 * The app's own record up to the moment the watcher's begins, and the watcher's from then on:
 * the app only sees what it is there to look at, the watcher sees every save.
 * `through` is the time of the newest save the watcher's record (as fetched) tells of: what the
 * app itself saw in a later save stands, until the watcher's record of it arrives.
 */
export function joinLedgers(own: Ledger, watcher: Ledger, through = Infinity): Ledger {
  if (!watcher.started) return own;
  const later = own.events.filter((e) => e.at > through);
  if ((!own.started || own.started >= watcher.started) && !later.length) return watcher;
  const cut = watcher.started;
  const out = newLedger();
  out.started = Math.min(own.started || cut, cut);
  out.money = own.money;
  out.sessions = [...own.sessions.filter((s) => s.start < cut).map((s) => ({ start: s.start, end: Math.min(s.end, cut - 1) })), ...watcher.sessions.map((s) => ({ ...s })), ...own.sessions.filter((s) => s.end > through).map((s) => ({ start: Math.max(s.start, through + 1), end: s.end }))];
  // one stretch of play that runs over the join stays one
  for (let i = 1; i < out.sessions.length; i++) {
    if (out.sessions[i].start - out.sessions[i - 1].end > SESSION_GAP) continue;
    out.sessions[i - 1].end = Math.max(out.sessions[i - 1].end, out.sessions[i].end);
    out.sessions.splice(i--, 1);
  }
  out.events = [...own.events.filter((e) => e.at < cut), ...watcher.events, ...later];
  for (const [key, it] of Object.entries(watcher.items)) {
    const old = own.items[key];
    // what was there when the watcher began may have been found while the app was looking
    out.items[key] = old && old.first < it.first ? { ...it, first: old.first, ...(old.initial ? { initial: true as const } : { initial: undefined }) } : it;
    if (out.items[key].initial === undefined) delete out.items[key].initial;
  }
  // what the app saw leave before the watcher began
  for (const [key, it] of Object.entries(own.items)) if (!out.items[key]) out.items[key] = { ...it, places: {} };
  // what the app saw in a save newer than the watcher's record: where things lie is as the app saw it
  for (const e of later) {
    const mine = own.items[e.key];
    if (mine) out.items[e.key] = { ...mine, first: Math.min(mine.first, out.items[e.key]?.first ?? mine.first) };
  }
  return out;
}
