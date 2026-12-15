import { Fragment, useMemo, useState } from 'react';
import type { AttackRow, SimResult } from '../../src/core/engine/sim.ts';
import { Attack, n } from './App.tsx';

type SortKey = 'name' | 'group' | 'weaponPct' | 'base' | 'bonusPct' | 'total' | 'dotTotal' | 'rate' | 'dps';
const COLUMNS: { key: SortKey; label: string; title: string }[] = [
  { key: 'name', label: 'Attack', title: 'The weapon attack or a skill that deals damage' },
  { key: 'group', label: 'From', title: 'Mastery, items or devotion' },
  { key: 'weaponPct', label: 'Weapon %', title: 'Share of weapon damage the attack carries' },
  { key: 'base', label: 'Base hit', title: 'Average damage of one hit after conversion, before % bonuses' },
  { key: 'bonusPct', label: 'Bonus', title: 'Total over base, the hit and its damage over time together' },
  { key: 'total', label: 'Total hit', title: 'Average damage of one hit after % bonuses' },
  { key: 'dotTotal', label: 'Over time', title: 'Damage over time per second after % bonuses' },
  { key: 'rate', label: 'Uses / s', title: 'How often it can be used: weapon attacks at your attack speed, spells at your casting speed, recharging skills once per recharge after cooldown reduction' },
  { key: 'dps', label: 'Per second', title: 'Total hit times uses per second, plus damage over time. A rough estimate.' },
];
const signed = (v: number) => `${v < 0 && n(Math.abs(v)) !== '0' ? '−' : '+'}${n(Math.abs(v))}%`;
const TEXT: SortKey[] = ['name', 'group'];

/** One row per attack; click a column to sort, a row to see its damage types and conversions. */
export function Damage({ sim }: { sim: SimResult }) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'dps', desc: true });
  const [open, setOpen] = useState<Set<string>>(new Set());
  const rows = useMemo(() => {
    const out = [...sim.attacks];
    out.sort((a, b) => {
      const x = a[sort.key] ?? 0;
      const y = b[sort.key] ?? 0;
      const c = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number);
      return sort.desc ? -c : c;
    });
    return out;
  }, [sim, sort]);
  const toggle = (key: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  if (!sim.attacks.length) return <div className="banner">This character has no weapon damage and no damaging skill.</div>;
  return (
    <section className="panel petsummary">
      <h3>
        Weapon and skill damage <small>against a target with no resistances, before critical hits; per second is a rough estimate</small>
      </h3>
      <table className="sortable">
        <thead>
          <tr>
            {COLUMNS.map((c) => (
              <th key={c.key} title={c.title} aria-sort={sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : undefined}>
                <button onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key ? !s.desc : !TEXT.includes(c.key) }))}>
                  {c.label}
                  <span className="arrow">{sort.key === c.key ? (sort.desc ? ' ▼' : ' ▲') : ''}</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const isOpen = open.has(r.key);
            return (
              <Fragment key={r.key}>
                <tr className={'petrow' + (isOpen ? ' open' : '')} onClick={() => toggle(r.key)}>
                  <td>
                    <button className="link plain" aria-expanded={isOpen} onClick={(e) => (e.stopPropagation(), toggle(r.key))}>
                      <span className="caret">{isOpen ? '▾' : '▸'}</span> {r.name}
                      {r.level ? <small className="dim"> level {r.level}</small> : null}
                    </button>
                  </td>
                  <td className="dim">{r.group}</td>
                  <td>{r.weaponPct ? `${n(r.weaponPct)}%` : ''}</td>
                  <td>{n(r.base)}</td>
                  <td>{signed(r.bonusPct)}</td>
                  <td>
                    <b>{n(r.total)}</b>
                  </td>
                  <td>{r.dotTotal > 0 ? `${n(r.dotTotal)}/s` : ''}</td>
                  <td title={r.rateNote}>{r.rate ? `${r.ceiling ? '≤ ' : ''}${n(r.rate, 2)}` : ''}</td>
                  <td title={r.rateNote}>{r.dps !== undefined ? <b>{r.ceiling ? '≤ ' : ''}{n(r.dps)}</b> : <span className="dim">by chance</span>}</td>
                </tr>
                {isOpen && (
                  <tr className="petdetail">
                    <td colSpan={COLUMNS.length}>
                      <div className="meta">{r.rateNote ? `Used ${r.rateNote}.` : 'Fires by chance, so it has no damage per second here.'}</div>
                      <Attack a={r.attack} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

/** Overview panel: the hardest-hitting attacks. */
export function DamageOverview({ sim, onOpen }: { sim: SimResult; onOpen: () => void }) {
  const top = useMemo(() => [...sim.attacks].sort((a: AttackRow, b: AttackRow) => (b.dps ?? 0) - (a.dps ?? 0) || b.total - a.total).slice(0, 8), [sim]);
  if (!top.length) return null;
  return (
    <section className="panel">
      <h3>
        Weapon and skill damage
        <button className="link" onClick={onOpen}>
          all {sim.attacks.length}
        </button>
      </h3>
      <table className="mini">
        <tbody>
          {top.map((r) => (
            <tr key={r.key}>
              <td>{r.name}</td>
              <td>
                {n(r.total)} <small className="dim">a hit</small>
              </td>
              <td>{r.dps !== undefined ? `${r.ceiling ? '≤ ' : ''}${n(r.dps)}/s` : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="meta">Average hit after bonuses and a rough damage per second, no enemy resistances or critical hits.</div>
    </section>
  );
}
