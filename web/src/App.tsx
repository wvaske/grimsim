import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { TabActive } from './pins.ts';
import { SkillCard, SkillLine, useAllSkills } from './SkillTip.tsx';
import { searchSkills } from './skillinfo.ts';
import { SkillPriority } from './SkillPriority.tsx';
import { clampLevel, MAX_LEVEL, newBuild, pointsOf, setAttributePoints } from '../../src/core/newbuild.ts';
import { readKept, writeKept } from './kept.ts';
import type { AttackView, ItemView, PetView, SimResult, SkillView, StatValue } from '../../src/core/engine/sim.ts';
import { OTHER_RING, SLOTS, slotWords, type Build, type Contribution, type ItemRef, type Slot } from '../../src/core/engine/types.ts';
import type { ItemEntry } from '../../src/core/items.ts';
import type { SeenVariant } from '../../src/core/seen.ts';
import { api, settled, tex, type CharEntry, type CharacterResponse, type Moved, type Status } from './api.ts';
import { Settings } from './Settings.tsx';
import { Account } from './Account.tsx';
import { Players } from './Players.tsx';
import { clearLink, findLinked, readLink, type Link } from './links.tsx';
import { Exchange } from './Exchange.tsx';
import type { Me } from './api.ts';
import { Items } from './Items.tsx';
import { Compare } from './Compare.tsx';
import { AutoSaver } from './autosave.ts';
import { FoundItems, movesText } from './FoundItems.tsx';
import { besideOf, Deltas, ItemCompare, SkillPointsLine } from './ItemCompare.tsx';
import { applyPick, type PartKey } from './itemdiff.ts';
import { SortTh, useSort } from './SortTh.tsx';
import { sortRows } from './sorting.ts';
import { metricsOf, skillPointChange } from '../../src/core/metrics.ts';
import { Live } from './Live.tsx';
import { ItemBench } from './ItemBench.tsx';
import { Boss } from './Boss.tsx';
import { EquipAsk, hasAttached } from './EquipAsk.tsx';
import { SetPieces } from './SetPieces.tsx';
import { AscendPick, classesOf } from './AscendPick.tsx';
import { fitOfClass, fitLabel } from '../../src/core/fits.ts';
import { SkillTree } from './SkillTree.tsx';
import { SkillDetail } from './SkillDetail.tsx';
import { Devotions } from './Devotions.tsx';

import { Damage, DamageOverview } from './Damage.tsx';
import { Debuffs, GrantedSkillView } from './Debuffs.tsx';
import { PaperDoll, PetConversions, PetDamageTable, PetOverview } from './PetSummary.tsx';
export const TYPE_LABEL: Record<string, string> = {
  Physical: 'Physical',
  Pierce: 'Piercing',
  Fire: 'Fire',
  Cold: 'Cold',
  Lightning: 'Lightning',
  Poison: 'Acid',
  Life: 'Vitality',
  Aether: 'Aether',
  Chaos: 'Chaos',
  SlowPhysical: 'Internal Trauma',
  SlowBleeding: 'Bleeding',
  SlowFire: 'Burn',
  SlowCold: 'Frostburn',
  SlowLightning: 'Electrocute',
  SlowPoison: 'Poison',
  SlowLife: 'Vitality Decay',
};
export const typeClass = (t: string) => 't-' + t.replace(/^Slow/, '').toLowerCase();

export function n(x: number, digits = 0): string {
  const d = Math.abs(x) < 100 && !Number.isInteger(Math.round(x * 10) / 10) ? Math.max(digits, 1) : digits;
  return x.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: 0 });
}
const range = (a: number, b: number) => (Math.abs(a - b) < 0.5 ? n(a) : `${n(a)}–${n(b)}`);

const TABS = ['Overview', 'Damage', 'Debuffs', 'Equipment', 'Skills', 'Devotions', 'Pets', 'All stats', 'Boss', 'Compare', 'Live', 'Item database', 'Exchange'] as const;
type Tab = (typeof TABS)[number];

