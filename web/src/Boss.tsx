import { Fragment, useEffect, useMemo, useState } from 'react';
import type { Both, BossAttack, BossFight, BossOption, BossSource, FightTarget, ResistFight } from '../../src/core/engine/boss.ts';
import type { SimResult } from '../../src/core/engine/sim.ts';
import type { Build } from '../../src/core/engine/types.ts';
import { api } from './api.ts';
import { n, typeClass } from './App.tsx';
import { useKept } from './kept.ts';

const KINDS: [string, string][] = [
  ['SuperBoss', 'Nemeses and super bosses'],
  ['Boss', 'Bosses'],
  ['Quest', 'Quest creatures'],
  ['Hero', 'Heroes'],
];
const pct = (x: number) => `${n(x * 100)}%`;
const KIND_WORD = { stack: '% resistance', percent: '% reduced', flat: ' reduced' } as const;

function Badge({ always }: { always: boolean }) {
  return <span className={'when ' + (always ? 'always' : 'timed')}>{always ? 'constant' : 'timed'}</span>;
}

function Row({ r, capped }: { r: ResistFight; capped: boolean }) {
  const [open, setOpen] = useState(false);
  const moved = r.all !== r.always;
  return (
    <Fragment>
      <tr className="clickable" onClick={() => setOpen(!open)}>
        <td className={typeClass(r.type)}>
          <span className="caret">{open ? '▾' : '▸'}</span> {r.label}
        </td>
        <td>
          {n(r.base)}%{capped && r.cap !== undefined && r.base > r.cap ? <small className="dim"> (cap {n(r.cap)}%)</small> : ''}
        </td>
        <td>
          <b>{n(r.always)}%</b>
        </td>
        <td>{pct(r.takenAlways)}</td>
        <td className={moved ? 'worse' : 'dim'}>
          <b>{n(r.all)}%</b>
        </td>
        <td className={moved ? 'worse' : 'dim'}>{pct(r.takenAll)}</td>
        <td className="dim">{r.parts.length}</td>
      </tr>
      {open && (
        <tr className="detail">
          <td colSpan={7}>
            {r.parts.map((p, i) => (
              <div key={i} className={'line' + (p.counted.all ? '' : ' outdone')}>
                <Badge always={p.always} /> <b>{p.kind === 'stack' ? `−${n(p.value)}` : n(p.value)}{KIND_WORD[p.kind]}</b> from {p.owner === 'You' ? p.name : `${p.name} (${p.owner})`} <span className="dim">· {p.when}</span>
                {!p.counted.all && <span className="dim"> · not counted: {p.kind === 'stack' ? 'the same skill is already on' : 'a higher one of its kind is on'}</span>}
              </div>
            ))}
            {!r.parts.length && <div className="meta">Nothing lowers this resistance.</div>}
          </td>
        </tr>
      )}
    </Fragment>
  );
}

function Table({ rows, whose, capped }: { rows: ResistFight[]; whose: string; capped: boolean }) {
  return (
    <table className="sortable bossres">
      <thead>
        <tr>
          <th className="text">Resistance</th>
          <th title={capped ? 'Before the cap: what is over the cap is taken off first' : undefined}>{whose}</th>
          <th title="With only the reductions that can be on for the whole fight">Constant only</th>
          <th title="How much of a hit of this type gets through, with the constant reductions">Damage through</th>
          <th title="With every reduction on at the same moment, timed ones included">Everything on</th>
          <th title="How much of a hit of this type gets through at that moment">Damage through</th>
          <th>Sources</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <Row key={r.type} r={r} capped={capped} />
        ))}
      </tbody>
    </table>
  );
}

function Sources({ list, empty }: { list: BossSource[]; empty: string }) {
  if (!list.length) return <div className="meta">{empty}</div>;
  return (
    <>
      {[true, false].map((always) => {
        const part = list.filter((s) => s.always === always);
        return part.length ? (
          <div key={String(always)} className="whengroup">
            <h4>
              <Badge always={always} /> {always ? 'Can be on the whole fight' : 'Timed: on for part of the fight'}
            </h4>
            {part.map((s, i) => (
              <div key={i} className="bosssource">
                <b>{s.name}</b>
                {s.owner !== 'You' && <span className="dim"> · {s.owner}</span>}
                <span className="dim"> · {s.when}</span>
                {s.effects.map((e, j) => (
                  <div key={j} className={'line sub' + (e.reduction ? ' rr' : '')}>
                    {e.text}
                  </div>
                ))}
              </div>
            ))}
          </div>
        ) : null;
      })}
    </>
  );
}

