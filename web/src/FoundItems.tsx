import { Fragment, useContext, useEffect, useMemo, useState } from 'react';
import { RARITIES, rarityOk, slotLabel } from './ownfilter.ts';
import { TabActive, usePins } from './pins.ts';
import { SkillLine } from './SkillTip.tsx';
import type { Candidate, Candidates, Metrics } from '../../src/core/candidates.ts';
import { OTHER_RING, slotWords, type Build, type Slot } from '../../src/core/engine/types.ts';
import { api, type CharEntry } from './api.ts';
import { n, TYPE_LABEL } from './App.tsx';
import { Deltas, ItemCompare, SkillPointsLine } from './ItemCompare.tsx';
import { SortTh, useSort } from './SortTh.tsx';
import { sortRows } from './sorting.ts';

/** The game save whose bags and stash go with a build: the save itself, or the one a saved build was made from. */
export function sourceFor(charId: string | undefined, chars: CharEntry[]): string | undefined {
  const me = chars.find((c) => c.id === charId);
  if (!me) return undefined;
  if (me.source !== 'saved') return me.id;
  const saves = chars.filter((c) => c.source !== 'saved' && c.name === me.from);
  // the copy from the other machine is the one that follows the game
  return (saves.find((c) => c.source === 'ssh') ?? saves[0])?.id;
}

const RESISTS = ['Fire', 'Cold', 'Lightning', 'Poison', 'Pierce', 'Bleeding', 'Life', 'Aether', 'Chaos', 'Physical'];
const SORTS = {
  score: 'Overall',
  damage: 'All damage',
  own: 'Your damage',
  pets: 'Pet damage',
  health: 'Health',
  oa: 'Offensive Ability',
  da: 'Defensive Ability',
  armor: 'Armor',
  resist: 'Resistances',
  skills: 'Skill points',
  name: 'Name',
  level: 'Level',
  slot: 'Slot',
} as const;
type SortKey = keyof typeof SORTS;
const pct = (after: number, before: number) => (before > 0 ? (after / before - 1) * 100 : after > 0 ? 100 : 0);
const resistSum = (m: Metrics) => RESISTS.reduce((a, t) => a + (m.resist[t] ?? 0), 0);
const TEXT_SORTS: SortKey[] = ['name', 'slot'];
/** "3 Seal → Word of Pain, 1 …": moves between the same two skills added together. */
export function movesText(moves: { fromName: string; toName: string; points: number }[]): string {
  const m = new Map<string, number>();
  for (const x of moves) m.set(`${x.fromName} → ${x.toName}`, (m.get(`${x.fromName} → ${x.toName}`) ?? 0) + x.points);
  return [...m].map(([k, n]) => `${n} ${k}`).join(', ');
}

const slotName = (c: Candidate) => slotLabel(c.item);
function sortValue(c: Candidate, now: Metrics, k: SortKey): number | string {
  switch (k) {
    case 'score':
      return c.score;
    case 'damage':
      return pct(c.after.own + c.after.pets, now.own + now.pets);
    case 'own':
      return c.after.own - now.own;
    case 'pets':
      return c.after.pets - now.pets;
    case 'health':
      return c.after.health - now.health;
    case 'oa':
      return c.after.oa - now.oa;
    case 'da':
      return c.after.da - now.da;
    case 'armor':
      return c.after.armor - now.armor;
    case 'resist':
      return resistSum(c.after) - resistSum(now);
    case 'skills':
      return c.skillPoints.gained - c.skillPoints.lost;
    case 'name':
      return c.item.name;
    case 'level':
      return c.item.level;
    case 'slot':
      return slotName(c);
  }
}

