import { useEffect, useMemo, useState } from 'react';
import type { SimResult } from '../../src/core/engine/sim.ts';
import { api, type CharEntry } from './api.ts';

interface Row {
  group: string;
  label: string;
  value: number;
  unit: string;
}

/** Flatten a simulation into comparable numbers. */
function rows(sim: SimResult): Row[] {
  const out: Row[] = [];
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

export function Compare({ sim, saved, edited, chars, currentId }: { sim: SimResult; saved: SimResult; edited: boolean; chars: CharEntry[]; currentId?: string }) {
  const [other, setOther] = useState('save');
  const [otherSim, setOtherSim] = useState<SimResult>();
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    setOtherSim(undefined);
    if (other === 'save') return;
    let stale = false;
    setError('');
    api
      .character(other, sim.difficulty)
      .then((d) => !stale && setOtherSim(d.sim))
      .catch((e) => !stale && setError((e as Error).message));
    return () => {
      stale = true;
    };
  }, [other, sim.difficulty]);

  const b = other === 'save' ? saved : otherSim;
  const bName = other === 'save' ? `${saved.name} as saved` : (b?.name ?? '…');
  const table = useMemo(() => {
    if (!b) return [];
    const key = (r: Row) => r.group + '\u0000' + r.label;
    const mine = rows(sim);
    const theirs = new Map(rows(b).map((r) => [key(r), r]));
    const seen = new Set<string>();
    const out: { group: string; label: string; unit: string; a?: number; b?: number }[] = [];
    for (const r of mine) {
      seen.add(key(r));
      out.push({ group: r.group, label: r.label, unit: r.unit, a: r.value, b: theirs.get(key(r))?.value });
    }
    for (const [k, r] of theirs) if (!seen.has(k)) out.push({ group: r.group, label: r.label, unit: r.unit, b: r.value });
    return out.filter((r) => !onlyDiff || r.a === undefined || r.b === undefined || Math.abs(r.a - r.b) > 0.05);
  }, [sim, b, onlyDiff]);

  const groups = [...new Set(table.map((r) => r.group))];
  return (
    <section className="panel compare">
      <div className="controls">
        <label className="picker">
          <span>Compare {sim.name}{edited ? ' (changed)' : ''} with</span>
          <select value={other} onChange={(e) => setOther(e.target.value)}>
            <option value="save">{saved.name} as saved</option>
            {chars
              .filter((c) => c.id !== currentId)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} · {c.level} {c.className}
                </option>
              ))}
          </select>
        </label>
        <label className="picker">
          <input type="checkbox" checked={onlyDiff} onChange={(e) => setOnlyDiff(e.target.checked)} />
          <span>Only show differences</span>
        </label>
      </div>
      {error && <div className="banner bad">{error}</div>}
      {b && table.length === 0 && <div className="meta">{other === 'save' && !edited ? 'Nothing has been changed yet. Swap an item on the Equipment tab, then come back here.' : 'No differences.'}</div>}
      {table.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Stat</th>
              <th>
                {sim.name}
                {edited ? ' (changed)' : ''}
              </th>
              <th>{bName}</th>
              <th>Difference</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => [
              <tr className="group" key={g}>
                <td colSpan={4}>{g}</td>
              </tr>,
              ...table
                .filter((r) => r.group === g)
                .map((r) => {
                  const d = r.a === undefined || r.b === undefined ? 0 : r.a - r.b;
                  return (
                    <tr key={g + r.label}>
                      <td>{r.label}</td>
                      <td>{show(r.a, r.unit)}</td>
                      <td>{show(r.b, r.unit)}</td>
                      <td className={d > 0.05 ? 'up' : d < -0.05 ? 'down' : ''}>{Math.abs(d) <= 0.05 ? '' : (d > 0 ? '+' : '−') + show(Math.abs(d), r.unit)}</td>
                    </tr>
                  );
                }),
            ])}
          </tbody>
        </table>
      )}
    </section>
  );
}