/** Search and choose a boss and its level. What is chosen is kept under `keys`. */
export function BossPicker({ keys, defaultLevel, onChange }: { keys: string; defaultLevel?: number; onChange: (record: string, level: number | undefined) => void }) {
  const [list, setList] = useState<BossOption[]>([]);
  const [text, setText] = useKept(`${keys}.text`, '', (v) => typeof v === 'string');
  const [kinds, setKinds] = useKept<string[]>(`${keys}.kinds`, ['SuperBoss', 'Boss'], Array.isArray);
  const [record, setRecord] = useKept(`${keys}.record`, '', (v) => typeof v === 'string');
  const [level, setLevel] = useKept(`${keys}.level`, '', (v) => typeof v === 'string');
  const [error, setError] = useState('');
  useEffect(() => {
    api.bosses().then(setList).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => {
    onChange(record, Number(level) || undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record, level]);
  const found = useMemo(() => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    return list.filter((b) => (!kinds.length || kinds.includes(b.kind)) && words.every((w) => `${b.name} ${b.note}`.toLowerCase().includes(w)));
  }, [list, text, kinds]);
  return (
    <>
        <div className="bosspick">
          <input className="search" type="search" placeholder="Name of a boss, nemesis or hero…" aria-label="Find a boss" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="chips">
            {KINDS.map(([k, label]) => (
              <button key={k} className={kinds.includes(k) ? 'on' : ''} aria-pressed={kinds.includes(k)} onClick={() => setKinds(kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k])}>
                {label.toLowerCase()}
              </button>
            ))}
          </div>
          <label className="picker" title="The game sets a boss's level from the area and your own level. Empty takes your character's level.">
            <span>Boss level</span>
            <input inputMode="numeric" placeholder={defaultLevel ? String(defaultLevel) : "its own"} aria-label="Boss level" value={level} onChange={(e) => setLevel(e.target.value.replace(/\D/g, '').slice(0, 3))} />
          </label>
        </div>
        <select className="bosslist" size={Math.min(8, Math.max(3, found.length))} aria-label="Bosses found" value={record} onChange={(e) => setRecord(e.target.value)}>
          {found.slice(0, 400).map((b) => (
            <option key={b.record} value={b.record}>
              {b.name}
              {b.note && b.note !== b.name ? ` · ${b.note}` : ''} ({b.kind === 'SuperBoss' ? 'super boss' : b.kind.toLowerCase()})
            </option>
          ))}
        </select>
        <div className="meta">
          {found.length.toLocaleString()} found{found.length > 400 ? ', the first 400 listed' : ''}. One boss can be listed several times: the game keeps a version for each difficulty, named in its note.
        </div>
        {error && <div className="banner bad">{error}</div>}
    </>
  );
}

const near = (a: number, b: number) => Math.abs(a - b) <= Math.max(0.5, Math.abs(a) * 0.001);
/** A number with only the constant reductions on; what it is with everything on is beside it when that differs. */
function Two({ v, secs }: { v?: Both; secs?: boolean }) {
  if (!v) return <span className="dim">–</span>;
  const f = (x: number) => (secs ? `${x < 10 ? Math.round(x * 10) / 10 : n(x)}s` : n(x));
  return (
    <>
      {f(v.always)}
      {!near(v.always, v.all) && (
        <small className="worse" title="With every timed reduction on at once">
          {' '}
          {f(v.all)}
        </small>
      )}
    </>
  );
}

const targetName = (t: FightTarget) => (t.kind === 'you' ? 'You' : t.count > 1 ? `${t.name} ×${t.count}` : t.name);

