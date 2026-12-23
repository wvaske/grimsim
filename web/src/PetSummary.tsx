import { Fragment, useMemo, useState } from 'react';
import type { ItemView, PetDamageType, PetSummary, PetSummaryRow, SimResult } from '../../src/core/engine/sim.ts';
import type { Slot } from '../../src/core/engine/types.ts';
import { ItemBody, n, TYPE_LABEL, typeClass } from './App.tsx';
import { tex } from './api.ts';
import { SortTh, useSort } from './SortTh.tsx';
import { sortRows } from './sorting.ts';

type SortKey = 'name' | 'count' | 'attackSpeed' | 'attacksPerSecond' | 'allAttacks' | 'base' | 'bonusPct' | 'total' | 'all';
const COLUMNS: { key: SortKey; label: string; title: string }[] = [
  { key: 'name', label: 'Pet', title: 'The skill that summons it' },
  { key: 'count', label: 'Summoned', title: 'How many are out at once' },
  { key: 'attackSpeed', label: 'Attack speed', title: 'Attack speed of one pet; higher is faster, 100% is its base rate' },
  { key: 'attacksPerSecond', label: 'Attacks / s', title: 'Attacks one pet makes per second: basic swings plus each ability on its recharge' },
  { key: 'allAttacks', label: 'All attacks / s', title: 'Attacks per second of every pet from this skill together. More attacks means more chances for a bound celestial power to fire' },
  { key: 'base', label: 'Base damage', title: 'Damage per second of one pet after conversion, before % bonuses' },
  { key: 'bonusPct', label: 'Bonus', title: 'Total damage over base damage' },
  { key: 'total', label: 'Total damage', title: 'Damage per second of one pet after % bonuses' },
  { key: 'all', label: 'All summoned', title: 'Total damage per second times the number summoned' },
];
const signed = (v: number) => `${v < 0 && n(Math.abs(v)) !== '0' ? '−' : '+'}${n(Math.abs(v))}%`;
const sortValue = (r: PetSummaryRow, k: SortKey): number | string => (k === 'all' ? r.total * r.count : k === 'allAttacks' ? r.attacksPerSecond * r.count : r[k]);