function Change({ after, before, percent }: { after: number; before: number; percent?: boolean }) {
  const d = after - before;
  const p = pct(after, before);
  if (Math.abs(d) < 0.5 && Math.abs(p) < 0.05) return <td className="none">·</td>;
  return (
    <td className={d > 0 ? 'up' : 'down'} title={`${n(before)} → ${n(after)}`}>
      {d > 0 ? '+' : '−'}
      {percent ? `${n(Math.abs(p), 1)}%` : n(Math.abs(d))}
    </td>
  );
}

/** A ring's two ways of being worn, ring 1 first; one way for anything else. */
const waysOf = (c: Candidate): Candidate[] => (c.other ? [c, c.other].sort((a, b) => a.item.slot.localeCompare(b.item.slot)) : [c]);

/** An item of the list opened: beside what it replaces. A ring is shown against either finger, with the other ring in view. */
function Detail({ c, now }: { c: Candidate; now: Metrics }) {
  const ways = waysOf(c);
  const [slot, setSlot] = useState(c.item.slot);
  const way = ways.find((w) => w.item.slot === slot) ?? c;
  const pair = OTHER_RING[way.item.slot];
  return (
    <>
      {ways.length > 1 && (
        <div className="chips" role="group" aria-label="Which ring it takes the place of">
          {ways.map((w) => (
            <button key={w.item.slot} className={w === way ? 'on' : ''} aria-pressed={w === way} onClick={() => setSlot(w.item.slot)}>
              In {slotWords(w.item.slot)}: {w.replaced[0] ? `replaces ${w.replaced[0].name}` : 'empty'}
            </button>
          ))}
        </div>
      )}
      {ways.length > 1 &&
        ways.map((w) => (
          <div className="seendelta" key={w.item.slot}>
            <b>In {slotWords(w.item.slot)}:</b> <Deltas now={now} after={w.after} />
          </div>
        ))}
      <SkillPointsLine points={way.skillPoints} />
      <ItemCompare next={way.item} current={way.replaced} currentTitle={pair ? `Worn in ${slotWords(way.item.slot)} (replaced)` : undefined} beside={pair ? { item: way.beside, title: `Worn in ${slotWords(pair)} (stays on)` } : undefined} />
    </>
  );
}