export function App({ me, onSignedOut }: { me?: Me; onSignedOut?: () => void } = {}) {
  const [status, setStatus] = useState<Status>();
  const [chars, setChars] = useState<CharEntry[]>([]);
  const [id, setId] = useState<string>();
  const [data, setData] = useState<CharacterResponse>();
  // an item of the item database opened to compare, roll or add to a save
  const [bench, setBench] = useState<{ entry: ItemEntry; roll: boolean }>();
  // an item of the item database about to be put on the open character
  const [equipping, setEquipping] = useState<{ entry: ItemEntry; slot?: Slot; affixes?: { prefix?: string; suffix?: string; ascendant?: string }; variant?: SeenVariant }>();
  /** What was last put on from the item database, in words. */
  const [equipped, setEquipped] = useState('');
  useEffect(() => setEquipped(''), [id]);
  const [tab, setTabNow] = useState<Tab>(() => readKept<Tab>('grimsim.tab', 'Overview', (v) => (TABS as readonly unknown[]).includes(v)));
  /** Tabs that have been opened: they stay as they were left, hidden, until they are opened again. */
  const [seen, setSeen] = useState<Set<Tab>>(() => new Set([tab]));
  /** How far down each tab was scrolled when it was left. */
  const scrolls = useRef<Partial<Record<Tab, number>>>({});
  useLayoutEffect(() => {
    writeKept('grimsim.tab', tab);
    window.scrollTo(0, scrolls.current[tab] ?? 0);
  }, [tab]);
  const [error, setError] = useState('');
  const [showSettings, setShowSettings] = useState(false);
  const [showAccount, setShowAccount] = useState(false);
  /** The player whose shared characters are shown, or undefined when that panel is closed. */
  const [player, setPlayer] = useState<string>();
  /** A link in the address bar that has yet to be followed (the characters may still be loading). */
  const [link, setLink] = useState<Link | undefined>(() => (me ? readLink() : undefined));
  const linkTurn = useRef(0);
  /** Whether the list of characters has come in: a link is followed only then. */
  const [listed, setListed] = useState(false);
  useEffect(() => {
    if (!me) return;
    const read = () => setLink(readLink());
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, [me]);
  /** The name being typed for "Save as", or undefined when the box is closed. */
  const [saveAs, setSaveAs] = useState<string>();
  /** The name and level being typed for a new character, or undefined when the box is closed. */
  const [fresh, setFresh] = useState<{ name: string; level: string }>();
  const [showBasics, setShowBasics] = useState(false);
  const creating = useRef(false);
  const [note, setNote] = useState('');
  /** The character the data on screen belongs to; differs from `id` while another one is loading. */
  const [loadedId, setLoadedId] = useState<string>();
  /** Bumped to load the current character again (it may have been changed on the Compare tab). */
  const [reload, setReload] = useState(0);
  /** The build as last changed, ahead of `data` while its simulation is still running. */
  const buildRef = useRef<Build | undefined>(undefined);
  const seq = useRef(0);
  const saver = useRef<AutoSaver | undefined>(undefined);
  /** A saved build the autosave just made of the game save on screen: already loaded, no need to fetch it. */
  const adopted = useRef<string | undefined>(undefined);
  const charsRef = useRef<CharEntry[]>([]);
  charsRef.current = chars;
  /** Set by the Compare tab: writes its pending changes. */
  const compareFlush = useRef<(() => Promise<boolean>) | undefined>(undefined);

  const refresh = async () => {
    try {
      const s = await api.status();
      setStatus(s);
      if (!s.ready && !s.accounts) setShowSettings(true);
      const list = await api.characters();
      setChars(list);
      setListed(true);
      setId((cur) => (cur && list.some((c) => c.id === cur) ? cur : list[0]?.id));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    void refresh();
  }, []);
  useEffect(() => {
    if (!id || !status?.ready) return;
    if (adopted.current === id) {
      adopted.current = undefined;
      return;
    }
    let stale = false;
    setError('');
    api
      .character(id)
      .then((d) => {
        if (stale) return;
        setSaveAs(undefined);
        setLoadedId(id);
        setData(d);
        buildRef.current = d.build;
        seq.current++;
        const mine = new AutoSaver(
          { id, name: d.build.name, from: charsRef.current.find((c) => c.id === id)?.from },
          {
            onFork: (t) => {
              if (saver.current !== mine) return;
              // the game save stays as it is; from here on the screen shows the saved build made of it
              adopted.current = t.id;
              setId(t.id);
              setLoadedId(t.id);
              setData((cur) => cur && { ...cur, build: { ...cur.build, name: t.name }, sim: { ...cur.sim, name: t.name } });
              api.characters().then(setChars).catch((e) => setError((e as Error).message));
            },
            onSaved: (t) => saver.current === mine && setNote(`Saved as "${t.name}" at ${new Date().toLocaleTimeString()}`),
            onError: (e) => setError(`Could not save: ${e.message}`),
          },
        );
        saver.current = mine;
      })
      .catch((e) => !stale && setError((e as Error).message));
    return () => {
      stale = true;
    };
  }, [id, status?.ready, reload]);

  /**
   * Re-run the simulation with a changed build and keep the change: a saved build is written over,
   * a game save gets a saved build of its own (the save file is never touched). `transient` changes
   * to a game save are shown but not kept.
   */
  const change = (fn: (b: Build) => void, transient = false) => {
    if (!buildRef.current || loadedId !== id) return;
    const build: Build = structuredClone(buildRef.current);
    fn(build);
    buildRef.current = build;
    const mine = ++seq.current;
    if (!transient || saver.current?.target.id.startsWith('saved:')) saver.current?.queue(build);
    api
      .simulate(build)
      .then((sim) => {
        // a later change, or another character, has taken over
        if (seq.current !== mine) return;
        setData((cur) => cur && { ...cur, build: { ...build, name: cur.build.name }, sim: { ...sim, name: cur.build.name } });
      })
      .catch((e) => setError((e as Error).message));
  };
  /** Every item of a set on the open character. */
  const equipSet = async (set: string, keep: boolean): Promise<string> => {
    const build = buildRef.current;
    if (!build) throw new Error('no character is open');
    const r = await api.equipSet(build, set, keep);
    const slots = Object.entries(r.equipment) as [Slot, ItemRef | null][];
    if (slots.length)
      change((b) => {
        for (const [slot, ref] of slots) {
          if (ref) b.equipment[slot] = ref;
          else delete b.equipment[slot];
        }
      });
    return [
      slots.length ? `${r.placed.length} pieces are on ${build.name} now (${slots.filter(([, x]) => x).length} put on). The game save is not changed.` : 'Every piece was already worn.',
      r.left.length ? `No slot for: ${r.left.join(', ')}.` : '',
      r.dropped.length ? `Did not fit and were left off: ${r.dropped.join(', ')}.` : '',
    ]
      .filter(Boolean)
      .join(' ');
  };

  /** True when everything changed so far is on the server; false when a write failed (the error is on screen). */
  const flushAll = async () => {
    const mine = (await saver.current?.flush()) ?? true;
    const theirs = (await compareFlush.current?.()) ?? true;
    return mine && theirs;
  };
  const pickCharacter = async (next: string) => {
    // leaving would drop a change that could not be written
    if (!(await flushAll())) return;
    setNote('');
    // a build the autosave made during that flush is on screen already, but only until the next one loads
    if (adopted.current !== next) adopted.current = undefined;
    setId(next);
  };
  const setTab = async (t: Tab) => {
    if (t === tab) return;
    if (!(await flushAll())) return;
    // builds can be changed on the Compare tab, the one on screen included
    if (tab === 'Compare') {
      api.characters().then(setChars).catch((e) => setError((e as Error).message));
      setReload((r) => r + 1);
    }
    scrolls.current[tab] = window.scrollY;
    setSeen((s) => new Set(s).add(t));
    setTabNow(t);
  };
  // Compare reads the builds afresh each time it is opened, so it is not kept
  const pane = (t: Tab, node: () => ReactNode) =>
    (t === tab || (seen.has(t) && t !== 'Compare')) && (
      <div className="pane" key={t} hidden={t !== tab}>
        <TabActive.Provider value={t === tab}>{node()}</TabActive.Provider>
      </div>
    );

  const loaded = loadedId === id;
  const isSaved = loaded && !!id?.startsWith('saved:');
  /** Keep a copy of the current build under a new name and switch to it. */
  const saveBuild = async (name: string) => {
    if (!data || !loaded || !buildRef.current) return;
    try {
      if (!(await flushAll())) return;
      const current = chars.find((c) => c.id === id);
      const r = await api.saveBuild(name.trim(), buildRef.current, isSaved ? current?.from : current?.name);
      setSaveAs(undefined);
      setChars(await api.characters());
      setId(r.id);
      setNote(`Saved "${r.name}"`);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  /** Start a character with nothing: it is kept as a saved build of its own and opened. */
  const createCharacter = async (name: string, level: number) => {
    // one at a time: a second press while the first is being saved makes nothing
    if (creating.current) return;
    creating.current = true;
    try {
      if (!(await flushAll())) return;
      const r = await api.saveBuild(name.trim(), newBuild(name.trim(), level), undefined, undefined, true);
      setFresh(undefined);
      setChars(await api.characters());
      setId(r.id);
      setShowBasics(true);
      setNote(`Made "${r.name}": choose its classes on the Skills tab`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      creating.current = false;
    }
  };
  const deleteBuild = async () => {
    if (!id || !isSaved || !window.confirm(`Delete the saved build "${data?.sim.name}"? This cannot be undone.`)) return;
    try {
      await api.deleteBuild(id);
      setNote('');
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const sim = data?.sim;
  /** The player's own characters: what others share is looked at, not searched for items or watched. */
  const own = chars.filter((c) => c.source !== 'shared');
  const viewing = chars.find((c) => c.id === id && c.source === 'shared');
  /** Open one of the characters on the list, on the simulator's tabs. */
  const openChar = (cid: string) => {
    if (tab === 'Exchange') void setTab('Overview');
    if (cid !== id) void pickCharacter(cid);
  };
  useEffect(() => {
    if (!link || !me || !listed) return;
    setLink(undefined);
    clearLink();
    setError('');
    // a link followed after this one wins
    const turn = ++linkTurn.current;
    // the list is fetched again first: the character may have been shared a moment ago
    void api
      .characters()
      .catch(() => chars)
      .then((list) => {
        if (turn !== linkTurn.current) return;
        setChars(list);
        if (link.kind === 'player') return setPlayer(link.name);
        const c = findLinked(list, me.name, link.owner, link.char);
        if (c) {
          setPlayer(undefined);
          openChar(c.id);
        } else {
          // not shared with this player, or gone: what that player does share is shown instead
          setError(link.owner.toLowerCase() === me.name.toLowerCase() ? 'That link points at a character of yours that is no longer here.' : `${link.owner} has not shared that character with you, or it is no longer there.`);
          setPlayer(link.owner);
        }
      });
  }, [link, listed]);
  return (
    <div className="app">
      <header>
        <h1>grimsim</h1>
        <label className="picker">
          <span>Character</span>
          <select
            value={id ?? ''}
            onChange={(e) => void pickCharacter(e.target.value)}
          >
            {chars.some((c) => c.source === 'saved') && (
              <optgroup label="Saved builds">
                {chars
                  .filter((c) => c.source === 'saved')
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {c.level} {c.className}
                    </option>
                  ))}
              </optgroup>
            )}
            <optgroup label="Game saves">
              {chars
                .filter((c) => c.source !== 'saved' && c.source !== 'shared')
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.level} {c.className}
                    {c.source === 'ssh' ? ' (remote)' : ''}
                  </option>
                ))}
            </optgroup>
            {chars.some((c) => c.source === 'shared') && (
              <optgroup label="Shared with me">
                {chars
                  .filter((c) => c.source === 'shared')
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {c.level} {c.className}
                    </option>
                  ))}
              </optgroup>
            )}
          </select>
        </label>
        {fresh === undefined ? (
          <button className="ghost" title="Start a character with no classes, skills or gear" onClick={() => setFresh({ name: '', level: String(MAX_LEVEL) })}>
            New…
          </button>
        ) : (
          <form
            className="saveas"
            onSubmit={(e) => {
              e.preventDefault();
              void createCharacter(fresh.name, clampLevel(Number(fresh.level)));
            }}
          >
            <input autoFocus placeholder="Name of the new character" aria-label="Name of the new character" maxLength={80} value={fresh.name} onChange={(e) => setFresh({ ...fresh, name: e.target.value })} />
            <input className="lvlbox" inputMode="numeric" aria-label="Level" title="Level" value={fresh.level} onChange={(e) => setFresh({ ...fresh, level: e.target.value.replace(/\D/g, '') })} />
            <button className="ghost" type="submit" disabled={!fresh.name.trim()}>
              Create
            </button>
            <button className="ghost" type="button" onClick={() => setFresh(undefined)}>
              Cancel
            </button>
          </form>
        )}
        {sim && (
          <label className="picker">
            <span>Difficulty</span>
            <select value={sim.difficulty} onChange={(e) => change((b) => void (b.difficulty = Number(e.target.value)), true)}>
              <option value={0}>Normal</option>
              <option value={1}>Elite</option>
              <option value={2}>Ultimate</option>
            </select>
          </label>
        )}
        <nav>
          {TABS.filter((t) => t !== 'Exchange' || me).map((t) => (
            <button key={t} className={t === tab ? 'on' : ''} title={t === 'Exchange' ? 'Your saves, the items you keep on the server, and trades' : undefined} onClick={() => void setTab(t)}>
              {t}
            </button>
          ))}
        </nav>
        {me ? (
          <>
            <button className="ghost" aria-expanded={player !== undefined} title="The players here and the characters they share with you" onClick={() => setPlayer((p) => (p === undefined ? me.name : undefined))}>
              Players
            </button>
            <button className="ghost" aria-expanded={showAccount} onClick={() => setShowAccount((v) => !v)}>
              {me.name}
            </button>
          </>
        ) : (
          <button className="ghost" onClick={() => setShowSettings((v) => !v)}>
            Sources
          </button>
        )}
      </header>
      {showAccount && me && <Account me={me} character={own.find((c) => c.id === id)} onSignedOut={() => onSignedOut?.()} onClose={() => setShowAccount(false)} onShared={() => api.characters().then(setChars).catch((e) => setError((e as Error).message))} />}
      {player !== undefined && me && (
        <Players
          me={me}
          chars={chars}
          player={player}
          onPlayer={setPlayer}
          onOpen={(cid) => {
            setPlayer(undefined);
            openChar(cid);
          }}
          onClose={() => setPlayer(undefined)}
        />
      )}
      {showSettings && status && !status.accounts && <Settings status={status} onChanged={refresh} onClose={() => setShowSettings(false)} />}
      {error && <div className="banner bad">{error}</div>}
      {status && !status.ready && <div className="banner bad">{status.error} {status.accounts ? 'The game files are not set up on this server yet.' : 'Set the game directory under Sources.'}</div>}
      {me && (tab === 'Exchange' || (!sim && chars.length === 0)) && (
        <main>
          {!sim && chars.length === 0 && tab !== 'Exchange' && <div className="banner">Welcome, {me.name}. Send your Grim Dawn saves to begin, or start a character from nothing with New…</div>}
          <Exchange me={me} chars={own} onChanged={() => void refresh()} />
        </main>
      )}
      {sim && (
        <main hidden={tab === 'Exchange'}>
          {tab !== 'Compare' && tab !== 'Live' && (
            <>
          <div className="title">
            <h2>{sim.name}</h2>
            <span>
              Level {sim.level} {sim.className}
            </span>
            {saveAs === undefined ? (
              <button className="ghost" disabled={!loaded} onClick={() => setSaveAs((isSaved ? `${sim.name} copy` : sim.name).slice(0, 80))}>
                Save as…
              </button>
            ) : (
              <form
                className="saveas"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveBuild(saveAs);
                }}
              >
                <input autoFocus aria-label="Name for the saved build" maxLength={80} value={saveAs} onChange={(e) => setSaveAs(e.target.value)} />
                <button className="ghost" type="submit" disabled={!saveAs.trim()}>
                  Save
                </button>
                <button className="ghost" type="button" onClick={() => setSaveAs(undefined)}>
                  Cancel
                </button>
              </form>
            )}
            <button className="ghost" aria-expanded={showBasics} disabled={!loaded} onClick={() => setShowBasics((v) => !v)}>
              Level and attributes
            </button>
            {isSaved && (
              <button className="ghost" onClick={() => void deleteBuild()}>
                Delete saved build
              </button>
            )}
            {note ? <span className="saved-note">{note}</span> : <span className="meta">{isSaved ? 'Changes are saved as you make them.' : viewing ? `This is ${viewing.owner}'s character. Change anything and a copy of your own is made; theirs is not touched.` : 'Change anything and a saved build of this character is made for you; the game save is not touched.'}</span>}
          </div>
          {showBasics && data && loaded && <Basics build={data.build} onChange={change} />}
          {[...sim.warnings, ...(data?.saveWarnings.filter((w) => !/block (1|8) /.test(w)) ?? [])].map((w) => (
            <div className="banner" key={w}>
              {w}
            </div>
          ))}
            </>
          )}
          {pane('Overview', () => <Overview sim={sim} onPets={() => void setTab('Pets')} onDamage={() => void setTab('Damage')} />)}
          {data && pane('Equipment', () => <Equipment sim={sim} build={data.build} onChange={change} chars={own} charId={id} onEquipSet={loaded ? equipSet : undefined} />)}
          {pane('Compare', () => <Compare chars={chars} currentId={id} onCharsChanged={() => api.characters().then(setChars).catch((e) => setError((e as Error).message))} flushRef={compareFlush} />)}
          {data && pane('Skills', () => (
            <SkillsPane build={data.build} sim={sim} onChange={change} />
          ))}
          {data && pane('Devotions', () => <Devotions build={data.build} sim={sim} onChange={change} />)}
          {pane('Pets', () => <Pets sim={sim} />)}
          {pane('Damage', () => <Damage sim={sim} />)}
          {pane('Debuffs', () => <Debuffs sim={sim} />)}
          {pane('All stats', () => <AllStats sim={sim} />)}
          {data && pane('Boss', () => <Boss build={data.build} sim={sim} />)}
          {pane('Live', () => <Live chars={own} currentId={id} />)}
          {pane('Item database', () => (
            <>
              {equipped && <div className="banner good">{equipped}</div>}
              <Items keep="grimsim.items" charId={id} sim={sim} onBench={(entry, roll) => setBench({ entry, roll })} onEquip={data && loaded ? (entry, variant) => setEquipping({ entry, variant }) : undefined} onEquipSet={data && loaded ? equipSet : undefined} />
              {bench && (
                <ItemBench
                  key={bench.entry.record}
                  entry={bench.entry}
                  startRolled={bench.roll}
                  build={data?.build}
                  sim={sim}
                  chars={own}
                  charId={id}
                  onClose={() => setBench(undefined)}
                  onEquip={data && loaded ? (slot, affixes) => setEquipping({ entry: bench.entry, slot, affixes }) : undefined}
                  onEquipSeen={data && loaded ? (variant) => setEquipping({ entry: bench.entry, variant }) : undefined}
                />
              )}
              {equipping && data && sim && (
                <EquipAsk
                  key={equipping.entry.record + (equipping.variant?.key ?? '')}
                  {...equipping}
                  build={data.build}
                  sim={sim}
                  onClose={() => setEquipping(undefined)}
                  onEquip={(fn, done) => {
                    change(fn);
                    setEquipping(undefined);
                    setBench(undefined);
                    setEquipped(`${done} on ${data.build.name}. It is on the Equipment tab; the game save is not changed.`);
                  }}
                />
              )}
            </>
          ))}
        </main>
      )}
    </div>
  );
}

