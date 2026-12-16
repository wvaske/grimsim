import { Fragment, useEffect, useMemo, useState } from 'react';
import type { Candidate, Candidates, Metrics } from '../../src/core/candidates.ts';
import type { Build, Slot } from '../../src/core/engine/types.ts';
import { api, type CharEntry } from './api.ts';
import { n, TYPE_LABEL } from './App.tsx';
import { ItemCompare, SkillPointsLine } from './ItemCompare.tsx';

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
} as const;
type SortKey = keyof typeof SORTS;
const pct = (after: number, before: number) => (before > 0 ? (after / before - 1) * 100 : after > 0 ? 100 : 0);
const resistSum = (m: Metrics) => RESISTS.reduce((a, t) => a + (m.resist[t] ?? 0), 0);
const sortValue = (c: Candidate, now: Metrics, k: SortKey) =>
  k === 'score' ? c.score : k === 'damage' ? pct(c.after.own + c.after.pets, now.own + now.pets) : k === 'own' ? c.after.own - now.own : k === 'pets' ? c.after.pets - now.pets : k === 'health' ? c.after.health - now.health : k === 'oa' ? c.after.oa - now.oa : k === 'da' ? c.after.da - now.da : k === 'armor' ? c.after.armor - now.armor : k === 'skills' ? c.skillPoints.gained - c.skillPoints.lost : resistSum(c.after) - resistSum(now);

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

/** Items lying in the character's bags and stashes, each tried on the build: what would change if it were worn. */
export function FoundItems({ build, chars, charId, onChange, only, title, fixedSource, stamp, onLoaded, forSlot, onWorn }: { build: Build; chars: CharEntry[]; charId?: string; onChange?: (fn: (b: Build) => void) => void; only?: (c: Candidate) => boolean; title?: string; /** Look through this game save, with no choice of another. */ fixedSource?: string; /** Changes when the save has been written again. */ stamp?: number; onLoaded?: (r: Candidates) => void; /** Only items that can go in this slot, each tried there; the list starts open and shows everything. */ forSlot?: Slot; /** Called after Wear. */ onWorn?: () => void }) {
  const saves = chars.filter((c) => c.source !== 'saved');
  const [open, setOpen] = useState(!!only || !!forSlot);
  const [source, setSource] = useState<string | undefined>(() => fixedSource ?? sourceFor(charId, chars));
  const [keep, setKeep] = useState(false);
  const [res, setRes] = useState<Candidates & { source: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sort, setSort] = useState<SortKey>('score');
  const [slot, setSlot] = useState('');
  const [where, setWhere] = useState('');
  const [hideWorse, setHideWorse] = useState(!only && !forSlot);
  const [mySkills, setMySkills] = useState(false);
  const [text, setText] = useState('');
  const [shown, setShown] = useState<string>();

  useEffect(() => setSource(fixedSource ?? sourceFor(charId, chars)), [charId, chars.length, fixedSource]);
  useEffect(() => {
    if (!open || !source) {
      setRes(undefined);
      return;
    }
    let stale = false;
    setBusy(true);
    // wait for a pause in the changes: every answer tries each item on the build
    const t = setTimeout(() => {
      api
        .candidates(build, source, keep, forSlot)
        .then((r) => !stale && (setRes(r), setError(''), onLoaded?.(r)))
        .catch((e) => !stale && (setRes(undefined), setError((e as Error).message)))
        .finally(() => !stale && setBusy(false));
    }, 300);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [open, source, keep, build, stamp, forSlot]);

  const list = useMemo(() => {
    if (!res) return [];
    // every word must be somewhere on the item: its name, its parts and their lines, where it lies
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const hay = (c: Candidate) => [c.item.name, c.item.rarity, c.item.set ?? '', ...c.places, ...c.skillBonuses, ...c.item.parts.flatMap((p) => [p.name, ...p.lines])].join('\n').toLowerCase();
    return res.items
      .filter((c) => (!words.length || ((h) => words.every((w) => h.includes(w)))(hay(c))) && (!only || only(c)) && (!slot || c.item.slot.replace(/\d$/, '') === slot) && (!where || c.places.some((p) => p.startsWith(where))) && (!hideWorse || c.verdict !== 'worse') && (!mySkills || c.skillBonuses.length > 0))
      .sort((a, b) => sortValue(b, res.now, sort) - sortValue(a, res.now, sort));
  }, [res, sort, slot, where, hideWorse, mySkills, only, text]);

  const slots = [...new Set((res?.items ?? []).map((c) => c.item.slot.replace(/\d$/, '')))].sort();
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
            <label className="picker">
              <span>Where</span>
              <select value={where} onChange={(e) => setWhere(e.target.value)}>
                <option value="">anywhere</option>
                <option value="Worn">worn in the game</option>
                <option value="Bag">bags</option>
                <option value="Your stash">your stash</option>
                <option value="Shared stash">shared stash</option>
              </select>
            </label>
            <label className="picker">
              <span>Sort by</span>
              <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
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
              {res.found} items found, {res.wearable} can be worn, {list.length > 200 ? `the first 200 of ${list.length}` : list.length} shown. Damage is the simulator's estimate; your damage is your best attack per second.
            </div>
          )}
          {res && list.length > 0 && (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th>Slot</th>
                    <th title="Your best attack, per second">Your damage</th>
                    <th title="All summoned pets, per second">Pet damage</th>
                    <th>Health</th>
                    <th title="Offensive Ability">OA</th>
                    <th title="Defensive Ability">DA</th>
                    <th>Armor</th>
                    <th>Resistances</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.slice(0, 200).map((c) => {
                    const k = key(c);
                    const res_ = RESISTS.map((t) => ({ t, d: (c.after.resist[t] ?? 0) - (res.now.resist[t] ?? 0), v: c.after.resist[t] ?? 0 })).filter((r) => Math.abs(r.d) > 0.05);
                    return (
                      <Fragment key={k}>
                        <tr className={'cand ' + c.verdict} onClick={() => setShown(shown === k ? undefined : k)}>
                          <td>
                            <span className={'verdict ' + c.verdict}>{c.verdict}</span>
                            <b className={'rarity-' + c.item.rarity.toLowerCase()}>{c.item.name}</b>
                            {c.tooHigh && <span className="warn"> needs level {c.item.level}</span>}
                            <div className="meta">
                              {c.places.join(', ')}
                              {c.replaces.length > 0 && ` · replaces ${c.replaces.join(' and ')}`}
                            </div>
                            {c.skillBonuses.length > 0 && <div className="skillbonus">{c.skillBonuses.join(' · ')}</div>}
                            {c.skillPoints.changes.length > 0 && (
                              <div className="points" title={c.skillPoints.changes.map((x) => `${x.name} ${x.from} → ${x.to}`).join('\n')}>
                                Skill points: <span className="up">+{c.skillPoints.gained}</span> <span className="down">−{c.skillPoints.lost}</span>
                              </div>
                            )}
                          </td>
                          <td>{c.item.slot.replace(/\d$/, '')}</td>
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
                            {onChange && (
                              <button className="ghost" disabled={busy} title={busy ? 'Checking against the build as it is now…' : undefined} onClick={(e) => (e.stopPropagation(), wear(c))}>
                                Wear
                              </button>
                            )}
                          </td>
                        </tr>
                        {shown === k && (
                          <tr className="canddetail">
                            <td colSpan={10}>
                              <SkillPointsLine points={c.skillPoints} />
                              <ItemCompare next={c.item} current={c.replaced} />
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
