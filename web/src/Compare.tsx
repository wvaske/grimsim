import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { SimResult } from '../../src/core/engine/sim.ts';
import type { Build } from '../../src/core/engine/types.ts';
import { api, settled, type CharEntry, type CharacterResponse } from './api.ts';
import { movesText } from './FoundItems.tsx';
import { AutoSaver, withSuffix } from './autosave.ts';
import { Equipment, Skills } from './App.tsx';
import { SkillTree } from './SkillTree.tsx';
import { Devotions } from './Devotions.tsx';
import { textRows, type Stars } from './comparesections.ts';
import type { BossFight } from '../../src/core/engine/boss.ts';
import { BossPicker } from './Boss.tsx';

interface Row {
  group: string;
  label: string;
  value: number;
  unit: string;
}

/** One column against the chosen boss, as comparable numbers. */
function bossRows(f: BossFight): Row[] {
  const group = `Against ${f.boss.name}`;
  const out: Row[] = [];
  const row = (label: string, value: number | undefined, unit = '') => value !== undefined && Number.isFinite(value) && out.push({ group, label, value, unit });
  const d = f.dps;
  row('Boss level', f.boss.level);
  row('Damage per second to it, everyone (constant reductions)', d.toBoss.always);
  row('Damage per second to it, everyone (everything on)', d.toBoss.all);
  row('Damage per second to it, your own best attack', d.you?.always ?? 0);
  row('Damage per second to it, all pets', d.pets.reduce((a, p) => a + p.always, 0));
  row('Seconds its health lasts (constant reductions)', d.killSeconds?.always);
  row('Seconds its health lasts (everything on)', d.killSeconds?.all);
  f.targets.forEach((t, i) => {
    const who = t.kind === 'you' ? 'you' : t.name;
    row(`It deals per second to ${who} (constant reductions)`, d.fromBoss[i].always);
    row(`It deals per second to ${who} (everything on)`, d.fromBoss[i].all);
    row(`Seconds ${t.kind === 'you' ? 'your' : `one ${t.name}'s`} health lasts (everything on)`, d.fromBoss[i].seconds?.all);
  });
  for (const p of d.pets) row(`Damage per second to it, ${p.name}`, p.always);
  for (const r of f.onBoss) row(`Its ${r.label} resistance left (constant reductions)`, r.always, '%');
  for (const r of f.onYou) row(`Your ${r.label} resistance under it (everything on)`, r.all, '%');
  return out;
}

/** Flatten a simulation into comparable numbers. */
function rows(sim: SimResult): Row[] {
  const out: Row[] = [];
  out.push({ group: 'Damage', label: 'All pets, per second (estimate)', value: sim.petSummary.total, unit: '' });
  out.push({ group: 'Damage', label: 'All pets, attacks per second', value: sim.petSummary.attacksPerSecond, unit: '' });
  for (const a of sim.attacks) {
    out.push({ group: 'Damage', label: `${a.name}, one hit`, value: a.total, unit: '' });
    if (a.dps !== undefined) out.push({ group: 'Damage', label: `${a.name}, per second${a.ceiling ? ' (at most)' : ''}`, value: a.dps, unit: '' });
  }
  for (const sec of sim.sheet) for (const s of sec.stats) out.push({ group: sec.title, label: s.label, value: s.value, unit: s.unit });
  for (const r of sim.resistances) {
    out.push({ group: 'Resistances', label: r.label, value: r.effective, unit: '%' });
    out.push({ group: 'Resistances', label: `${r.label} (before the cap)`, value: r.total, unit: '%' });
  }
  for (const s of sim.damageBonuses) out.push({ group: 'Damage bonuses', label: s.label, value: s.value, unit: s.unit });
  for (const s of sim.petBonuses) out.push({ group: 'Bonuses to all pets', label: s.label, value: s.value, unit: s.unit });
  for (const p of sim.pets) {
    const group = `Pet: ${p.skillName}`;
    out.push({ group, label: 'Summon limit', value: p.count, unit: '' });
    out.push({ group, label: 'Level', value: p.level, unit: '' });
    out.push({ group, label: 'Damage per second, each (estimate)', value: p.variants.reduce((a, v) => a + v.dpsEstimate * v.share, 0), unit: '' });
    for (const s of p.variants[0]?.stats ?? []) out.push({ group, label: s.label, value: s.value, unit: s.unit });
    for (const r of p.variants[0]?.resistances ?? []) out.push({ group, label: `${r.label} resistance`, value: r.value, unit: '%' });
  }
  // two pets or stats can share a name; number the repeats so every row has its own key
  const seen = new Map<string, number>();
  for (const r of out) {
    const k = r.group + '\u0000' + r.label;
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    if (n > 1) r.label = `${r.label} (${n})`;
  }
  return out;
}

const show = (v: number | undefined, unit: string) => (v === undefined ? '—' : (Math.abs(v) >= 100 ? Math.round(v).toLocaleString() : (Math.round(v * 10) / 10).toLocaleString()) + (unit === '%' ? '%' : ''));
const HEADLINE: [string, string][] = [
  ['Weapon attack, per second', 'Weapon attack / s'],
  ['All pets, per second (estimate)', 'All pets / s'],
  ['Health', 'Health'],
  ['Offensive Ability', 'Offensive Ability'],
  ['Defensive Ability', 'Defensive Ability'],
];
const MAIN_RESISTS = ['Fire', 'Cold', 'Lightning', 'Poison', 'Pierce', 'Bleeding', 'Life', 'Aether', 'Chaos'];
const EDIT_TABS = ['Equipment', 'Skills', 'Devotions'] as const;

/** A column keeps its key while the build behind it changes id (a game save becomes a saved build on its first change). */
interface Col {
  key: string;
  id: string;
}
let nextKey = 0;
const col = (id: string): Col => ({ key: `c${nextKey++}`, id });

/**
 * Any number of characters and saved builds side by side. The first column is the one the others
 * are measured against. A column can be duplicated and edited in place; changes save themselves.
 */
export function Compare({ chars, currentId, onCharsChanged, flushRef }: { chars: CharEntry[]; currentId?: string; onCharsChanged: () => void; flushRef: MutableRefObject<(() => Promise<boolean>) | undefined> }) {
  const [cols, setColsState] = useState<Col[]>();
  const [data, setData] = useState<Record<string, CharacterResponse>>({});
  const [editing, setEditing] = useState<string>();
  const [editTab, setEditTab] = useState<(typeof EDIT_TABS)[number]>('Equipment');
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [stars, setStars] = useState<Stars[]>([]);
  useEffect(() => {
    let gone = false;
    api
      .devotions()
      .then((l) => !gone && setStars(l.constellations))
      // without the constellations the devotions section is left out; the rest of the comparison stands
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [boss, setBoss] = useState<{ record: string; level?: number }>({ record: '' });
  /** Each column against the chosen boss, with the build it was worked out from. */
  const [fights, setFights] = useState<Record<string, { build: Build; of: string; fight: BossFight }>>({});
  const colsRef = useRef<Col[]>([]);
  const savers = useRef(new Map<string, AutoSaver>());
  /** Latest build per column, ahead of `data` while its simulation runs. */
  const builds = useRef(new Map<string, Build>());
  const seq = useRef(new Map<string, number>());
  const loading = useRef(new Set<string>());
  const charsRef = useRef(chars);
  charsRef.current = chars;

  const setCols = (next: Col[]) => {
    colsRef.current = next;
    setColsState(next);
    api.setCompareColumns(next.map((c) => c.id)).catch((e) => setError((e as Error).message));
  };

  useEffect(() => {
    let stale = false;
    api
      .compareColumns()
      .then((r) => {
        if (stale) return;
        const known = new Set(chars.map((c) => c.id));
        let ids = [...new Set(r.columns)].filter((id) => known.has(id));
        if (!ids.length && currentId) ids = [currentId];
        const next = ids.map(col);
        colsRef.current = next;
        setColsState(next);
      })
      .catch((e) => !stale && setError((e as Error).message));
    flushRef.current = async () => (await Promise.all([...savers.current.values()].map((s) => s.flush()))).every(Boolean);
    return () => {
      stale = true;
      // anything still waiting is written; the tab is going away
      for (const s of savers.current.values()) void s.flush();
      flushRef.current = undefined;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    for (const c of cols ?? []) {
      if (data[c.key] || loading.current.has(c.key)) continue;
      loading.current.add(c.key);
      api
        .character(c.id)
        .then((d) => {
          builds.current.set(c.key, d.build);
          setData((cur) => ({ ...cur, [c.key]: d }));
        })
        .catch((e) => {
          setError(`${c.id}: ${(e as Error).message}`);
          setCols(colsRef.current.filter((x) => x.key !== c.key));
        })
        .finally(() => loading.current.delete(c.key));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cols]);

  const entry = (id: string) => charsRef.current.find((c) => c.id === id);
  const saverOf = (key: string): AutoSaver => {
    let s = savers.current.get(key);
    if (!s) {
      const id = colsRef.current.find((c) => c.key === key)!.id;
      s = new AutoSaver(
        { id, name: builds.current.get(key)?.name ?? '', from: entry(id)?.from },
        {
          onFork: (t) => {
            setCols(colsRef.current.map((c) => (c.key === key ? { ...c, id: t.id } : c)));
            setData((cur) => (cur[key] ? { ...cur, [key]: { ...cur[key], build: { ...cur[key].build, name: t.name }, sim: { ...cur[key].sim, name: t.name }, moved: cur[key].moved && { ...cur[key].moved!, sim: { ...cur[key].moved!.sim, name: t.name } } } } : cur));
            setNote(`Changes to the game save are kept as the saved build "${t.name}".`);
            onCharsChanged();
          },
          onSaved: () => undefined,
          onError: (e) => setError(`Could not save: ${e.message}`),
        },
      );
      savers.current.set(key, s);
    }
    return s;
  };

  const change = (key: string, fn: (b: Build) => void) => {
    const base = builds.current.get(key);
    if (!base) return;
    const build = structuredClone(base);
    fn(build);
    builds.current.set(key, build);
    const mine = (seq.current.get(key) ?? 0) + 1;
    seq.current.set(key, mine);
    saverOf(key).queue(build);
    api
      .simulateMoved(build)
      .then(({ sim, moved }) => {
        if (seq.current.get(key) !== mine) return;
        setData((cur) => (cur[key] ? { ...cur, [key]: { ...cur[key], build: { ...build, name: cur[key].build.name }, sim: { ...sim, name: cur[key].build.name }, moved: moved && { ...moved, sim: { ...moved.sim, name: cur[key].build.name } } } } : cur));
      })
      .catch((e) => setError((e as Error).message));
  };

  const forget = (key: string) => {
    void savers.current.get(key)?.flush();
    savers.current.delete(key);
    builds.current.delete(key);
    seq.current.delete(key);
    setData(({ [key]: _gone, ...rest }) => rest);
  };
  /** The server remembers at most this many columns. */
  const full = (cols?.length ?? 0) >= 24;
  const add = (id: string) => cols && !full && setCols([...cols, col(id)]);
  const remove = (key: string) => {
    if (!cols) return;
    if (editing === key) setEditing(undefined);
    forget(key);
    setCols(cols.filter((c) => c.key !== key));
  };
  const makeFirst = (key: string) => cols && setCols([cols.find((c) => c.key === key)!, ...cols.filter((c) => c.key !== key)]);
  const duplicate = async (c: Col) => {
    const d = data[c.key];
    if (!d || !builds.current.get(c.key) || !cols || full) return;
    try {
      // write this column first, so its own id and name are settled
      if ((await savers.current.get(c.key)?.flush()) === false) return;
      // the build as it is now, which can be ahead of the numbers on screen
      const build = builds.current.get(c.key);
      const now = colsRef.current.find((x) => x.key === c.key);
      if (!build || !now) return;
      const e = entry(now.id);
      const r = await api.saveBuild(withSuffix(d.build.name, ' copy'), build, e?.source === 'saved' ? e.from : (e?.name ?? d.build.name), undefined, true);
      const named = { ...build, name: r.name };
      const { sim, moved } = await api.simulateMoved(named);
      const copy = col(r.id);
      builds.current.set(copy.key, named);
      setData((cur) => ({ ...cur, [copy.key]: { ...d, build: named, sim, moved } }));
      const at = colsRef.current.findIndex((x) => x.key === c.key);
      setCols([...colsRef.current.slice(0, at + 1), copy, ...colsRef.current.slice(at + 1)]);
      setEditing(copy.key);
      onCharsChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const ready = (cols ?? []).filter((c) => data[c.key]);
  const bossOf = `${boss.record}@${boss.level ?? ''}`;
  useEffect(() => {
    if (!boss.record) return;
    let stale = false;
    for (const c of colsRef.current) {
      const build = data[c.key]?.build;
      if (!build || (fights[c.key]?.build === build && fights[c.key]?.of === bossOf)) continue;
      api
        .boss(build, boss.record, boss.level ?? build.level)
        .then((fight) => {
          if (stale) return;
          setError('');
          setFights((cur) => ({ ...cur, [c.key]: { build, of: bossOf, fight } }));
        })
        .catch((e) => !stale && setError((e as Error).message));
    }
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, cols, bossOf]);
  const table = useMemo(() => {
    const key = (r: Row) => r.group + '\u0000' + r.label;
    const order: { k: string; group: string; label: string; unit: string }[] = [];
    const seen = new Set<string>();
    const per = ready.map((c) => {
      const m = new Map<string, number>();
      const f = boss.record && fights[c.key]?.of === bossOf && fights[c.key]?.build === data[c.key].build ? fights[c.key].fight : undefined;
      for (const r of [...(f ? bossRows(f) : []), ...rows(settled(data[c.key]))]) {
        m.set(key(r), r.value);
        if (!seen.has(key(r))) {
          seen.add(key(r));
          order.push({ k: key(r), group: r.group, label: r.label, unit: r.unit });
        }
      }
      return m;
    });
    const out = order.map((o) => ({ ...o, values: per.map((m) => m.get(o.k)) }));
    if (!onlyDiff || ready.length < 2) return out;
    return out.filter((r) => r.values.some((v) => v === undefined || r.values[0] === undefined || Math.abs(v - r.values[0]) > 0.05));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, cols, onlyDiff, fights, bossOf]);

  const words = useMemo(
    () => {
      const all = textRows(ready.map((c) => ({ sim: data[c.key].sim, build: data[c.key].build })), stars);
      return onlyDiff && ready.length > 1 ? all.filter((r) => r.differs) : all;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, cols, onlyDiff, stars],
  );
  if (!cols) return <section className="panel compare">{error ? <div className="banner bad">{error}</div> : <div className="meta">Loading…</div>}</section>;
  const groups = [...new Set(table.map((r) => r.group))];
  const inUse = new Set(cols.map((c) => c.id));
  const free = chars.filter((c) => !inUse.has(c.id));
  const ed = editing ? data[editing] : undefined;
  // the edited column's main numbers against the first column, kept in view while its long editor is open
  const headline: { label: string; value: number; unit: string; delta: number }[] = [];
  if (ed && editing) {
    const mine = new Map(rows(settled(ed)).map((r) => [r.label, r]));
    const first = cols[0].key !== editing && data[cols[0].key] ? new Map(rows(settled(data[cols[0].key])).map((r) => [r.label, r.value])) : undefined;
    for (const [label, short] of HEADLINE) {
      const r = mine.get(label);
      if (r) headline.push({ label: short, value: r.value, unit: r.unit, delta: first?.has(label) ? r.value - first.get(label)! : 0 });
    }
    const low = settled(ed).resistances.filter((r) => MAIN_RESISTS.includes(r.type)).sort((a, b) => a.effective - b.effective)[0];
    if (low) headline.push({ label: `Lowest: ${low.label}`, value: low.effective, unit: '%', delta: 0 });
  }
  return (
    <section className="panel compare">
      <div className="controls">
        <label className="picker">
          <span>Add a column</span>
          <select value="" disabled={full} onChange={(e) => e.target.value && add(e.target.value)}>
            <option value="">choose a character or saved build…</option>
            {free.some((c) => c.source === 'saved') && (
              <optgroup label="Saved builds">
                {free
                  .filter((c) => c.source === 'saved')
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {c.level} {c.className}
                    </option>
                  ))}
              </optgroup>
            )}
            <optgroup label="Game saves">
              {free
                .filter((c) => c.source !== 'saved' && c.source !== 'shared')
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {c.level} {c.className}
                    {c.source === 'ssh' ? ' (remote)' : ''}
                  </option>
                ))}
            </optgroup>
            {free.some((c) => c.source === 'shared') && (
              <optgroup label="Shared with me">
                {free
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
        <label className="picker">
          <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />
          <span>Only show differences</span>
        </label>
        <span className="meta">Differences are against the first column. Changes save as you make them; a game save is never changed, its first change makes a saved build.</span>
      </div>
      {error && <div className="banner bad">{error}</div>}
      {note && <div className="banner">{note}</div>}
      {cols.length === 0 && <div className="meta">Add a character to start.</div>}
      {ed && editing && (
        <div className="editor">
          <div className="title">
            <h3>Editing {ed.sim.name}</h3>
            <nav>
              {EDIT_TABS.map((t) => (
                <button key={t} className={t === editTab ? 'on' : ''} onClick={() => setEditTab(t)}>
                  {t}
                </button>
              ))}
            </nav>
            <button className="ghost" onClick={() => setEditing(undefined)}>
              Done
            </button>
          </div>
          {headline.length > 0 && (
            <div className="headline">
              {headline.map((h) => (
                <span key={h.label}>
                  {h.label} <b>{show(h.value, h.unit)}</b>
                  {Math.abs(h.delta) > 0.05 && <i className={h.delta > 0 ? 'up' : 'down'}>{(h.delta > 0 ? '+' : '−') + show(Math.abs(h.delta), h.unit)}</i>}
                </span>
              ))}
              <span className="meta">against {data[cols[0].key]?.sim.name}</span>
            </div>
          )}
          {editTab === 'Equipment' && <Equipment sim={ed.sim} build={ed.build} onChange={(fn) => change(editing, fn)} chars={chars} charId={cols.find((c) => c.key === editing)?.id} />}
          {editTab === 'Skills' && (
            <>
              <SkillTree build={ed.build} sim={ed.sim} onChange={(fn) => change(editing, fn)} />
              <Skills sim={ed.sim} onToggle={(rec, on) => change(editing, (b) => void (b.toggles[rec] = on))} />
            </>
          )}
          {editTab === 'Devotions' && <Devotions build={ed.build} sim={ed.sim} onChange={(fn) => change(editing, fn)} />}
        </div>
      )}
      {cols.length > 0 && (
        <details className="boss compareboss" open={!!boss.record}>
          <summary>Against a boss{boss.record ? '' : ': choose one to add its section to the comparison'}</summary>
          <BossPicker keys="grimsim.compare.boss" onChange={(record, level) => setBoss({ record, level })} />
          <div className="meta">
            Each column is taken against the boss alone: damage per second after resistances, each target as the only one hit. An empty level takes each column's own level. Armor, blocking, dodging, hit chance, critical hits and
            healing are not counted.
          </div>
        </details>
      )}
      {cols.length > 0 && (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Stat</th>
                {cols.map((c, i) => {
                  const d = data[c.key];
                  const e = entry(c.id);
                  return (
                    <th key={c.key} className={editing === c.key ? 'editing' : ''}>
                      <div className="colname">{d?.sim.name ?? '…'}</div>
                      <div className="colmeta">
                        {i === 0 ? 'baseline · ' : ''}
                        {c.id.startsWith('saved:') ? `saved build${e?.from ? ` of ${e.from}` : ''}` : c.id.startsWith('shared:') ? `shared by ${e?.owner ?? 'another player'}` : `game save${c.id.startsWith('ssh:') ? ' (remote)' : ''}`}
                      </div>
                      {d?.moved && (
                        <div className="colmeta moved" title="Gear pushes these skills past their cap. The numbers in this column are with the wasted points moved down the build's skill priority list; the skills listed below are the points as they are set.">
                          points moved: {movesText(d.moved.moves)}
                          {d.moved.left > 0 && `; ${d.moved.left} still past a cap`}
                        </div>
                      )}
                      <div className="colactions">
                        <button className="link" disabled={!d} onClick={() => setEditing(editing === c.key ? undefined : c.key)}>
                          {editing === c.key ? 'Done' : 'Edit'}
                        </button>
                        <button className="link" disabled={!d || full} onClick={() => void duplicate(c)}>
                          Duplicate
                        </button>
                        {i > 0 && (
                          <button className="link" onClick={() => makeFirst(c.key)}>
                            Baseline
                          </button>
                        )}
                        <button className="link" aria-label={`Remove ${d?.sim.name ?? 'column'} from the comparison`} onClick={() => remove(c.key)}>
                          Remove
                        </button>
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {ready.length === cols.length &&
                groups.map((g) => [
                  <tr className="group" key={g}>
                    <td colSpan={cols.length + 1}>{g}</td>
                  </tr>,
                  ...table
                    .filter((r) => r.group === g)
                    .map((r) => (
                      <tr key={r.k}>
                        <td>{r.label}</td>
                        {r.values.map((v, i) => {
                          const base = r.values[0];
                          const d = i === 0 || v === undefined || base === undefined ? 0 : v - base;
                          return (
                            <td key={cols[i].key}>
                              {show(v, r.unit)}
                              {Math.abs(d) > 0.05 && <span className={'delta ' + (d > 0 ? 'up' : 'down')}>{(d > 0 ? '+' : '−') + show(Math.abs(d), r.unit)}</span>}
                            </td>
                          );
                        })}
                      </tr>
                    )),
                ])}
              {ready.length === cols.length &&
                (['Equipment', 'Skills', 'Devotions'] as const).map((g) => {
                  const mine = words.filter((r) => r.group === g);
                  if (!mine.length) return null;
                  return [
                    <tr className="group" key={g}>
                      <td colSpan={cols.length + 1}>{g}</td>
                    </tr>,
                    ...mine.flatMap((r, ri) => [
                      r.sub && r.sub !== mine[ri - 1]?.sub ? (
                        <tr className="subgroup" key={`${g}-sub-${r.sub}`}>
                          <td colSpan={cols.length + 1}>{r.sub}</td>
                        </tr>
                      ) : null,
                      <tr className="words" key={`${g}-${ri}`}>
                        <td>{r.label}</td>
                        {r.cells.map((c, i) => {
                          const base = r.cells[0];
                          const changed = i > 0 && (c.text !== base.text || (c.small ?? '') !== (base.small ?? ''));
                          return (
                            <td key={cols[i].key} className={changed ? 'changed' : ''}>
                              {c.text || '—'}
                              {c.small && <span className="small">{c.small}</span>}
                            </td>
                          );
                        })}
                      </tr>,
                    ]),
                  ];
                })}
            </tbody>
          </table>
          {ready.length === cols.length && table.length === 0 && words.length === 0 && <div className="meta">{cols.length < 2 ? 'Add or duplicate a column to compare.' : 'No differences.'}</div>}
        </div>
      )}
    </section>
  );
}
