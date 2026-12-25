import { useEffect, useRef, useState } from 'react';
import { api, saveUrl, type CharEntry, type HeldItem, type Me, type SaveFile, type SavePlace, type ShownItem, type StoredItem, type Trade } from './api.ts';
import { SyncSetup } from './SyncSetup.tsx';
import { allowed, canOpenFolder, chooseFolder, forgetFolder, rememberedFolder, sendPicked, syncFolder } from './savefolder.ts';

const when = (t: number) => new Date(t).toLocaleString();
const fileLabel = (path: string) => (path.startsWith('transfer.') ? `Shared stash${path.endsWith('.gsh') ? ' (hardcore)' : ''}` : path.split('/')[1].replace(/^_/, ''));

function ItemName({ it }: { it: ShownItem & { origin?: string } }) {
  return (
    <span className="exitem">
      {it.prefix && <span className={it.prefix.rare ? 'rarity-rare' : 'rarity-magical'}>{it.prefix.name} </span>}
      <span className={`rarity-${it.rarity.toLowerCase()}`}>{it.name}</span>
      {it.suffix && <span className={it.suffix.rare ? 'rarity-rare' : 'rarity-magical'}> {it.suffix.name}</span>}
      {it.stack > 1 && <span className="dim"> ×{it.stack}</span>}
      {it.origin === 'rolled' && (
        <span className="tag" title="Made with Roll a Drop on this server, not found in the game">
          rolled
        </span>
      )}
    </span>
  );
}

/** Saves, the items kept on the server, and trades with other players. Only on a server with accounts. */
export function Exchange({ me, chars, onChanged }: { me: Me; chars: CharEntry[]; onChanged: () => void }) {
  const [files, setFiles] = useState<SaveFile[]>([]);
  const [mine, setMine] = useState<StoredItem[]>([]);
  const [others, setOthers] = useState<StoredItem[]>([]);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<'items' | 'sync'>('items');
  const saves = chars.filter((c) => c.source === 'local');

  const load = async () => {
    const [f, s, t] = await Promise.all([api.saveFiles(), api.storage(), api.trades()]);
    setFiles(f.files);
    setMine(s.mine);
    setOthers(s.others);
    setTrades(t.trades);
  };
  /** One thing at a time, with what went wrong shown. */
  const run = async (fn: () => Promise<string | void>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const said = await fn();
      if (said) setNote(said);
      await load();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
      await load().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    load().catch((e) => setError((e as Error).message));
  }, []);

  return (
    <div className="exchange">
      <div className="row subnav" role="tablist" aria-label="Exchange pages">
        <button role="tab" aria-selected={view === 'items'} className={view === 'items' ? 'on' : 'ghost'} onClick={() => setView('items')}>
          Saves, storage and trades
        </button>
        <button role="tab" aria-selected={view === 'sync'} className={view === 'sync' ? 'on' : 'ghost'} onClick={() => setView('sync')}>
          Sync program
        </button>
      </div>
      {error && <div className="banner bad">{error}</div>}
      {note && <div className="banner">{note}</div>}
      {view === 'sync' ? (
        <SyncSetup onChecked={() => void run(async () => undefined)} />
      ) : (
        <>
          <Saves who={me.name} files={files} busy={busy} run={run} onSetup={() => setView('sync')} />
          <Storage mine={mine} saves={saves} busy={busy} run={run} />
          <Trades me={me} trades={trades} mine={mine} others={others} busy={busy} run={run} />
        </>
      )}
    </div>
  );
}

type Run = (fn: () => Promise<string | void>) => Promise<void>;