/** One attack of the boss: what each damage type deals to each target after its resistances. */
function AttackSection({ a, targets }: { a: BossAttack; targets: FightTarget[] }) {
  const hits = a.rows.filter((r) => !r.dot);
  const dots = a.rows.filter((r) => r.dot);
  return (
    <div className="bossattack">
      <h4>
        {a.name} {a.notes.length > 0 && <small className="dim">{a.notes.join(' · ')}</small>}
      </h4>
      {a.rows.length === 0 ? (
        <div className="meta">No damage of its own in the game data: it only applies effects, or it calls another skill.</div>
      ) : (
        <div className="scrollx">
          <table className="stats bosstable">
            <thead>
              <tr>
                <th>Damage</th>
                <th>Before resistances</th>
                {targets.map((t) => (
                  <th key={t.key}>{targetName(t)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {a.rows.map((r) => (
                <tr key={r.type}>
                  <td className={typeClass(r.type.replace(/^Slow/, ''))}>
                    {r.label}
                    {r.dot ? ' per second' : ''}
                  </td>
                  <td>{n(r.raw)}</td>
                  {r.after.map((v, i) => (
                    <td key={i}>
                      <Two v={v} />
                    </td>
                  ))}
                </tr>
              ))}
              {hits.length > 1 && (
                <tr className="sum">
                  <td>One hit</td>
                  <td>{n(a.hit.raw)}</td>
                  {a.hit.after.map((v, i) => (
                    <td key={i}>
                      <Two v={v} />
                    </td>
                  ))}
                </tr>
              )}
              {dots.length > 1 && (
                <tr className="sum">
                  <td>Over time, per second</td>
                  <td>{n(a.dot.raw)}</td>
                  {a.dot.after.map((v, i) => (
                    <td key={i}>
                      <Two v={v} />
                    </td>
                  ))}
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Damage per second each way, each target taken as the only one hit. */
function DpsPanel({ fight }: { fight: BossFight }) {
  const d = fight.dps;
  return (
    <section className="panel">
      <h3>
        Damage per second <small>estimates, after resistances, one target at a time</small>
      </h3>
      <div className="grid bosscols">
        <div>
          <h4>To {fight.boss.name}</h4>
          <div className="scrollx">
<table className="stats bosstable">
            <thead>
              <tr>
                <th>From</th>
                <th>Before resistances</th>
                <th>After</th>
              </tr>
            </thead>
            <tbody>
              {d.you && (
                <tr>
                  <td>
                    You <small className="dim">{d.you.attack}</small>
                  </td>
                  <td>{n(d.you.raw)}</td>
                  <td>
                    <Two v={d.you} />
                  </td>
                </tr>
              )}
              {d.pets.map((p, i) => (
                <tr key={i}>
                  <td>
                    {p.name}
                    {p.count > 1 ? ` ×${p.count}` : ''}
                  </td>
                  <td>{n(p.raw)}</td>
                  <td>
                    <Two v={p} />
                  </td>
                </tr>
              ))}
              <tr className="sum">
                <td>All together</td>
                <td>{n(d.toBoss.raw)}</td>
                <td>
                  <Two v={d.toBoss} />
                </td>
              </tr>
            </tbody>
          </table>
          </div>
          <div className="meta">
            Its health is {n(d.bossHealth)}
            {d.killSeconds ? (
              <>
                : at that rate it lasts <Two v={d.killSeconds} secs />.
              </>
            ) : (
              '.'
            )}
          </div>
        </div>
        <div>
          <h4>From it, to whoever it is hitting</h4>
          <div className="scrollx">
<table className="stats bosstable">
            <thead>
              <tr>
                <th>Target</th>
                <th>Health</th>
                <th>Before resistances</th>
                <th>After</th>
                <th>Health lasts</th>
              </tr>
            </thead>
            <tbody>
              {fight.targets.map((t, i) => (
                <tr key={t.key}>
                  <td>{t.kind === 'you' ? 'You' : t.name}</td>
                  <td>{n(t.health)}</td>
                  <td>{n(d.fromBoss[i].raw)}</td>
                  <td>
                    <Two v={d.fromBoss[i]} />
                  </td>
                  <td>
                    <Two v={d.fromBoss[i].seconds} secs />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
          <div className="meta">A pet's row is one pet of that kind taking every attack.</div>
        </div>
      </div>
      <div className="meta">The first number has only the constant reductions on. A second number in small print is with every timed reduction on at once.</div>
    </section>
  );
}

/** The character against one boss: what each side takes off the other's resistances, what of it is constant, and the damage each way. */
export function Boss({ build, sim }: { build: Build; sim: SimResult }) {
  const [pick, setPick] = useState<{ record: string; level?: number }>({ record: '' });
  const record = pick.record;
  const [fight, setFight] = useState<BossFight>();
  const [error, setError] = useState('');
  const lvl = pick.level || build.level;
  useEffect(() => {
    if (!record) return;
    let stale = false;
    const t = setTimeout(() => {
      api
        .boss(build, record, lvl)
        .then((r) => !stale && (setFight(r), setError('')))
        .catch((e) => !stale && setError((e as Error).message));
    }, 200);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [build, record, lvl]);
  const mine = fight?.yours.filter((s) => s.owner === 'You') ?? [];
  const pets = fight?.yours.filter((s) => s.owner !== 'You') ?? [];

  return (
    <div className="boss">
      <section className="panel">
        <h3>Choose a boss</h3>
        <BossPicker keys="grimsim.boss" defaultLevel={build.level} onChange={(record, level) => setPick({ record, level })} />
      </section>
      {error && <div className="banner bad">{error}</div>}
      {!record && <div className="meta">Pick a boss to see what it does to {sim.name}, and what {sim.name} and its pets do to it.</div>}
      {fight && record && (
        <>
          <section className="panel petsummary">
            <h3>
              {fight.boss.name} <small>{fight.boss.note ? `${fight.boss.note} · ` : ''}level {fight.boss.level}</small>
            </h3>
            <h4>What you and your pets take off its resistances</h4>
            <Table rows={fight.onBoss} whose="It has" capped={false} />
            <h4>What it takes off yours</h4>
            <Table rows={fight.onYou} whose="You have" capped />
            <div className="meta">Click a row for where each reduction comes from. The game takes the stacking amounts off first, then the highest percent reduction scales what is left above zero, then the highest flat one comes off. Your resistance over the cap is used up first.</div>
            {fight.notes.map((l, i) => (
              <div key={i} className="meta">
                {l}
              </div>
            ))}
          </section>
          <DpsPanel fight={fight} />
          <div className="grid bosscols">
            <section className="panel">
              <h3>What {fight.boss.name} puts on you</h3>
              <Sources list={fight.theirs} empty="Nothing in the game data: its attacks only deal damage." />
            </section>
            <section className="panel">
              <h3>What you put on it</h3>
              <Sources list={mine} empty="Nothing from your own skills and gear." />
            </section>
            <section className="panel">
              <h3>What your pets put on it</h3>
              <Sources list={pets} empty="Nothing from pets." />
            </section>
          </div>
          <section className="panel">
            <h3>
              Its attacks <small>at level {fight.boss.level}: what each deals after resistances</small>
            </h3>
            {fight.attacks
              .filter((a) => a.rows.length)
              .map((a, i) => (
                <AttackSection key={i} a={a} targets={fight.targets} />
              ))}
            {fight.attacks.some((a) => !a.rows.length) && (
              <div className="meta">
                No damage of their own in the game data (they only apply effects, or call another skill):{' '}
                {fight.attacks
                  .filter((a) => !a.rows.length)
                  .map((a) => a.name)
                  .join(', ')}
                .
              </div>
            )}
            <div className="meta">The first number has only the constant reductions on; a second one in small print is with every timed reduction on at once.</div>
            {fight.boss.passives.length > 0 && (
              <details>
                <summary>Its passive skills ({fight.boss.passives.length})</summary>
                {fight.boss.passives.map((p, i) => (
                  <div key={i} className="bosssource">
                    <b>{p.name}</b> <span className="dim">level {p.level}</span>
                    {p.lines.map((l, j) => (
                      <div key={j} className="line sub">
                        {l}
                      </div>
                    ))}
                  </div>
                ))}
              </details>
            )}
          </section>
        </>
      )}
    </div>
  );
}
