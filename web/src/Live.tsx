import { useEffect, useRef, useState } from 'react';
import type { Build } from '../../src/core/engine/types.ts';
import { api, type CharEntry, type LiveState } from './api.ts';
import { FoundItems, sourceFor } from './FoundItems.tsx';

const time = (ms: number) => new Date(ms).toLocaleTimeString();
const POLL = 5000;

/**
 * Watches a game save while the game is played: every time the game writes it, the items that
 * have turned up since the page was opened are tried on a build and judged.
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
  /** Items that were already there when watching started; everything else is new. */
  const [baseline, setBaseline] = useState<{ ids: Set<string>; at: number }>();
  const latest = useRef<string[]>([]);

  const sourceName = chars.find((c) => c.id === source)?.name;
  const builds = chars.filter((c) => c.source === 'saved' && c.from === sourceName);

  useEffect(() => {
    setState(undefined);
    setBaseline(undefined);
    setAgainst('');
    latest.current = [];
    if (!source) return;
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

  // the build to try items on: read again whenever the save is written, since what is worn may have changed
  // changes whenever the save or the shared stash has been written again
  const stamp = state ? state.modified + state.stashModified + state.copies : undefined;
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

  // never the build of what was chosen before: it stays out until the new choice has been read
  const build = loaded && loaded.id === (against || source) ? loaded.build : undefined;
  const gaps = (state?.saves ?? []).slice(1).map((t, i) => (t - state!.saves[i]) / 1000);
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
          <button className="ghost" disabled={!latest.current.length} onClick={() => setBaseline({ ids: new Set(latest.current), at: Date.now() })}>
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
          The page looks at the save every {POLL / 1000} seconds. An item shows up here once the game has written the save with it; the game decides when that is.
          {!state?.remote && source && ' This is a copy on this machine: it only changes when something copies a newer save over it.'}
        </div>
      </section>
      {build && source && state && state.id === source && (
        <FoundItems
          key={source + against}
          build={build}
          chars={chars}
          fixedSource={source}
          stamp={stamp}
          title={baseline ? `New since ${time(baseline.at)}` : 'New items'}
          only={(c) => !!baseline && !baseline.ids.has(c.id)}
          onLoaded={(r) => {
            latest.current = r.items.map((c) => c.id);
            setBaseline((b) => b ?? { ids: new Set(latest.current), at: Date.now() });
          }}
        />
      )}
    </>
  );
}