function Saves({ who, files, busy, run, onSetup }: { who: string; files: SaveFile[]; busy: boolean; run: Run; onSetup: () => void }) {
  const [folder, setFolder] = useState<Awaited<ReturnType<typeof rememberedFolder>>>();
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (canOpenFolder()) void rememberedFolder(who).then(setFolder);
  }, [who]);
  const pending = files.filter((f) => f.pending);
  const sync = (pick: boolean) =>
    run(async () => {
      const dir = pick || !folder ? await chooseFolder(who) : folder;
      setFolder(dir);
      if (!(await allowed(dir, true))) throw new Error('The browser was not given leave to use that folder.');
      const r = await syncFolder(dir, (list) => window.confirm(`The server has changed ${list.length === 1 ? 'a save' : `${list.length} saves`} (${list.map((f) => fileLabel(f.path)).join(', ')}).\n\nWrite ${list.length === 1 ? 'it' : 'them'} into your save folder now? Grim Dawn has to be closed: quit to the desktop first, or the game writes over the change. A copy of each old file is kept beside it.`));
      return `Sent ${r.sent} save files${r.changed ? `, ${r.changed} of them new or changed` : ''}.${r.written.length ? ` Wrote ${r.written.map(fileLabel).join(', ')} into your save folder.` : ''}${r.waiting.length ? ` ${r.waiting.length} changed on the server still wait to be put back.` : ''} ${r.notes.join(' ')}`;
    });
  return (
    <section className="panel">
      <h3>My saves</h3>
      <p className="note">
        Your saves stay on your own machine; the server keeps a copy to simulate from and to move items in and out of. When the server changes a save (an item stored, taken out, traded or rolled), the changed file has to go back into your save folder, with the game closed.
        The save folder is the one that holds <code>main</code> and <code>transfer.gst</code>.{' '}
        <button className="link" onClick={onSetup}>
          Set up the sync program
        </button>{' '}
        to have this done by itself on the machine you play on.
      </p>
      <div className="row">
        {canOpenFolder() ? (
          <>
            <button disabled={busy} onClick={() => void sync(false)}>
              {folder ? 'Sync my save folder' : 'Connect my save folder…'}
            </button>
            {folder && (
              <button className="ghost" disabled={busy} onClick={() => void sync(true)}>
                Choose another folder…
              </button>
            )}
            {folder && (
              <button
                className="ghost"
                onClick={() => {
                  void forgetFolder(who);
                  setFolder(undefined);
                }}
              >
                Forget the folder
              </button>
            )}
          </>
        ) : (
          <span className="note">This browser cannot write into a folder. Send the saves here and put changed ones back by hand, use Chrome or Edge, or run the sync program.</span>
        )}
        <button className="ghost" disabled={busy} onClick={() => picker.current?.click()}>
          Send a save folder by hand…
        </button>
        <input
          ref={picker}
          type="file"
          hidden
          multiple
          // a folder picker where the browser has one
          {...({ webkitdirectory: '' } as object)}
          onChange={(e) => {
            const list = e.target.files;
            if (list?.length)
              void run(async () => {
                const r = await sendPicked(list);
                return `Sent ${r.sent} save files. ${r.notes.join(' ')}`;
              });
            e.target.value = '';
          }}
        />
      </div>
      {pending.length > 0 && (
        <div className="banner">
          {pending.length === 1 ? 'A changed save waits' : `${pending.length} changed saves wait`} to be put back on your machine. Until then, items stored from {pending.length === 1 ? 'it' : 'them'} cannot be used.
        </div>
      )}
      {files.length > 0 && (
        <table className="plain">
          <thead>
            <tr>
              <th>Save</th>
              <th>Here since</th>
              <th>State</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {files.map((f) => (
              <tr key={f.path}>
                <td title={f.path}>{fileLabel(f.path)}</td>
                <td>{when(f.modified)}</td>
                <td>{f.pending ? <span className="warnc">changed here: {f.changes.join(', ') || 'put it back'}</span> : <span className="dim">same as on your machine</span>}</td>
                <td className="acts">
                  {f.pending && (
                    <>
                      <a className="ghost" href={saveUrl(f.path)} download={f.path.split('/').pop()}>
                        Download
                      </a>
                      <button
                        className="ghost"
                        disabled={busy}
                        title={`Press this once the downloaded file has replaced ${f.path} in your save folder`}
                        onClick={() => window.confirm(`Has the downloaded file replaced ${f.path} in your save folder, with the game closed?`) && void run(async () => ((await api.saveTaken(f.path, f.hash)).ok ? undefined : `${fileLabel(f.path)} was changed on the server again since you downloaded it: download it once more.`))}
                      >
                        It is in place
                      </button>
                    </>
                  )}
                  {!f.pending && (
                    <button className="ghost" disabled={busy} onClick={() => window.confirm(`Take ${fileLabel(f.path)} off the server? The save on your machine is not touched.`) && void run(async () => void (await api.forgetSave(f.path)))}>
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Storage({ mine, saves, busy, run }: { mine: StoredItem[]; saves: CharEntry[]; busy: boolean; run: Run }) {
  const [from, setFrom] = useState('');
  const [held, setHeld] = useState<HeldItem[]>();
  const [filter, setFilter] = useState('');
  const [taking, setTaking] = useState<{ item: StoredItem; to: string; places?: SavePlace[] }>();
  const [error, setError] = useState('');
  const source = saves.some((c) => c.id === from) ? from : '';
  useEffect(() => {
    setHeld(undefined);
    // an answer for a character chosen before is dropped
    let current = true;
    if (source)
      api
        .heldItems(source)
        .then((r) => current && setHeld(r.items))
        .catch((e) => current && setError((e as Error).message));
    return () => void (current = false);
  }, [source, mine]);
  const pickTarget = (item: StoredItem, to: string) => {
    setTaking({ item, to });
    if (to)
      api
        .savePlaces(to, item.base)
        .then((r) => setTaking((t) => (t && t.item.id === item.id && t.to === to ? { ...t, places: r.places } : t)))
        .catch((e) => setError((e as Error).message));
  };
  const q = filter.trim().toLowerCase();
  const shown = (held ?? []).filter((h) => !q || `${h.prefix?.name ?? ''} ${h.name} ${h.suffix?.name ?? ''} ${h.label}`.toLowerCase().includes(q));
  return (
    <section className="panel">
      <h3>
        My storage <small>{mine.length} items kept on the server</small>
      </h3>
      {error && <p className="note bad">{error}</p>}
      {mine.length === 0 && <p className="note">Nothing yet. Store an item from one of your saves below.</p>}
      {mine.length > 0 && (
        <table className="plain">
          <thead>
            <tr>
              <th>Item</th>
              <th>From</th>
              <th>Stored</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {mine.map((s) => (
              <tr key={s.id}>
                <td>
                  <ItemName it={s} />
                </td>
                <td>{s.from}</td>
                <td>{when(s.added)}</td>
                <td className="acts">
                  {s.leaving ? (
                    <span className="warnc">{s.stuck ? `still in your save (${fileLabel(s.leaving)}): take it off or out in the game, then sync` : 'put the changed save back first'}</span>
                  ) : s.state === 'offered' ? (
                    <span className="dim">offered in a trade</span>
                  ) : taking?.item.id === s.id ? (
                    <>
                      <select aria-label="Character to give it to" value={taking.to} onChange={(e) => pickTarget(s, e.target.value)}>
                        <option value="">to which character…</option>
                        {saves.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      {taking.places?.map((p) => (
                        <button key={p.label} className="ghost" disabled={busy || !p.room} title={p.room ? '' : 'no room there'} onClick={() => void run(async () => void (await api.unstore(s.id, taking.to, p.place))).then(() => setTaking(undefined))}>
                          {p.label}
                        </button>
                      ))}
                      <button className="ghost" onClick={() => setTaking(undefined)}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button className="ghost" disabled={!saves.length} onClick={() => pickTarget(s, saves.length === 1 ? saves[0].id : '')}>
                      Put into a save…
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <h4>Store an item</h4>
      <div className="row">
        <select aria-label="Character to store from" value={source} onChange={(e) => setFrom(e.target.value)}>
          <option value="">from which character…</option>
          {saves.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {source && <input placeholder="Filter by name" aria-label="Filter items by name" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      </div>
      {saves.length === 0 && <p className="note">Send your saves first.</p>}
      {source && held && (
        <table className="plain">
          <tbody>
            {shown.slice(0, 300).map((h) => (
              <tr key={`${h.label}:${h.key}:${h.x}:${h.y}`}>
                <td>
                  <ItemName it={h} />
                </td>
                <td>{h.label}</td>
                <td className="acts">
                  {h.problem ? (
                    <span className="dim" title={h.problem}>
                      cannot be stored: {h.problem}
                    </span>
                  ) : (
                    <button className="ghost" disabled={busy} onClick={() => void run(async () => void (await api.store(source, h)))}>
                      Store
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr>
                <td className="dim">Nothing in the bags or stash{q ? ' by that name' : ''}. What a character wears is not listed: take it off in the game first.</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </section>
  );
}

function Trades({ me, trades, mine, others, busy, run }: { me: Me; trades: Trade[]; mine: StoredItem[]; others: StoredItem[]; busy: boolean; run: Run }) {
  const [to, setTo] = useState('');
  const [give, setGive] = useState<number[]>([]);
  const [want, setWant] = useState<number[]>([]);
  const [note, setNote] = useState('');
  const [players, setPlayers] = useState<string[]>([]);
  useEffect(() => {
    api
      .users()
      .then((u) => setPlayers(u.map((x) => x.name).filter((n) => n !== me.name)))
      .catch(() => undefined);
  }, [me.name]);
  const free = mine.filter((s) => s.state === 'stored' && !s.leaving);
  const theirs = others.filter((s) => s.owner === to);
  const toggle = (list: number[], set: (v: number[]) => void, id: number) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const side = (label: string, items: StoredItem[]) => (
    <div>
      <b>{label}</b>
      {items.length ? (
        items.map((i) => (
          <div key={i.id}>
            <ItemName it={i} />
          </div>
        ))
      ) : (
        <div className="dim">nothing</div>
      )}
    </div>
  );
  return (
    <section className="panel">
      <h3>Trades</h3>
      {trades.length === 0 && <p className="note">No trades yet.</p>}
      {trades.map((t) => {
        const mineToAnswer = t.state === 'open' && t.to === me.name;
        return (
          <div key={t.id} className={'trade' + (t.state === 'open' ? ' open' : '')}>
            <div className="meta">
              {t.from === me.name ? `You offered ${t.to}` : `${t.from} offers you`} · {when(t.created)} · {t.state === 'open' ? 'waiting for an answer' : t.state === 'done' ? 'done' : t.state}
              {t.note && <i> · “{t.note}”</i>}
            </div>
            <div className="sides">
              {side(t.from === me.name ? 'You give' : `${t.from} gives`, t.give)}
              {side(t.from === me.name ? `${t.to} gives` : 'You give', t.want)}
            </div>
            {t.state === 'open' && (
              <div className="row">
                {mineToAnswer && (
                  <>
                    <button disabled={busy} onClick={() => void run(async () => void (await api.answerTrade(t.id, 'accept')))}>
                      Accept
                    </button>
                    <button className="ghost" disabled={busy} onClick={() => void run(async () => void (await api.answerTrade(t.id, 'decline')))}>
                      Decline
                    </button>
                  </>
                )}
                {t.from === me.name && (
                  <button className="ghost" disabled={busy} onClick={() => void run(async () => void (await api.answerTrade(t.id, 'cancel')))}>
                    Take the offer back
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
      <h4>Offer a trade</h4>
      <p className="note">Trades are between items in storage. Offer some of yours, ask for some of theirs, or give without asking for anything. Everything changes hands when the other player accepts.</p>
      <div className="row">
        <select
          aria-label="Player to trade with"
          value={to}
          onChange={(e) => {
            setTo(e.target.value);
            setWant([]);
          }}
        >
          <option value="">with which player…</option>
          {players.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <input placeholder="A note (optional)" aria-label="Note for the trade" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      {to && (
        <div className="sides">
          <div>
            <b>You give</b>
            {free.map((s) => (
              <label key={s.id}>
                <input type="checkbox" checked={give.includes(s.id)} onChange={() => toggle(give, setGive, s.id)} /> <ItemName it={s} />
              </label>
            ))}
            {free.length === 0 && <div className="dim">nothing free in your storage</div>}
          </div>
          <div>
            <b>{to} gives</b>
            {theirs.map((s) => (
              <label key={s.id}>
                <input type="checkbox" checked={want.includes(s.id)} onChange={() => toggle(want, setWant, s.id)} /> <ItemName it={s} />
              </label>
            ))}
            {theirs.length === 0 && <div className="dim">{to} has nothing in storage</div>}
          </div>
        </div>
      )}
      {to && (
        <div className="row">
          <button
            disabled={busy || (!give.length && !want.length)}
            onClick={() =>
              void run(async () => {
                await api.offerTrade(to, give, want, note);
                setGive([]);
                setWant([]);
                setNote('');
                return `Offered to ${to}.`;
              })
            }
          >
            Offer
          </button>
        </div>
      )}
    </section>
  );
}
