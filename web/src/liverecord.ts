import type { RecordEvent, Session } from '../../src/core/ledger.ts';

/** From when on the Live page shows things: the latest stretch of play, everything, or a set time. */
export type Since = { mode: 'session' } | { mode: 'all' } | { mode: 'at'; at: number };

/** The time a choice stands for. */
export function sinceOf(s: Since, sessions: Session[]): number {
  if (s.mode === 'all') return 0;
  if (s.mode === 'at') return s.at;
  return sessions[sessions.length - 1]?.start ?? 0;
}

const stamp = (ms: number) => new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** The choices offered: this session, the starts of earlier ones, everything, and the set time when there is one. */
export function sinceOptions(sessions: Session[], started: number, current: Since): { since: Since; label: string }[] {
  const out: { since: Since; label: string }[] = [];
  const last = sessions[sessions.length - 1];
  out.push({ since: { mode: 'session' }, label: last ? `this session (${stamp(last.start)})` : 'this session' });
  if (current.mode === 'at') out.push({ since: current, label: `the time I set (${stamp(current.at)})` });
  for (const s of sessions.slice(0, -1).reverse().slice(0, 12)) out.push({ since: { mode: 'at', at: s.start }, label: `the session of ${stamp(s.start)}` });
  out.push({ since: { mode: 'all' }, label: started ? `the record began (${stamp(started)})` : 'the record began' });
  // the set time may be the start of a listed session: once is enough
  return out.filter((o, i) => out.findIndex((x) => JSON.stringify(x.since) === JSON.stringify(o.since)) === i);
}

const list = (places: string[]) => places.join(' and ');

/** A change in words. */
export function whatHappened(e: Pick<RecordEvent, 'what' | 'from' | 'to' | 'money' | 'copies'>): string {
  const n = Math.abs(e.copies ?? 1);
  if (e.what === 'more') return `${n === 1 ? 'Another copy' : `${n} more copies`} found: now in ${list(e.to)}`;
  if (e.what === 'found') return `Found: ${list(e.to)}`;
  if (e.what === 'back') return `Back: ${list(e.to)}`;
  if (e.what === 'moved') {
    const worn = (p: string[]) => p.some((x) => x.startsWith('Worn'));
    if (worn(e.to) && !worn(e.from)) return `Put on (was in ${list(e.from)})`;
    if (worn(e.from) && !worn(e.to)) return `Taken off, now in ${list(e.to)}`;
    return `Moved from ${list(e.from)} to ${list(e.to)}`;
  }
  const sold = e.money !== undefined && e.money > 0;
  const start = e.what === 'fewer' ? `${n === 1 ? 'One copy' : `${n} copies`} gone (was in ${list(e.from)}, still in ${list(e.to)})` : `Gone from ${list(e.from)}`;
  return `${start}${sold ? `: money went up by ${e.money!.toLocaleString()} in the same save, so probably sold` : ': dropped, sold, used up or taken by another character'}`;
}
