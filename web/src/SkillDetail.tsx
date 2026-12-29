import { useEffect, useMemo, useState } from 'react';
import type { SimResult, SkillView } from '../../src/core/engine/sim.ts';
import type { SkillAttr, Step } from '../../src/core/engine/skilltotals.ts';

const num = (x: number): string => {
  const a = Math.abs(x);
  return x.toLocaleString('en-US', { maximumFractionDigits: a < 10 ? 2 : a < 100 ? 1 : 0 });
};
/** A value or a range with its unit; a minus sign stands once, before the range. */
function amount(v: { value: number; max?: number; unit: string }, signed = false): string {
  const lo = v.value;
  const hi = v.max ?? v.value;
  const neg = lo < 0 || hi < 0;
  const body = num(Math.abs(lo)) === num(Math.abs(hi)) ? num(Math.abs(lo)) : `${num(Math.abs(lo))}–${num(Math.abs(hi))}`;
  return `${neg ? '−' : signed ? '+' : ''}${body}${v.unit}`;
}

const GROUPS: { group: SkillAttr['group']; title: (onEnemy: boolean) => string }[] = [
  { group: 'damage', title: () => 'Damage' },
  { group: 'use', title: () => 'Recharge, cost and reach' },
  { group: 'effect', title: (onEnemy) => (onEnemy ? 'What it does to enemies it hits' : 'What it gives') },
];

/** The skill a record stands for when its totals are asked for: a modifier stands for the skill it changes. */
export function totalsSkill(sim: SimResult, record: string): SkillView | undefined {
  const r = record.toLowerCase();
  const s = sim.skills.find((x) => x.record.toLowerCase() === r);
  const base = s?.parentRecord ? sim.skills.find((x) => x.record === s.parentRecord) : s;
  return base?.totals ? base : undefined;
}

function StepRow({ s }: { s: Step }) {
  const [open, setOpen] = useState(false);
  const text = s.op === '×' ? amount(s, true) : s.op === '%' ? amount(s) : s.op === '+' ? amount(s, true) : amount(s);
  const sorted = useMemo(() => [...(s.parts ?? [])].sort((a, b) => Math.abs(b.value) - Math.abs(a.value)), [s.parts]);
  return (
    <>
      <tr className={'step op' + (s.op === '=' ? 'eq' : s.op === '+' ? 'add' : 'mul')}>
        <td className="op">{s.op === '+' ? '' : s.op === '%' ? '×' : s.op}</td>
        <td className={'amt' + (s.op === '+' && s.value < 0 ? ' neg' : '')}>{text}</td>
        <td>
          {sorted.length ? (
            <button className="link plain" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              <span className="caret">{open ? '▾' : '▸'}</span> {s.label} <small className="dim">{sorted.length} {sorted.length === 1 ? 'source' : 'sources'}</small>
            </button>
          ) : (
            s.label
          )}
          {s.detail && <i>{s.detail}</i>}
        </td>
      </tr>
      {open &&
        sorted.map((p, i) => (
          <tr key={i} className="step sub">
            <td />
            <td className={'amt' + (p.value < 0 ? ' neg' : '')}>
              {p.value > 0 ? '+' : p.value < 0 ? '−' : ''}
              {num(Math.abs(p.value))}
              {s.unit}
            </td>
            <td>
              {p.source.name}
              {p.source.detail && <i>{p.source.detail}</i>}
            </td>
          </tr>
        ))}
    </>
  );
}

function AttrRow({ a, open, onToggle }: { a: SkillAttr; open: boolean; onToggle: () => void }) {
  return (
    <div className={'stat' + (open ? ' open' : '')}>
      <button className="row" onClick={onToggle} aria-expanded={open}>
        <span className="label">
          <span className="caret">{open ? '▾' : '▸'}</span> {a.label}
        </span>
        <span className="value">{amount(a)}</span>
      </button>
      {open && (
        <>
          <table className="steps">
            <tbody>
              {a.steps.map((s, i) => (
                <StepRow key={i} s={s} />
              ))}
            </tbody>
          </table>
          {a.note && <div className="note">{a.note}</div>}
        </>
      )}
    </div>
  );
}