// ---------- shared pieces ----------

function Parts({ parts, unit }: { parts: Contribution[]; unit?: string }) {
  const sorted = useMemo(() => [...parts].sort((a, b) => Math.abs(b.value) - Math.abs(a.value)), [parts]);
  return (
    <ul className="parts">
      {sorted.map((p, i) => (
        <li key={i}>
          <b className={p.value < 0 ? 'neg' : ''}>
            {p.value > 0 ? '+' : ''}
            {n(p.value, 1)}
            {unit}
          </b>
          <span>{p.source.name}</span>
          {p.source.detail && <i>{p.source.detail}</i>}
        </li>
      ))}
    </ul>
  );
}

function Stat({ s, value }: { s: StatValue; value?: string }) {
  const [open, setOpen] = useState(false);
  const unit = s.unit === '-%' ? '%' : s.unit;
  const can = s.parts.length > 0;
  return (
    <div className={'stat' + (open ? ' open' : '')}>
      <button className="row" disabled={!can} onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="label">{s.label}</span>
        <span className="value">
          {value ?? n(s.value, 1) + unit}
        </span>
      </button>
      {s.note && <div className="note">{s.note}</div>}
      {open && <Parts parts={s.parts} unit={unit} />}
    </div>
  );
}

function Panel({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="panel">
      <h3>
        {title}
        {aside && <small>{aside}</small>}
      </h3>
      {children}
    </section>
  );
}