function TypeBreakdown({ types, total }: { types: PetDamageType[]; total: number }) {
  const { sort, click } = useSort<'type' | 'base' | 'bonus' | 'total' | 'share'>();
  const rows = sortRows(types, sort, (t, k) => (k === 'type' ? (TYPE_LABEL[t.type] ?? t.type) : k === 'bonus' ? (t.base > 0 ? t.total / t.base : undefined) : k === 'share' ? t.total : t[k]));
  return (
    <table className="typebreak">
      <thead>
        <tr>
          <SortTh k="type" sort={sort} onSort={click} text>
            Damage type
          </SortTh>
          <SortTh k="base" sort={sort} onSort={click}>
            Base
          </SortTh>
          <SortTh k="bonus" sort={sort} onSort={click}>
            Bonus
          </SortTh>
          <SortTh k="total" sort={sort} onSort={click}>
            Total
          </SortTh>
          <SortTh k="share" sort={sort} onSort={click}>
            Share
          </SortTh>
        </tr>
      </thead>
      <tbody>
        {rows.map((t) => (
          <tr key={t.type}>
            <td className={typeClass(t.type)}>
              {TYPE_LABEL[t.type] ?? t.type}
              {t.type.startsWith('Slow') && <small> over time</small>}
            </td>
            <td>{n(t.base, 1)}</td>
            <td>{t.base > 0 ? signed((t.total / t.base - 1) * 100) : ''}</td>
            <td>{n(t.total, 1)}</td>
            <td>
              <span className="sharebar">
                <i style={{ width: `${total > 0 ? Math.max(0, (t.total / total) * 100) : 0}%` }} />
              </span>
              {total > 0 ? n((t.total / total) * 100) : 0}%
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One row per summon skill; click a column to sort, a row to see its damage types. */
export function PetDamageTable({ summary }: { summary: PetSummary }) {
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'all', desc: true });
  const [open, setOpen] = useState<Set<string>>(new Set());
  const rows = useMemo(() => {
    const out = [...summary.rows];
    out.sort((a, b) => {
      const x = sortValue(a, sort.key);
      const y = sortValue(b, sort.key);
      const c = typeof x === 'string' ? x.localeCompare(y as string) : x - (y as number);
      return sort.desc ? -c : c;
    });
    return out;
  }, [summary, sort]);
  const toggle = (skill: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(skill)) next.add(skill);
      return next;
    });
  return (
    <section className="panel petsummary">
      <h3>
        Pet damage <small>damage per second, a rough estimate from each pet's attacks and their recharge</small>
      </h3>
      <table className="sortable">
        <thead>
          <tr>
            {COLUMNS.map((c) => (
              <th key={c.key} title={c.title} aria-sort={sort.key === c.key ? (sort.desc ? 'descending' : 'ascending') : undefined}>
                <button onClick={() => setSort((s) => ({ key: c.key, desc: s.key === c.key ? !s.desc : c.key !== 'name' }))}>
                  {c.label}
                  <span className="arrow">{sort.key === c.key ? (sort.desc ? ' ▼' : ' ▲') : ''}</span>
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const isOpen = open.has(r.skill);
            return (
              <Fragment key={r.skill}>
                <tr className={'petrow' + (isOpen ? ' open' : '')} onClick={() => toggle(r.skill)}>
                  <td>
                    <button className="link plain" aria-expanded={isOpen} onClick={(e) => (e.stopPropagation(), toggle(r.skill))}>
                      <span className="caret">{isOpen ? '▾' : '▸'}</span> {r.name}
                    </button>
                  </td>
                  <td>{r.count}</td>
                  <td>{n(r.attackSpeed)}%</td>
                  <td>{n(r.attacksPerSecond, 2)}</td>
                  <td title={`${n(r.attacksPerSecond * r.count * 60)} attacks per minute`}>
                    <b>{n(r.attacksPerSecond * r.count, 2)}</b>
                  </td>
                  <td>{n(r.base)}</td>
                  <td>{signed(r.bonusPct)}</td>
                  <td>{n(r.total)}</td>
                  <td>
                    <b>{n(r.total * r.count)}</b>
                  </td>
                </tr>
                {isOpen && (
                  <tr className="petdetail">
                    <td colSpan={COLUMNS.length}>
                      {r.types.length ? <TypeBreakdown types={r.types} total={r.total} /> : <div className="meta">This pet has no attack the simulator can read.</div>}
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <td>All pets</td>
            <td>{summary.rows.reduce((a, r) => a + r.count, 0)}</td>
            <td />
            <td />
            <td title={`${n(summary.attacksPerSecond * 60)} attacks per minute`}>
              <b>{n(summary.attacksPerSecond, 2)}</b>
            </td>
            <td />
            <td title={`${n(summary.base)} base damage per second for all summoned`}>{signed(summary.bonusPct)}</td>
            <td />
            <td>
              <b>{n(summary.total)}</b>
            </td>
          </tr>
          {summary.types.length > 0 && (
            <tr className="petdetail pettotal">
              <td colSpan={COLUMNS.length}>
                <div className="meta">All summoned pets together, by damage type</div>
                <TypeBreakdown types={summary.types} total={summary.total} />
              </td>
            </tr>
          )}
        </tfoot>
      </table>
    </section>
  );
}

const resClass = (v: number) => (v >= 80 ? 'res-ok' : v >= 40 ? 'res-mid' : 'res-low');

/** Overview panel: all pets together. */
/** The damage conversions that reach pets: those every summon gets first, then the ones only some get, with their names. */
export function PetConversions({ summary }: { summary: PetSummary }) {
  if (!summary.conversions.length) return null;
  return (
    <div className="convlist">
      <h4>Conversion</h4>
      {summary.conversions.map((c, i) => (
        <div key={i} className="conv">
          {n(c.pct)}% <span className={typeClass(c.from)}>{TYPE_LABEL[c.from] ?? c.from}</span> → <span className={typeClass(c.to)}>{TYPE_LABEL[c.to] ?? c.to}</span>
          <i>
            {c.source} · {c.all ? 'all pets' : `only ${c.pets.join(', ')}`}
          </i>
        </div>
      ))}
    </div>
  );
}

export function PetOverview({ sim, onOpen }: { sim: SimResult; onOpen: () => void }) {
  const s = sim.petSummary;
  const [showTypes, setShowTypes] = useState(false);
  return (
    <section className="panel petoverview">
      <h3>
        Pets
        <button className="link" onClick={onOpen}>
          details
        </button>
      </h3>
      <div className="bignum">
        <b>{n(s.total)}</b> damage per second <small>all {s.rows.reduce((a, r) => a + r.count, 0)} summoned, rough estimate</small>
      </div>
      <div className="meta">
        {n(s.base)} base, {signed(s.bonusPct)} from bonuses ·{' '}
        <button className="link" onClick={() => setShowTypes((x) => !x)}>
          {showTypes ? 'hide damage types' : 'by damage type'}
        </button>
      </div>
      {showTypes && <TypeBreakdown types={s.types} total={s.total} />}
      <PetConversions summary={s} />
      <table className="mini">
        <tbody>
          {[...s.rows]
            .sort((a, b) => b.total * b.count - a.total * a.count)
            .map((r) => (
              <tr key={r.skill}>
                <td>
                  {r.count} × {r.name}
                </td>
                <td>{n(r.total * r.count)}/s</td>
              </tr>
            ))}
        </tbody>
      </table>
      {s.resistances.length > 0 && (
        <>
          <h4 title="Each pet's resistance counts in proportion to its health times the number summoned">
            Average resistances <small>weighted by health · {n(s.health)} health in total</small>
          </h4>
          <div className="reslist">
            {s.resistances
              .filter((r) => r.value)
              .map((r) => (
                <span key={r.type}>
                  <em className={typeClass(r.type)}>{r.label.replace(' Resistance', '')}</em> <b className={resClass(r.value)}>{n(r.value)}%</b>
                </span>
              ))}
          </div>
        </>
      )}
    </section>
  );
}

/** Where each slot sits, as in the game's character window. */
const DOLL: (Slot | '')[][] = [
  ['shoulders', 'head', 'amulet'],
  ['hands', 'chest', 'relic'],
  ['ring1', 'waist', 'ring2'],
  ['mainhand', 'legs', 'offhand'],
  ['medal', 'feet', ''],
];
const SLOT_NAME: Record<string, string> = { ring1: 'ring', ring2: 'ring', mainhand: 'main hand', offhand: 'off hand' };

/** The equipped items laid out by slot, with their inventory art. */
export function PaperDoll({ items }: { items: ItemView[] }) {
  const bySlot = new Map(items.map((i) => [i.slot, i]));
  const [picked, setPicked] = useState<Slot>();
  const shown = picked ? bySlot.get(picked) : undefined;
  return (
    <section className="panel doll">
      <h3>Equipped</h3>
      <div className="dollgrid">
        {DOLL.flat().map((slot, i) => {
          if (!slot) return <div key={i} />;
          const it = bySlot.get(slot);
          const label = SLOT_NAME[slot] ?? slot;
          const cls = 'dollslot' + (it ? ' rarity-b-' + it.rarity.toLowerCase() : ' empty') + (it && slot === picked ? ' on' : '');
          if (!it)
            return (
              <div key={slot} className={cls} title={`No ${label}`}>
                <span>{label}</span>
              </div>
            );
          return (
            <button key={slot} className={cls} title={`${it.name}\n${it.rarity} ${label}, level ${it.level}`} aria-expanded={slot === picked} onClick={() => setPicked(slot === picked ? undefined : slot)}>
              {it.bitmap ? <img src={tex(it.bitmap)} alt={it.name} loading="lazy" /> : <span>{it.name}</span>}
            </button>
          );
        })}
      </div>
      {shown ? (
        <div className="item dolldetail">
          <div className="slot">{SLOT_NAME[shown.slot] ?? shown.slot}</div>
          <ItemBody it={shown} />
        </div>
      ) : (
        <div className="meta">Click an item to see its details.</div>
      )}
    </section>
  );
}