/** A skill with every modifier counted in; each attribute opens to show how it got to its value. */
export function SkillDetail({ sim, record, onClose }: { sim: SimResult; record: string; onClose: () => void }) {
  const skill = totalsSkill(sim, record);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [parts, setParts] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const mods = useMemo(() => (skill ? sim.skills.filter((x) => x.parentRecord === skill.record) : []), [sim, skill]);
  if (!skill?.totals) return null;
  const t = skill.totals;
  const toggle = (key: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const allOpen = t.attrs.length > 0 && t.attrs.every((a) => open.has(a.key));
  const modName = (m: SkillView) => (m.record.includes('/skillmodifiers/') ? (m.levelParts[0]?.source.name ?? m.name) : m.name);
  return (
    <div className="overlay" onClick={onClose}>
      <section className="panel trial skilldetail" role="dialog" aria-label={`${skill.name} with its modifiers`} onClick={(e) => e.stopPropagation()}>
        <div className="title">
          <h3>
            {skill.name} <small>level {skill.level}{skill.level > skill.base ? ` (${skill.base}+${skill.level - skill.base})` : ''} · {skill.group}</small>
          </h3>
          <span>
            <button className="ghost" onClick={() => setOpen(allOpen ? new Set() : new Set(t.attrs.map((a) => a.key)))}>
              {allOpen ? 'Close all' : 'Open all'}
            </button>{' '}
            <button onClick={onClose}>Close</button>
          </span>
        </div>
        <div className="counted">
          <span className="meta">{mods.length ? 'Counted together:' : 'No modifiers on this skill.'}</span>
          {mods.length > 0 && <span className="chip base">{skill.name} {skill.level}</span>}
          {mods.map((m) => (
            <span key={m.record} className={'chip' + (m.record.includes('/skillmodifiers/') ? ' item' : '')} title={[...m.lines, ...m.petLines.map((l) => 'Pets: ' + l)].join('\n')}>
              {modName(m)}
              {m.record.includes('/skillmodifiers/') ? '' : ` ${m.level}`}
            </span>
          ))}
          {skill.boundProc && <span className="chip proc" title="A celestial power bound to this skill: it fires by chance when the skill hits, and is not part of these numbers.">{skill.boundProc}</span>}
        </div>
        <div className="meta">Click a line to see what adds up to it.</div>
        {GROUPS.map(({ group, title }) => {
          const list = t.attrs.filter((a) => a.group === group);
          if (!list.length) return null;
          return (
            <div key={group} className="attrgroup">
              <h4>{title(t.onEnemy)}</h4>
              {list.map((a) => (
                <AttrRow key={a.key} a={a} open={open.has(a.key)} onToggle={() => toggle(a.key)} />
              ))}
            </div>
          );
        })}
        {!t.attrs.length && <div className="meta">This skill has no numbers of its own.</div>}
        <div className="attrgroup">
          <button className="link plain" aria-expanded={parts} onClick={() => setParts((v) => !v)}>
            <span className="caret">{parts ? '▾' : '▸'}</span> Each part by itself
          </button>
          {parts &&
            [skill, ...mods].map((m) => (
              <div key={m.record} className="part">
                <b>{m === skill ? m.name : modName(m)}</b> <small className="dim">{m.record.includes('/skillmodifiers/') ? 'item modifier' : `level ${m.level}`}</small>
                {m.lines.map((l, i) => (
                  <div key={i} className="line">
                    {l}
                  </div>
                ))}
                {m.petLines.map((l, i) => (
                  <div key={'p' + i} className="line pet">
                    Pets: {l}
                  </div>
                ))}
                {!m.lines.length && !m.petLines.length && <div className="meta">No numbers of its own.</div>}
              </div>
            ))}
        </div>
      </section>
    </div>
  );
}