/** Items lying in the character's bags and stashes, each tried on the build: what would change if it were worn. */
export function FoundItems({ build, chars, charId, onChange, only, title, fixedSource, stamp, onLoaded, forSlot, onWorn, gone }: { build: Build; chars: CharEntry[]; charId?: string; onChange?: (fn: (b: Build) => void) => void; only?: (c: Candidate) => boolean; title?: string; /** Look through this game save, with no choice of another. */ fixedSource?: string; /** Changes when the save has been written again. */ stamp?: number; onLoaded?: (r: Candidates) => void; /** Only items that can go in this slot, each tried there; the list starts open and shows everything. */ forSlot?: Slot; /** Called after Wear. */ onWorn?: () => void; /** Also show what the record saw leave since this time. */ gone?: number }) {
  const saves = chars.filter((c) => c.source !== 'saved');
  const [open, setOpen] = useState(!!only || !!forSlot);
  const [source, setSource] = useState<string | undefined>(() => fixedSource ?? sourceFor(charId, chars));
  const [keep, setKeep] = useState(false);
  const [res, setRes] = useState<Candidates & { source: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { sort, setSort, click } = useSort<SortKey>({ key: 'score', desc: true });
  const [slot, setSlot] = useState('');
  const [where, setWhere] = useState('');
  const [hideWorse, setHideWorse] = useState(!only && !forSlot);
  const [mySkills, setMySkills] = useState(false);
  const [text, setText] = useState('');
  const [rarities, setRarities] = useState<string[]>([]);
  const [mythical, setMythical] = useState(false);
  const [shown, setShown] = useState<string>();
  /** A hidden tab keeps its list but does not ask for a new one until it is opened again. */
  const active = useContext(TabActive);
  const pins = usePins();
  const pinned = (c: Candidate) => pins.has(...c.item.parts.map((p) => p.record));

  useEffect(() => setSource(fixedSource ?? sourceFor(charId, chars)), [charId, chars.length, fixedSource]);
  useEffect(() => {
    if (!open || !source) {
      setRes(undefined);
      return;
    }
    if (!active) return;
    let stale = false;
    setBusy(true);
    // wait for a pause in the changes: every answer tries each item on the build
    const t = setTimeout(() => {
      api
        .candidates(build, source, keep, forSlot, gone)
        .then((r) => !stale && (setRes(r), setError(''), onLoaded?.(r)))
        .catch((e) => !stale && (setRes(undefined), setError((e as Error).message)))
        .finally(() => !stale && setBusy(false));
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [open, source, keep, build, stamp, forSlot, gone, active]);

  const list = useMemo(() => {
    if (!res) return [];
    // every word must be somewhere on the item: its name, its parts and their lines, where it lies
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const hay = (c: Candidate) => [c.item.name, c.item.rarity, c.item.set ?? '', ...c.places, ...c.skillBonuses, ...c.item.parts.flatMap((p) => [p.name, ...p.lines])].join('\n').toLowerCase();
    const kept = res.items.filter((c) => (!words.length || ((h) => words.every((w) => h.includes(w)))(hay(c))) && (!only || only(c)) && rarityOk(c.item, rarities, mythical) && (!slot || slotName(c) === slot) && (!where || c.places.some((p) => p.startsWith(where))) && (!hideWorse || c.verdict !== 'worse') && (!mySkills || c.skillBonuses.length > 0));
    return sortRows(kept, sort, (c, k) => sortValue(c, res.now, k));
  }, [res, sort, slot, where, hideWorse, mySkills, only, text, rarities, mythical]);

  const slots = [...new Set((res?.items ?? []).map(slotName))].sort();
  const key = (c: Candidate) => c.id;
  const wear = (c: Candidate) => {
    onChange?.((b) => {
      for (const [s, ref] of Object.entries(c.equip) as [Slot, Candidate['equip'][Slot]][]) {
        if (ref) b.equipment[s] = ref;
        else delete b.equipment[s];
      }
    });
    onWorn?.();
  };

  return (
    <section className="panel found">
      <h3>
        <button className="link plain" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="caret">{open ? '▾' : '▸'}</span> {title ?? 'Items you own: worn in the game, in your bags and stashes'}
        </button>
        <small>each one tried on this build: what changes if you wear it</small>
      </h3>
      {open && (
        <>
          <div className="controls">
            <input className="search" type="search" placeholder="Filter by name, stat, skill or set…" aria-label="Filter the items by text" value={text} onChange={(e) => setText(e.target.value)} />
            {!fixedSource && (
              <label className="picker">
                <span>From</span>
                <select value={source ?? ''} onChange={(e) => setSource(e.target.value || undefined)}>
                  {!source && <option value="">choose a game save…</option>}
                  {saves.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {c.source === 'ssh' ? ' (remote)' : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
{!forSlot && (
                        <label className="picker">
              <span>Slot</span>
              <select value={slot} onChange={(e) => setSlot(e.target.value)}>
                <option value="">all</option>
                {slots.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </label>
            )}
            <div className="chips" role="group" aria-label="Rarity">
              {RARITIES.map((r) => (
                <button key={r} className={(rarities.includes(r) ? 'on ' : '') + 'rarity-' + r.toLowerCase()} aria-pressed={rarities.includes(r)} onClick={() => setRarities(rarities.includes(r) ? rarities.filter((x) => x !== r) : [...rarities, r])}>
                  {r}
                </button>
              ))}
              <button className={mythical ? 'on' : ''} aria-pressed={mythical} title="Only the Mythical versions of items" onClick={() => setMythical(!mythical)}>
                Mythical
              </button>
            </div>
            <label className="picker">
              <span>Where</span>
              <select value={where} onChange={(e) => setWhere(e.target.value)}>
                <option value="">anywhere</option>
                <option value="Worn">worn in the game</option>
                <option value="Bag">bags</option>
                <option value="Your stash">your stash</option>
                <option value="Shared stash">shared stash</option>
                {gone !== undefined && <option value="Gone">no longer there</option>}
              </select>
            </label>
            <label className="picker">
              <span>Sort by</span>
              <select value={sort?.key ?? 'score'} onChange={(e) => setSort({ key: e.target.value as SortKey, desc: !TEXT_SORTS.includes(e.target.value as SortKey) })}>
                {Object.entries(SORTS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label className="picker">
              <input type="checkbox" checked={hideWorse} onChange={(e) => setHideWorse(e.target.checked)} />
              <span>Hide items that only make things worse</span>
            </label>
            <label className="picker" title="Items with a bonus that reaches a skill this build has points in: to the skill itself, to all skills of its mastery, or to all skills.">
              <input type="checkbox" checked={mySkills} onChange={(e) => setMySkills(e.target.checked)} />
              <span>Only bonuses to skills I have points in</span>
            </label>
            <label className="picker" title="Otherwise each item is tried as it lies, with whatever component and augment it has">
              <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
              <span>Move my component and augment onto it</span>
            </label>
            {busy && <span className="meta">checking…</span>}
          </div>
          {error && <div className="banner bad">{error}</div>}
          {!source && <div className="meta">Choose the game save whose bags and stash to look through.</div>}
          {res && (
            <div className="meta">
              {res.moves && res.moves.length > 0 && <>Your build has points past a cap already; everything here is measured with them moved down your priority list ({movesText(res.moves)}). </>}
              {res.found} items found, {res.wearable} can be worn, {list.length > 200 ? `the first 200 of ${list.length}` : list.length} shown. Damage is the simulator's estimate; your damage is your best attack per second.
            </div>
          )}
          {res && res.items.some(pinned) && (
            <div className="banner wantedbanner">
              ★ Pinned items you have:{' '}
              {res.items.filter(pinned).map((c, i) => (
                <span key={c.id}>
                  {i > 0 && ', '}
                  <b className={'rarity-' + c.item.rarity.toLowerCase()}>{c.item.name}</b> ({c.places.join(', ')})
                </span>
              ))}
            </div>
          )}
          {res && list.length > 0 && (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <SortTh k="name" sort={sort} onSort={click} text>
                      Item
                    </SortTh>
                    <SortTh k="level" sort={sort} onSort={click} title="Level needed to wear it">
                      Level
                    </SortTh>
                    <SortTh k="slot" sort={sort} onSort={click} text>
                      Slot
                    </SortTh>
                    <SortTh k="own" sort={sort} onSort={click} title="Your best attack, per second">
                      Your damage
                    </SortTh>
                    <SortTh k="pets" sort={sort} onSort={click} title="All summoned pets, per second">
                      Pet damage
                    </SortTh>
                    <SortTh k="health" sort={sort} onSort={click}>
                      Health
                    </SortTh>
                    <SortTh k="oa" sort={sort} onSort={click} title="Offensive Ability">
                      OA
                    </SortTh>
                    <SortTh k="da" sort={sort} onSort={click} title="Defensive Ability">
                      DA
                    </SortTh>
                    <SortTh k="armor" sort={sort} onSort={click}>
                      Armor
                    </SortTh>
                    <SortTh k="resist" sort={sort} onSort={click} title="Sorted by the sum of the changes">
                      Resistances
                    </SortTh>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.slice(0, 200).map((c) => {
                    const k = key(c);
                    const res_ = RESISTS.map((t) => ({ t, d: (c.after.resist[t] ?? 0) - (res.now.resist[t] ?? 0), v: c.after.resist[t] ?? 0 })).filter((r) => Math.abs(r.d) > 0.05);
                    return (
                      <Fragment key={k}>
                        <tr className={'cand ' + c.verdict + (pinned(c) ? ' wanted' : '')} onClick={() => setShown(shown === k ? undefined : k)}>
                          <td>
                            {pinned(c) && <span className="verdict pinned" title="You pinned this item, or one of its affixes">★ pinned</span>}
                            <span className={'verdict ' + c.verdict}>{c.verdict}</span>
                            {c.places.every((p) => p.startsWith('Gone')) && <span className="verdict gone">gone</span>}
                            <b className={'rarity-' + c.item.rarity.toLowerCase()}>{c.item.name}</b>
                            {c.tooHigh && <span className="warn"> needs level {c.item.level}</span>}
                            <div className="meta">
                              {c.places.join(', ')}
                              {c.replaces.length > 0 && ` · replaces ${c.replaces.join(' and ')}`}
                            </div>
                            {c.skillBonuses.length > 0 && (
                              <div className="skillbonus">
                                {c.skillBonuses.map((b, i) => (
                                  <Fragment key={`${i}-${b}`}>
                                    {i > 0 && ' · '}
                                    <SkillLine text={b} />
                                  </Fragment>
                                ))}
                              </div>
                            )}
                            {/* only when the item changes what moves: the build's own over-cap points are said once, above the list */}
                            {movesText(c.moves ?? []) !== movesText(res.moves ?? []) && (
                              <div className="points moved" title="Wearing this changes which skills are past their cap. The points that wastes are moved down your priority list, and the numbers here are with them moved.">
                                {c.moves?.length ? `With this on, points moved: ${movesText(c.moves)}` : 'With this on, no points are past a cap'}
                              </div>
                            )}
                            {c.skillPoints.changes.length > 0 && (
                              <div className="points" title={c.skillPoints.changes.map((x) => `${x.name} ${x.from} → ${x.to}`).join('\n')}>
                                Skill points: <span className="up">+{c.skillPoints.gained}</span> <span className="down">−{c.skillPoints.lost}</span>
                              </div>
                            )}
                          </td>
                          <td className={c.tooHigh ? 'down' : ''}>{c.item.level}</td>
                          <td>{slotName(c)}</td>
                          <Change after={c.after.own} before={res.now.own} percent />
                          <Change after={c.after.pets} before={res.now.pets} percent />
                          <Change after={c.after.health} before={res.now.health} />
                          <Change after={c.after.oa} before={res.now.oa} />
                          <Change after={c.after.da} before={res.now.da} />
                          <Change after={c.after.armor} before={res.now.armor} />
                          <td className="resists">
                            {res_.map((r) => (
                              <span key={r.t} className={r.d > 0 ? 'up' : 'down'} title={`${TYPE_LABEL[r.t] ?? r.t} resistance would be ${n(r.v)}%`}>
                                {TYPE_LABEL[r.t] ?? r.t} {r.d > 0 ? '+' : '−'}
                                {n(Math.abs(r.d))}
                              </span>
                            ))}
                          </td>
                          <td>
                            {onChange &&
                              waysOf(c).map((w, i, all) => (
                                <button key={w.item.slot} className="ghost" disabled={busy} title={busy ? 'Checking against the build as it is now…' : all.length > 1 ? (w.replaced[0] ? `It takes the place of ${w.replaced[0].name}` : 'Nothing is worn there') : undefined} onClick={(e) => (e.stopPropagation(), wear(w))}>
                                  {all.length > 1 ? `Wear in ${slotWords(w.item.slot)}` : 'Wear'}
                                </button>
                              ))}
                          </td>
                        </tr>
                        {shown === k && (
                          <tr className="canddetail">
                            <td colSpan={11}>
                              <Detail c={c} now={res.now} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {res && list.length === 0 && !busy && <div className="meta">{only ? 'Nothing new yet.' : forSlot ? 'Nothing you own goes in this slot with these filters.' : 'Nothing to show with these filters.'}</div>}
        </>
      )}
    </section>
  );
}
