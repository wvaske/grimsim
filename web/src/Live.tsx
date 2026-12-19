import { useEffect, useMemo, useState } from 'react';
import type { Build } from '../../src/core/engine/types.ts';
import type { LiveRecord, RecordEvent } from '../../src/core/ledger.ts';
import { api, type CharEntry, type LiveState } from './api.ts';
import { FoundItems, sourceFor } from './FoundItems.tsx';
import { usePins } from './pins.ts';
import { sinceOf, sinceOptions, whatHappened, type Since } from './liverecord.ts';

const time = (ms: number) => new Date(ms).toLocaleTimeString();
const POLL = 5000;
const KEY = 'grimsim.live.since.';

function readSince(source: string): Since {
  try {
    const j = JSON.parse(localStorage.getItem(KEY + source) ?? 'null') as Since | null;
    if (j && (j.mode === 'session' || j.mode === 'all' || (j.mode === 'at' && Number.isFinite(j.at)))) return j;
  } catch {
    // nothing kept, or not allowed to keep anything
  }
  return { mode: 'session' };
}

/**
 * Watches a game save while the game is played. The server keeps a lasting record of every item
 * it has seen and what became of it, so the page shows the same after it is loaded again.
 */
export function Live({ chars, currentId }: { chars: CharEntry[]; currentId?: string }) {
  const saves = chars.filter((c) => c.source !== 'saved');
  const [source, setSource] = useState<string | undefined>(() => {
    const mine = sourceFor(currentId, chars);
    // a copy from the other machine is the one the game writes
    return saves.find((c) => c.source === 'ssh' && c.name === chars.find((x) => x.id === mine)?.name)?.id ?? mine ?? saves[0]?.id;
  });
  /** What new items are tried on: the save as it is worn ('') or a saved build. */
  const [against, setAgainst] = useState('');
  const [state, setState] = useState<LiveState>();
  /** The build new items are tried on, with the choice it was read for. */
  const [loaded, setLoaded] = useState<{ id: string; build: Build }>();
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now());
  /** From when on items count as new; kept in the browser so a reload shows the same. */
  const [since, setSinceState] = useState<Since>(() => (source ? readSince(source) : { mode: 'session' }));
  const [rec, setRec] = useState<{ id: string; record: LiveRecord }>();
  const [gearOnly, setGearOnly] = useState(true);
  const pins = usePins();

  const setSince = (s: Since) => {
    setSinceState(s);
    try {
      if (source) localStorage.setItem(KEY + source, JSON.stringify(s));
    } catch {
      // the choice then lasts until the page is loaded again
    }
  };

  const sourceName = chars.find((c) => c.id === source)?.name;
  const builds = chars.filter((c) => c.source === 'saved' && c.from === sourceName);

  useEffect(() => {
    setState(undefined);
    setRec(undefined);
    setAgainst('');
    if (!source) return;
    setSinceState(readSince(source));
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      api
        .live(source)
        .then((s) => !stop && (setState(s), setError('')))
        .catch((e) => !stop && setError((e as Error).message))
        .finally(() => {
          if (!stop) timer = setTimeout(tick, POLL);
        });
    };
    tick();
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      stop = true;
      clearTimeout(timer);
      clearInterval(clock);
    };
  }, [source]);

  // changes whenever the save or the shared stash has been written again
  const stamp = state && state.id === source ? state.modified + state.stashModified + state.copies : undefined;
  // the build to try items on: read again whenever the save is written, since what is worn may have changed
  useEffect(() => {
    const id = against || source;
    if (!id || stamp === undefined) return;
    let stale = false;
    api
      .character(id)
      .then((d) => !stale && setLoaded({ id, build: d.build }))
      .catch((e) => !stale && setError((e as Error).message));
    return () => {
      stale = true;
    };
  }, [against, source, stamp]);

  const sessions = rec && rec.id === source ? rec.record.sessions : undefined;
  const started = rec && rec.id === source ? rec.record.started : 0;
  // the time itself: a session that is still going keeps its start, so nothing is asked again for no reason
  const from = sessions ? sinceOf(since, sessions) : undefined;
  const [asked, setAsked] = useState<number>();
  /** Counts failed reads of the record: each one is tried again a little later. */
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!source || stamp === undefined) return;
    let stale = false;
    let again: ReturnType<typeof setTimeout> | undefined;
    // the first answer tells the sessions; with them the time to ask from is known
    api
      .liveRecord(source, from ?? Number.MAX_SAFE_INTEGER)
      .then((r) => !stale && (setRec({ id: source, record: r }), setAsked(from)))
      .catch((e) => {
        if (stale) return;
        setError((e as Error).message);
        again = setTimeout(() => setRetry((n) => n + 1), POLL);
      });
    return () => {
      stale = true;
      clearTimeout(again);
    };
  }, [source, stamp, from, retry]);

  const record = rec && rec.id === source && asked === from && from !== undefined ? rec.record : undefined;
  const fresh = useMemo(() => new Set(record?.fresh ?? []), [record]);
  // never the build of what was chosen before: it stays out until the new choice has been read
  const build = loaded && loaded.id === (against || source) ? loaded.build : undefined;
  const gaps = (state?.saves ?? []).slice(1).map((t, i) => (t - state!.saves[i]) / 1000);
  const options = sessions ? sinceOptions(sessions, started, since) : [];
  const events = (record?.events ?? []).filter((e) => !gearOnly || e.gear || pins.has(...e.records));
  return (
    <>
      <section className="panel live">
        <div className="controls">
          <label className="picker">
            <span>Watch</span>
            <select value={source ?? ''} onChange={(e) => setSource(e.target.value)}>
              {saves.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.level} {c.className}
                  {c.source === 'ssh' ? ' (remote)' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="picker">
            <span>Try new items on</span>
            <select value={against} onChange={(e) => setAgainst(e.target.value)}>
              <option value="">{sourceName} as worn in the game</option>
              {builds.map((c) => (
                <option key={c.id} value={c.id}>
                  saved build: {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="picker">
            <span>Show what happened since</span>
            <select value={JSON.stringify(since)} disabled={!sessions} onChange={(e) => setSince(JSON.parse(e.target.value) as Since)}>
              {options.map((o) => (
                <option key={JSON.stringify(o.since)} value={JSON.stringify(o.since)}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <button className="ghost" onClick={() => setSince({ mode: 'at', at: Date.now() })}>
            Start again from now
          </button>
        </div>
        {error && <div className="banner bad">{error}</div>}
        {state?.error && <div className="banner bad">Could not look at the other machine: {state.error}</div>}
        {state && (
          <div className="status">
            <span>
              Save last written <b>{time(state.modified)}</b> ({new Date(state.modified).toLocaleDateString()})
            </span>
            <span>
              {state.remote ? 'other machine looked at' : 'file looked at'} {Math.max(0, Math.round((now - state.checked) / 1000))} s ago
            </span>
            {state.saves.length > 0 && (
              <span title={state.saves.map(time).join(', ')}>
                {state.saves.length} {state.saves.length === 1 ? 'write' : 'writes'} seen while watching
                {gaps.length > 0 && `, ${Math.round(Math.min(...gaps))}–${Math.round(Math.max(...gaps))} s apart`}
              </span>
            )}
          </div>
        )}
        <div className="meta">
          An item shows up once the game has written the save with it; the game decides when that is. Everything seen is kept on the server
          {started > 0 && ` (since ${new Date(started).toLocaleString()})`}, so this page shows the same after a reload, and the server keeps watching for half an hour after the page is closed or asleep.
          {!state?.remote && source && ' This is a copy on this machine: it only changes when something copies a newer save over it.'}
          {record?.watcher !== undefined && ` From ${new Date(record.watcher).toLocaleString()} on, the record is the one the watcher on the game's machine keeps: it sees every save, whether or not this app was looking.`}
        </div>
        {record?.watcherError && <div className="banner bad">Could not fetch the watcher's record from the other machine: {record.watcherError}</div>}
      </section>
      {build && source && state && state.id === source && record && (
        <FoundItems
          key={source + against}
          build={build}
          chars={chars}
          fixedSource={source}
          stamp={stamp}
          gone={from}
          title={`Found or lost since ${new Date(from!).toLocaleString()}`}
          // what was found since then, and what left since then (sold, perhaps, and worth having back)
          only={(c) => fresh.has(c.id) || c.places.every((p) => p.startsWith('Gone'))}
        />
      )}
      {record && (
        <section className="panel record">
          <h3>
            What happened <small>every item that turned up, moved or left, newest first</small>
          </h3>
          <div className="controls">
            <label className="picker">
              <input type="checkbox" checked={gearOnly} onChange={(e) => setGearOnly(e.target.checked)} />
              <span>Only things that can be worn (and anything pinned)</span>
            </label>
            <span className="meta">
              {events.length} {events.length === 1 ? 'change' : 'changes'}
              {record.more > 0 && `; ${record.more} older ones left out`}
            </span>
          </div>
          {events.length === 0 ? (
            <div className="meta">Nothing yet.</div>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Item</th>
                    <th>Level</th>
                    <th>What happened</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((e: RecordEvent, i) => (
                    <tr key={e.at + e.key + i} className={'ev ' + e.what + (pins.has(...e.records) ? ' wanted' : '')}>
                      <td title={new Date(e.at).toLocaleString()}>{new Date(e.at).toDateString() === new Date(now).toDateString() ? time(e.at) : new Date(e.at).toLocaleString()}</td>
                      <td>
                        {pins.has(...e.records) && <span className="verdict pinned">★ pinned</span>}
                        <b className={'rarity-' + e.rarity.toLowerCase()}>{e.name}</b>
                      </td>
                      <td>{e.level || ''}</td>
                      <td>{whatHappened(e)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </>
  );
}