// ---------- overview ----------

function Overview({ sim, onPets, onDamage }: { sim: SimResult; onPets: () => void; onDamage: () => void }) {
  return (
    <div className="grid">
      <PaperDoll items={sim.items} />
      <DamageOverview sim={sim} onOpen={onDamage} />
      {sim.pets.length > 0 && <PetOverview sim={sim} onOpen={onPets} />}
      {sim.sheet.map((g) => (
        <Panel key={g.title} title={g.title}>
          {g.stats.map((s) => (
            <Stat key={s.key} s={s} />
          ))}
        </Panel>
      ))}
      <Panel title="Resistances" aside="effective / total before cap">
        {sim.resistances.map((r) => (
          <ResistRow key={r.type} r={r} />
        ))}
      </Panel>
      <Panel title="Damage bonuses" aside="includes attribute bonus">
        {sim.damageBonuses
          .filter((s) => s.value)
          .map((s) => (
            <Stat key={s.key} s={s} />
          ))}
        {sim.conversions.length > 0 && (
          <div className="convlist">
            <h4>Conversion</h4>
            {sim.conversions.map((c, i) => (
              <div key={i} className="conv">
                {n(c.pct)}% <span className={typeClass(c.from)}>{TYPE_LABEL[c.from] ?? c.from}</span> → <span className={typeClass(c.to)}>{TYPE_LABEL[c.to] ?? c.to}</span>
                <i>{c.source.name}</i>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}

function ResistRow({ r }: { r: SimResult['resistances'][number] }) {
  const [open, setOpen] = useState(false);
  const over = r.total - r.cap;
  const cls = r.total < r.cap && r.cap < 100 ? (r.effective < 40 ? 'low' : 'mid') : 'ok';
  return (
    <div className={'stat' + (open ? ' open' : '')}>
      <button className="row" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className={'label ' + typeClass(r.type)}>{r.label}</span>
        <span className={'value res-' + cls}>
          {n(r.effective)}%{r.cap < 100 && <small>{over > 0 ? ` +${n(over)} over` : over < 0 ? ` ${n(over)} to cap` : ' at cap'}</small>}
        </span>
      </button>
      {open && (
        <>
          <Parts parts={r.parts} unit="%" />
          {r.capParts.length > 1 && (
            <>
              <div className="note">Maximum {r.cap}%</div>
              <Parts parts={r.capParts} unit="%" />
            </>
          )}
        </>
      )}
    </div>
  );
}

// ---------- equipment ----------

/** Which item types fit each equipment slot, and each attachable part. */
const SLOT_TYPES: Record<Slot, string[]> = {
  head: ['head'],
  amulet: ['amulet'],
  chest: ['chest'],
  legs: ['legs'],
  feet: ['feet'],
  hands: ['hands'],
  ring1: ['ring'],
  ring2: ['ring'],
  waist: ['waist'],
  shoulders: ['shoulders'],
  medal: ['medal'],
  relic: ['relic'],
  mainhand: ['weapon'],
  offhand: ['weapon', 'offhand', 'shield'],
};
const PART_KEYS: PartKey[] = ['base', 'prefix', 'suffix', 'component', 'augment'];
const ROLE_KEY: Record<string, keyof ItemRef> = {
  prefix: 'prefix',
  suffix: 'suffix',
  'ascended affix': 'ascendant',
  'crafting bonus': 'modifier',
  component: 'component',
  'completion bonus': 'relicBonus',
  augment: 'augment',
};

/** For a list of moves: the points nothing on the priority list had room for. */
const stillPast = (left: number) => (left > 0 ? ` (${left} more had nowhere to go)` : '');

export function Equipment({ sim, build, onChange, chars, charId, onEquipSet }: { sim: SimResult; build: Build; onChange: (fn: (b: Build) => void) => void; chars: CharEntry[]; charId?: string; onEquipSet?: (set: string, keep: boolean) => Promise<string> }) {
  const [picking, setPicking] = useState<{ slot: Slot; part: PartKey }>();
  const bySlot = new Map(sim.items.map((it) => [it.slot, it]));

  // an item from the list tried on the build, to look at beside the worn one before taking it
  const [trial, setTrial] = useState<{ entry: ItemEntry; slot: Slot; sim?: SimResult; moved?: Moved; now?: { sim: SimResult; moved?: Moved }; error?: string }>();
  const trialSeq = useRef(0);
  const closeTrial = () => {
    trialSeq.current++;
    setTrial(undefined);
  };
  useEffect(closeTrial, [picking?.slot, picking?.part, build]);
  useEffect(() => {
    if (!trial) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && closeTrial();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [!!trial]);

  // an item chosen for a slot whose item has a component or augment: asked whether they move onto it
  const [asking, setAsking] = useState<{ entry: ItemEntry; slot?: Slot }>();
  /** `to` is the slot when it has been chosen already; a ring without one is asked which finger. */
  const pick = (e: ItemEntry, to?: Slot) => {
    if (!picking) return;
    const { part } = picking;
    const slot = to ?? picking.slot;
    if (part === 'base' && ((!to && OTHER_RING[slot]) || hasAttached(build, slot))) {
      closeTrial();
      setAsking({ entry: e, slot: to });
      return;
    }
    onChange((b) => applyPick(b, slot, part, e.record));
    setPicking(undefined);
  };
  // the slot whose item is being ascended, and the bonus chosen so far
  const [ascending, setAscending] = useState<{ slot: Slot; value: string }>();
  /** What a component or augment has to fit to go on the item in the slot. */
  const fitOf = (slot: Slot) => fitOfClass(bySlot.get(slot)?.itemClass ?? '');
  const tryOn = (e: ItemEntry, slot = picking?.slot) => {
    if (!picking || !slot) return;
    const mine = ++trialSeq.current;
    const next = structuredClone(build);
    applyPick(next, slot, picking.part, e.record);
    setTrial({ entry: e, slot });
    // a build with a priority list is judged with its over-cap points moved, on both sides
    const listed = !!build.skillPriority?.length;
    Promise.all([api.simulateMoved(next), listed ? api.simulateMoved(build) : undefined])
      .then(([after, now]) => trialSeq.current === mine && setTrial({ entry: e, slot, sim: after.sim, moved: after.moved, now }))
      .catch((err) => trialSeq.current === mine && setTrial({ entry: e, slot, error: (err as Error)?.message || String(err) || 'The simulation failed.' }));
  };

  if (picking) {
    // a ring can go on either finger, whichever slot the choosing started from
    const fingers: Slot[] = picking.part === 'base' && OTHER_RING[picking.slot] ? ['ring1', 'ring2'] : [];
    return (
      <>
        <div className="title">
          <h3>
            Choose {picking.part === 'base' ? 'an item' : `a ${picking.part}`} for {slotWords(picking.slot)}
          </h3>
          <button className="ghost" onClick={() => setPicking(undefined)}>
            Cancel
          </button>
        </div>
        {(picking.part === 'prefix' || picking.part === 'suffix') && (
          <div className="note">{fitOf(picking.slot) ? `Only the ${picking.part === 'prefix' ? 'prefixes' : 'suffixes'} the loot tables put on a ${fitLabel(fitOf(picking.slot)!)}.` : 'Affixes are not filtered by which items they can be on.'}</div>
        )}
        {(picking.part === 'component' || picking.part === 'augment') && fitOf(picking.slot) && (
          <div className="note">
            Only the {picking.part}s that can go on {bySlot.get(picking.slot)?.name ?? 'this item'} ({fitLabel(fitOf(picking.slot)!)}).
          </div>
        )}
        {picking.part === 'base' && (
          <>
            <FoundItems key={picking.slot} build={build} chars={chars} charId={charId} onChange={onChange} forSlot={picking.slot} onWorn={() => setPicking(undefined)} title={`Your own items for ${slotWords(picking.slot)}`} />
            <h3 className="or">Or any item in the game</h3>
          </>
        )}
        <Items
          fixedTypes={picking.part === 'base' ? SLOT_TYPES[picking.slot] : [picking.part]}
          fixedFits={picking.part !== 'base' && fitOf(picking.slot) ? [fitOf(picking.slot)!] : undefined}
          sim={sim}
          onPick={pick}
          pickLabel="Equip"
          onInspect={tryOn}
          inspectLabel="Compare"
        />
        {asking && (
          <EquipAsk
            key={asking.entry.record}
            entry={asking.entry}
            build={build}
            sim={sim}
            slot={asking.slot ?? (fingers.length ? undefined : picking.slot)}
            prefer={picking.slot}
            onClose={() => setAsking(undefined)}
            onEquip={(fn) => {
              onChange(fn);
              setAsking(undefined);
              setPicking(undefined);
            }}
          />
        )}
        {trial && (
          <div className="overlay" onClick={closeTrial}>
            <section className="panel trial" role="dialog" aria-label={`${trial.entry.name} beside what is worn`} onClick={(e) => e.stopPropagation()}>
              <div className="title">
                <h3>
                  {trial.entry.name} in {slotWords(trial.slot)}
                </h3>
                <span>
                  {fingers.length ? (
                    fingers.map((s) => (
                      <Fragment key={s}>
                        <button className={s === trial.slot ? undefined : 'ghost'} onClick={() => pick(trial.entry, s)}>
                          Equip in {slotWords(s)}
                        </button>{' '}
                      </Fragment>
                    ))
                  ) : (
                    <>
                      <button onClick={() => pick(trial.entry)}>Equip</button>{' '}
                    </>
                  )}
                  <button className="ghost" onClick={closeTrial}>
                    Close
                  </button>
                </span>
              </div>
              {fingers.length > 0 && (
                <div className="chips" role="group" aria-label="Which ring it takes the place of">
                  {fingers.map((s) => (
                    <button key={s} className={s === trial.slot ? 'on' : ''} aria-pressed={s === trial.slot} onClick={() => s !== trial.slot && tryOn(trial.entry, s)}>
                      In {slotWords(s)}: {bySlot.get(s) ? `replaces ${bySlot.get(s)!.name}` : 'empty'}
                    </button>
                  ))}
                </div>
              )}
              {trial.error && <div className="banner bad">{trial.error}</div>}
              {!trial.sim && !trial.error && <div className="meta">Trying it on…</div>}
              {trial.sim && (
                <>
                  <Deltas now={metricsOf(settled(trial.now ?? { sim }))} after={metricsOf(settled({ sim: trial.sim, moved: trial.moved }))} />
                  <SkillPointsLine points={skillPointChange(settled(trial.now ?? { sim }), settled({ sim: trial.sim, moved: trial.moved }))} />
                  {(trial.now?.moved || trial.moved) && (
                    <div className="meta">
                      Measured with the points past a cap moved down your priority list.{' '}
                      {trial.now?.moved ? `As worn now: ${movesText(trial.now.moved.moves)}${stillPast(trial.now.moved.left)}.` : 'As worn now, none are past a cap.'}{' '}
                      {trial.moved ? `With this on: ${movesText(trial.moved.moves)}${stillPast(trial.moved.left)}.` : 'With this on, none are past a cap.'}
                    </div>
                  )}
                  <ItemCompare next={trial.sim.items.find((i) => i.slot === trial.slot)} current={sim.items.filter((i) => i.slot === trial.slot)} currentTitle={fingers.length ? `Worn in ${slotWords(trial.slot)} (replaced)` : undefined} beside={fingers.length ? besideOf(sim, trial.slot) : undefined} />
                </>
              )}
            </section>
          </div>
        )}
      </>
    );
  }
  return (
    <>
      <FoundItems build={build} chars={chars} charId={charId} onChange={onChange} />
      <div className="grid items">
        {SLOTS.map((slot) => {
          const it = bySlot.get(slot);
          const ref = build.equipment[slot];
          return (
            <section className="panel item" key={slot}>
              <div className="slot">{slot}</div>
              {it ? <ItemBody it={it} onRemovePart={(role) => onChange((b) => void (b.equipment[slot] && delete b.equipment[slot][ROLE_KEY[role]]))} /> : <div className="meta">Empty</div>}
              <div className="actions">
                {PART_KEYS.filter((k) => k === 'base' || (ref && (!(k === 'component' || k === 'augment') || fitOf(slot)))).map((k) => (
                  <button key={k} className="ghost" onClick={() => setPicking({ slot, part: k })}>
                    {k === 'base' ? (ref ? 'Change item' : 'Add item') : ref?.[k] ? `Change ${k}` : `+ ${k}`}
                  </button>
                ))}
                {ref && slot !== 'relic' && (
                  <button className="ghost" onClick={() => setAscending({ slot, value: ref.ascendant ?? '' })}>
                    {ref.ascendant ? 'Change ascended bonus' : '+ ascended bonus'}
                  </button>
                )}
                {ref && (
                  <button className="ghost" onClick={() => onChange((b) => void delete b.equipment[slot])}>
                    Unequip
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
      {ascending && build.equipment[ascending.slot] && (
        <div className="overlay" onClick={() => setAscending(undefined)}>
          <section className="panel trial equipask ascendask" role="dialog" aria-label="Ascended bonus" onClick={(e) => e.stopPropagation()}>
            <div className="title">
              <h3>Ascend {bySlot.get(ascending.slot)?.name ?? ascending.slot}</h3>
              <button className="ghost" onClick={() => setAscending(undefined)}>
                Cancel
              </button>
            </div>
            <AscendPick record={build.equipment[ascending.slot]!.base} classes={classesOf(sim)} value={ascending.value} onChange={(value) => setAscending({ ...ascending, value })} />
            <div className="actions">
              <button
                onClick={() => {
                  const { slot, value } = ascending;
                  onChange((b) => {
                    const on = b.equipment[slot];
                    if (!on) return;
                    if (value) on.ascendant = value;
                    else delete on.ascendant;
                  });
                  setAscending(undefined);
                }}
              >
                {ascending.value ? 'Use this bonus' : 'No ascended bonus'}
              </button>
            </div>
          </section>
        </div>
      )}
      {sim.sets.length > 0 && (
        <div className="grid">
          {sim.sets.map((s) => (
            <Panel key={s.name} title={s.name} aside={`${s.count} of ${s.total} pieces`}>
              {s.lines.map((l, i) => (
                <div key={i} className="line">
                  {l}
                </div>
              ))}
              <SetPieces set={s.record} worn={new Set(s.members.filter((m) => m.worn).map((m) => m.record.toLowerCase()))} onEquipAll={onEquipSet} />
            </Panel>
          ))}
        </div>
      )}
    </>
  );
}

export function ItemBody({ it, onRemovePart }: { it: ItemView; onRemovePart?: (role: string) => void }) {
  return (
    <>
      {it.bitmap && <img className="art" src={tex(it.bitmap)} alt="" loading="lazy" />}
      <h3 className={'rarity-' + it.rarity.toLowerCase()}>{it.name}</h3>
      <div className="meta">
        {it.rarity} · level {it.level}
        {it.set ? ` · ${it.set}` : ''}
      </div>
      {it.awakening && <div className="line awaken">{it.awakening}</div>}
      {it.parts.map((p) => (
        <div key={p.role} className="part">
          {p.role !== 'base' && (
            <h4>
              {p.role}: {p.name}
              {onRemovePart && ROLE_KEY[p.role] && (
                <button className="ghost x" aria-label={`Remove ${p.role} ${p.name}`} onClick={() => onRemovePart(p.role)}>
                  ×
                </button>
              )}
            </h4>
          )}
          {p.lines.map((l, i) => (
            <div key={i} className={'line' + (l.startsWith('Pets:') ? ' pet' : '')}>
              <SkillLine text={l} />
            </div>
          ))}
          {p.skill && <GrantedSkillView skill={p.skill} />}
        </div>
      ))}
    </>
  );
}

// ---------- skills ----------

/** A box for a whole number. What is typed stays as typed (it can be emptied on the way to a new number); it is put right when the box is left. */
function NumberBox({ label, value, onSet }: { label: string; value: number; onSet: (n: number) => void }) {
  const [draft, setDraft] = useState<string>();
  return (
    <input
      inputMode="numeric"
      aria-label={label}
      value={draft ?? String(value)}
      onChange={(e) => {
        const t = e.target.value.replace(/\D/g, '').slice(0, 4);
        setDraft(t);
        if (t) onSet(Number(t));
      }}
      onBlur={() => setDraft(undefined)}
    />
  );
}

/** The character's level and where its attribute points went. */
function Basics({ build, onChange }: { build: Build; onChange: (fn: (b: Build) => void) => void }) {
  const points = pointsOf(build);
  const spent = points.physique + points.cunning + points.spirit;
  return (
    <section className="panel basics">
      <label className="picker">
        <span>Level</span>
        <NumberBox label="Level" value={build.level} onSet={(n) => onChange((b) => void (b.level = clampLevel(n)))} />
      </label>
      {(['physique', 'cunning', 'spirit'] as const).map((k) => (
        <label className="picker" key={k}>
          <span>Points in {k}</span>
          <NumberBox label={`Attribute points in ${k}`} value={points[k]} onSet={(n) => onChange((b) => setAttributePoints(b, k, n))} />
        </label>
      ))}
      <span className="meta">
        {spent} attribute {spent === 1 ? 'point' : 'points'} spent; levels give {build.level - 1}, and some quests give more.
      </span>
    </section>
  );
}

/** Look up any skill of any class: what it is and who has it. */
function SkillSearch() {
  const all = useAllSkills();
  const [text, setText] = useState('');
  const found = useMemo(() => searchSkills(all, text), [all, text]);
  return (
    <section className="panel skillsearch">
      <input className="search" type="search" placeholder="Look up a skill of any class: by name, class, or what it does…" aria-label="Look up a skill of any class" value={text} onChange={(e) => setText(e.target.value)} />
      {text.trim() !== '' && (
        <>
          <div className="meta">
            {found.length === 0 ? 'No class skill matches.' : `${found.length} ${found.length === 1 ? 'skill' : 'skills'}${found.length > 30 ? ', the first 30 shown' : ''}`}
          </div>
          <div className="skillcards">
            {found.slice(0, 30).map((s) => (
              <SkillCard key={s.skill.record} s={s} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

export function Skills({ sim, onToggle, onDetail }: { sim: SimResult; onToggle: (record: string, on: boolean) => void; onDetail?: (record: string) => void }) {
  const groups = useMemo(() => {
    const m = new Map<string, SkillView[]>();
    for (const s of sim.skills) m.set(s.group, [...(m.get(s.group) ?? []), s]);
    return [...m];
  }, [sim]);
  return (
    <div className="grid skills">
      {groups.map(([g, list]) => (
        <Panel key={g} title={g} aside={`${list.length}`}>
          {list.map((s) => (
            <SkillRow key={s.record} s={s} onToggle={onToggle} onDetail={onDetail} />
          ))}
        </Panel>
      ))}
    </div>
  );
}

/** The Skills tab: the tree, the priority list and every skill, with one window for a skill's totals. */
function SkillsPane({ build, sim, onChange }: { build: Build; sim: SimResult; onChange: (fn: (b: Build) => void) => void }) {
  const [detail, setDetail] = useState<string>();
  const close = useCallback(() => setDetail(undefined), []);
  return (
    <>
      <SkillSearch />
      <SkillTree build={build} sim={sim} onChange={onChange} onDetail={setDetail} />
      <SkillPriority build={build} onChange={onChange} />
      <Skills sim={sim} onToggle={(rec, on) => onChange((b) => void (b.toggles[rec] = on))} onDetail={setDetail} />
      {detail && <SkillDetail sim={sim} record={detail} onClose={close} />}
    </>
  );
}

function SkillRow({ s, onToggle, onDetail }: { s: SkillView; onToggle: (record: string, on: boolean) => void; onDetail?: (record: string) => void }) {
  const [open, setOpen] = useState(false);
  const bonus = s.level - s.base;
  return (
    <div className={'stat skill' + (open ? ' open' : '')}>
      <button className="row" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className="label">
          {s.parent && <em>↳ </em>}
          {s.name}
          {s.applied && <mark title="Its stats are counted on the character">active</mark>}
          {s.boundProc && <mark className="proc">{s.boundProc}</mark>}
          {s.power && (s.power.boundTo ? <mark className="proc">on {s.power.boundToName}</mark> : <mark className="unbound">not bound</mark>)}
        </span>
        <span className="value">
          {s.level}
          {s.group !== 'Devotion' && <small>/{s.cap}</small>}
          {bonus > 0 && <small className="plus"> ({s.base}+{bonus})</small>}
        </span>
      </button>
      {open && (
        <div className="detail">
          {s.toggleable && (
            <label className="toggle">
              <input type="checkbox" checked={s.applied} onChange={(e) => onToggle(s.record, e.target.checked)} />
              Count this skill's bonuses as active
            </label>
          )}
          {onDetail && (s.totals || s.parentRecord) && (
            <button className="link" onClick={() => onDetail(s.record)}>
              {s.parentRecord ? `Totals of ${s.parent} with its modifiers` : 'Totals with its modifiers'}
            </button>
          )}
          {s.levelParts.length > 1 && <Parts parts={s.levelParts} />}
          {s.lines.map((l, i) => (
            <div key={i} className="line">
              {l}
            </div>
          ))}
          {s.petLines.length > 0 && <h4>Bonus to all pets</h4>}
          {s.petLines.map((l, i) => (
            <div key={i} className="line pet">
              {l}
            </div>
          ))}
          {s.attack && <Attack a={s.attack} />}
          <div className="rec">{s.record}</div>
        </div>
      )}
    </div>
  );
}

// ---------- damage ----------

export function Attack({ a }: { a: AttackView }) {
  const d = a.damage;
  const { sort, click } = useSort<'type' | 'base' | 'converted' | 'pct' | 'result'>();
  if (!d.lines.length) return null;
  const mid = (lo: number, hi: number) => (lo + hi) / 2;
  const lines = sortRows(d.lines, sort, (l, k) => (k === 'type' ? (TYPE_LABEL[l.type] ?? l.type) : k === 'base' ? mid(l.baseMin, l.baseMax) : k === 'converted' ? mid(l.min, l.max) : k === 'pct' ? l.pct : mid(l.finalMin, l.finalMax)));
  return (
    <div className="attack">
      <div className="head">
        <b>{a.name}</b>
        <span className="total">
          {range(d.totalMin, d.totalMax)}
          {d.dotPerSecond > 0 && <small> + {n(d.dotPerSecond)}/s</small>}
        </span>
      </div>
      {a.notes.length > 0 && <div className="note">{a.notes.join(' · ')}</div>}
      <table>
        <thead>
          <tr>
            <SortTh k="type" sort={sort} onSort={click} text>
              Type
            </SortTh>
            <SortTh k="base" sort={sort} onSort={click}>
              Base
            </SortTh>
            <SortTh k="converted" sort={sort} onSort={click}>
              Converted
            </SortTh>
            <SortTh k="pct" sort={sort} onSort={click}>
              Bonus
            </SortTh>
            <SortTh k="result" sort={sort} onSort={click}>
              Result
            </SortTh>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.type} className={l.finalMax < 0.5 ? 'gone' : ''}>
              <td className={typeClass(l.type)}>{TYPE_LABEL[l.type] ?? l.type}</td>
              <td>{range(l.baseMin, l.baseMax)}</td>
              <td>{range(l.min, l.max)}</td>
              <td title={l.pctParts.map((p) => `${n(p.value, 1)}% ${p.source.name}`).join('\n')}>+{n(l.pct)}%</td>
              <td>
                {range(l.finalMin, l.finalMax)}
                {l.type.startsWith('Slow') && '/s'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {d.flows.map((f, i) => (
        <div key={i} className="flow">
          <span className={typeClass(f.from)}>
            {n(f.unconvertedAvg)} {TYPE_LABEL[f.from] ?? f.from}
          </span>
          {' → '}
          <span className={typeClass(f.to)}>
            {n(f.finalAvg)} {TYPE_LABEL[f.to] ?? f.to}
          </span>
          <i>
            {n(f.pct)}% converted by {f.source.name}
            {f.stage === 0 ? ' (skill)' : ''}
          </i>
        </div>
      ))}
    </div>
  );
}

// ---------- pets ----------

function Pets({ sim }: { sim: SimResult }) {
  if (!sim.pets.length) return <div className="banner">This character has no summons.</div>;
  return (
    <>
    <PetDamageTable summary={sim.petSummary} />
    <div className="pets">
      <aside>
        <Panel title="Bonuses to all pets">
          {sim.petBonuses.map((s) => (
            <Stat key={s.key} s={s} />
          ))}
          <PetConversions summary={sim.petSummary} />
        </Panel>
        {sim.allyBuffs.length > 0 && (
          <Panel title="Your buffs on pets" aside="active buffs with a radius">
            {sim.allyBuffs.map((s) => (
              <Stat key={s.key} s={s} />
            ))}
          </Panel>
        )}
      </aside>
      <div className="summons">
        {sim.pets.map((p) => (
          <PetCard key={p.skill} p={p} />
        ))}
      </div>
    </div>
    </>
  );
}

function PetCard({ p }: { p: PetView }) {
  const [vi, setVi] = useState(0);
  const v = p.variants[Math.min(vi, p.variants.length - 1)];
  const [showCount, setShowCount] = useState(false);
  return (
    <section className="panel pet">
      <h3>
        {p.skillName}
        <small>
          level {p.level}
          {p.source.detail ? ` · ${p.source.detail}` : ''}
        </small>
      </h3>
      <div className="meta">
        <button className="link" onClick={() => setShowCount((x) => !x)}>
          {p.count} summoned
        </button>
        {p.timeToLive ? ` · lasts ${n(p.timeToLive)}s` : ' · permanent'}
        {p.cooldown ? ` · ${n(p.cooldown, 1)}s recharge` : ''}
        {p.scalesWithPlayer && <mark>scales with player damage, not pet bonuses</mark>}
      </div>
      {showCount && <Parts parts={p.countParts} />}
      {p.variants.length > 1 && (
        <div className="variants">
          {p.variants.map((x, i) => (
            <button key={x.record} className={i === vi ? 'on' : ''} onClick={() => setVi(i)} title={x.record}>
              {x.name} {n(x.share * 100)}%
            </button>
          ))}
        </div>
      )}
      <div className="petbody">
        <div>
          <h4>
            {v.name} <small>~{n(v.dpsEstimate)} dps each (rough)</small>
          </h4>
          {v.stats.map((s) => (
            <Stat key={s.key} s={s} />
          ))}
          <h4>Resistances</h4>
          <div className="reslist">
            {v.resistances
              .filter((r) => r.value)
              .map((r) => (
                <span key={r.type} title={r.parts.map((x) => `${n(x.value)}% ${x.source.name}`).join('\n')}>
                  <em className={typeClass(r.type)}>{r.label.replace(' Resistance', '')}</em> {n(r.value)}%
                </span>
              ))}
          </div>
          {v.passives.length > 0 && <h4>Passives and auras</h4>}
          {v.passives.map((ps) => (
            <details key={ps.name}>
              <summary>
                {ps.name} <small>level {ps.level}</small>
              </summary>
              {ps.lines.map((l, i) => (
                <div key={i} className="line">
                  {l}
                </div>
              ))}
            </details>
          ))}
        </div>
        <div>
          {v.attacks.map((a) => (
            <Attack key={a.name + (a.record ?? '')} a={a} />
          ))}
        </div>
      </div>
    </section>
  );
}

// ---------- all stats ----------

function AllStats({ sim }: { sim: SimResult }) {
  const [q, setQ] = useState('');
  const f = (s: StatValue) => !q || (s.label + ' ' + s.key + ' ' + s.parts.map((p) => p.source.name).join(' ')).toLowerCase().includes(q.toLowerCase());
  return (
    <>
      <input className="search" placeholder="Filter by stat or by source (item, skill, constellation)…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="grid">
        <Panel title="Character" aside="raw totals from every source">
          {sim.allStats.filter(f).map((s) => (
            <Stat key={s.key} s={s} />
          ))}
        </Panel>
        <Panel title="Pets" aside="bonuses granted to all pets">
          {sim.petBonuses.filter(f).map((s) => (
            <Stat key={s.key} s={s} />
          ))}
        </Panel>
      </div>
    </>
  );
}
