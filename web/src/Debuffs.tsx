import { Fragment, useMemo, useState } from 'react';
import type { DebuffSource, ResistReduction } from '../../src/core/engine/debuffs.ts';
import type { GrantedSkill, SimResult } from '../../src/core/engine/sim.ts';
import { n, typeClass } from './App.tsx';
import { SortTh, useSort } from './SortTh.tsx';
import { sortRows } from './sorting.ts';

/** What a granted skill does, shown under the item part that grants it. */
export function GrantedSkillView({ skill }: { skill: GrantedSkill }) {
  return (
    <div className="granted">
      <b>{skill.name}</b> <small>level {skill.level}{skill.trigger ? ` · ${skill.trigger}` : ''}</small>
      {skill.description && <p>{skill.description}</p>}
      {skill.lines.map((l, i) => (
        <div key={i} className="line">
          {l}
        </div>
      ))}
      {skill.petLines.map((l, i) => (
        <div key={'p' + i} className="line pet">
          Pets: {l}
        </div>
      ))}
    </div>
  );
}

function ResistRow({ r }: { r: ResistReduction }) {
  const [open, setOpen] = useState(false);
  return (
    <Fragment>
      <tr className={'petrow' + (open ? ' open' : '')} onClick={() => setOpen((v) => !v)}>
        <td>
          <button className="link plain" aria-expanded={open} onClick={(e) => (e.stopPropagation(), setOpen((v) => !v))}>
            <span className="caret">{open ? '▾' : '▸'}</span> <span className={typeClass(r.type)}>{r.label}</span>
          </button>
        </td>
        <td>{r.stack ? <b>−{n(r.stack)}%</b> : ''}</td>
        <td>{r.flat ? `${n(r.flat)}` : ''}</td>
        <td>{r.percent ? `${n(r.percent)}%` : ''}</td>
        <td className="dim">{r.stackParts.length + (r.flat ? 1 : 0) + (r.percent ? 1 : 0)}</td>
      </tr>
      {open && (
        <tr className="petdetail">
          <td colSpan={5}>
            {r.stackParts.map((p) => (
              <div key={p.owner + p.name} className="line">
                −{n(p.value)}% from {p.name}
                {p.owner !== 'You' && <small className="dim"> ({p.owner})</small>}
              </div>
            ))}
            {r.flat > 0 && (
              <div className="line">
                {n(r.flat)} reduced, highest of its kind, from {r.flatFrom}
              </div>
            )}
            {r.percent > 0 && (
              <div className="line">
                {n(r.percent)}% reduced, highest of its kind, from {r.percentFrom}
              </div>
            )}
            {!r.stackParts.length && !r.flat && !r.percent && <div className="meta">Nothing lowers this resistance.</div>}
          </td>
        </tr>
      )}
    </Fragment>
  );
}

const isReduction = (s: DebuffSource) => s.effects.some((e) => e.reduction);

/** Resistance reduction by damage type, then every debuff by who applies it. */
export function Debuffs({ sim }: { sim: SimResult }) {
  const d = sim.debuffs;
  const [who, setWho] = useState<'all' | 'you' | 'pets'>('all');
  const [onlyRes, setOnlyRes] = useState(false);
  const sources = useMemo(() => d.sources.filter((s) => (who === 'all' || (who === 'you') === (s.owner === 'You')) && (!onlyRes || isReduction(s))), [d, who, onlyRes]);
  const res = useSort<'label' | 'stack' | 'flat' | 'percent' | 'count'>();
  const src = useSort<'owner' | 'name' | 'via' | 'effects'>();
  const resistRows = sortRows(d.resist, res.sort, (r, k) => (k === 'count' ? r.stackParts.length + (r.flat ? 1 : 0) + (r.percent ? 1 : 0) : r[k]));
  const sourceRows = sortRows(sources, src.sort, (x, k) => (k === 'effects' ? x.effects.length : x[k]));
  if (!d.sources.length) return <div className="banner">Nothing this character or its pets do puts a debuff on enemies.</div>;
  return (
    <>
      <section className="panel petsummary">
        <h3>
          Resistance reduction <small>if every source is applied at once; click a row for its sources</small>
        </h3>
        <table className="sortable">
          <thead>
            <tr>
              <SortTh k="label" sort={res.sort} onSort={res.click} text>
                Resistance
              </SortTh>
              <SortTh k="stack" sort={res.sort} onSort={res.click} title="“−X% resistance” debuffs. Different skills add up; the same skill does not stack with itself.">
                Stacking
              </SortTh>
              <SortTh k="flat" sort={res.sort} onSort={res.click} title="“X reduced target's resistance”. Only the highest one applies.">
                Flat, highest
              </SortTh>
              <SortTh k="percent" sort={res.sort} onSort={res.click} title="“X% reduced target's resistance”. Only the highest one applies, and it scales what is left of the resistance.">
                Percent, highest
              </SortTh>
              <SortTh k="count" sort={res.sort} onSort={res.click}>
                Sources
              </SortTh>
            </tr>
          </thead>
          <tbody>
            {resistRows.map((r) => (
              <ResistRow key={r.type} r={r} />
            ))}
          </tbody>
        </table>
        <div className="meta">The game applies the stacking amount first, then the percent reduction, then the flat one.</div>
      </section>
      <section className="panel petsummary">
        <h3>
          Debuffs by source
          <span className="filters">
            {(['all', 'you', 'pets'] as const).map((w) => (
              <button key={w} className={'ghost' + (who === w ? ' on' : '')} onClick={() => setWho(w)}>
                {w === 'all' ? 'Everyone' : w === 'you' ? 'You' : 'Pets'}
              </button>
            ))}
            <label>
              <input type="checkbox" checked={onlyRes} onChange={(e) => setOnlyRes(e.target.checked)} /> resistance reduction only
            </label>
          </span>
        </h3>
        <table className="sortable debufflist">
          <thead>
            <tr>
              <SortTh k="owner" sort={src.sort} onSort={src.click} text>
                Applied by
              </SortTh>
              <SortTh k="name" sort={src.sort} onSort={src.click} text>
                Source
              </SortTh>
              <SortTh k="via" sort={src.sort} onSort={src.click} text>
                From
              </SortTh>
              <SortTh k="effects" sort={src.sort} onSort={src.click} title="Sorted by how many effects">
                Effects
              </SortTh>
            </tr>
          </thead>
          <tbody>
            {sourceRows.map((s, i) => (
              <tr key={i} className="plainrow">
                <td>{s.owner}</td>
                <td>
                  {s.name}
                  {s.level ? <small className="dim"> level {s.level}</small> : null}
                </td>
                <td className="dim">{s.via}</td>
                <td>
                  {s.effects.map((e, j) => (
                    <div key={j} className={e.reduction ? 'line res' : 'line'}>
                      {e.text}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
            {!sources.length && (
              <tr>
                <td colSpan={4} className="dim">
                  Nothing matches.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </>
  );
}
