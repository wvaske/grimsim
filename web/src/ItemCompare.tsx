import { Fragment } from 'react';
import type { ItemView, SimResult } from '../../src/core/engine/sim.ts';
import { OTHER_RING, slotWords, type Slot } from '../../src/core/engine/types.ts';
import { RESIST_ORDER, type Metrics, type SkillPoints } from '../../src/core/metrics.ts';
import { tex } from './api.ts';
import { n, TYPE_LABEL } from './App.tsx';
import { GrantedSkillView } from './Debuffs.tsx';
import { SkillLine } from './SkillTip.tsx';
import { diffCount, diffItems, type DiffRow } from './itemdiff.ts';

const pct = (after: number, before: number) => (before > 0 ? (after / before - 1) * 100 : after > 0 ? 100 : 0);

/** Skill levels gained and lost on the skills the build has points in, with each skill that moves. */
export function SkillPointsLine({ points }: { points: SkillPoints }) {
  if (!points.changes.length) return <div className="deltas meta">No skill points gained or lost.</div>;
  return (
    <div className="deltas skillpoints" title="Levels of skills you have points in, after every bonus and the cap. Points gained on a skill can be taken out of it and spent elsewhere.">
      <b>Skill points</b>
      <span className="up">+{points.gained} gained</span>
      <span className="down">−{points.lost} lost</span>
      {points.changes.map((c) => (
        <span key={c.name} className={c.to > c.from ? 'up' : 'down'} title={`${c.name}: level ${c.from} → ${c.to}`}>
          {c.name} {c.to > c.from ? '+' : '−'}
          {Math.abs(c.to - c.from)}
        </span>
      ))}
    </div>
  );
}

/** What wearing something does to the build's headline numbers; only what moves is listed. */
export function Deltas({ now, after }: { now: Metrics; after: Metrics }) {
  const rows: { label: string; d: number; text: string; title: string }[] = [];
  const add = (label: string, a: number, b: number, percent?: boolean) => {
    const d = a - b;
    const p = pct(a, b);
    if (Math.abs(d) < 0.5 && Math.abs(p) < 0.05) return;
    rows.push({ label, d, text: percent ? `${n(Math.abs(p), 1)}%` : n(Math.abs(d)), title: `${n(b)} → ${n(a)}` });
  };
  add('Your damage', after.own, now.own, true);
  add('Pet damage', after.pets, now.pets, true);
  add('Health', after.health, now.health);
  add('OA', after.oa, now.oa);
  add('DA', after.da, now.da);
  add('Armor', after.armor, now.armor);
  for (const t of RESIST_ORDER) {
    const d = (after.resist[t] ?? 0) - (now.resist[t] ?? 0);
    if (Math.abs(d) > 0.05) rows.push({ label: `${TYPE_LABEL[t] ?? t} resistance`, d, text: n(Math.abs(d)), title: `${n(now.resist[t] ?? 0)}% → ${n(after.resist[t] ?? 0)}%` });
  }
  if (!rows.length) return <div className="deltas meta">No change to damage, health, OA, DA, armor or resistances.</div>;
  return (
    <div className="deltas">
      {rows.map((r) => (
        <span key={r.label} className={r.d > 0 ? 'up' : 'down'} title={r.title}>
          {r.label} {r.d > 0 ? '+' : '−'}
          {r.text}
        </span>
      ))}
    </div>
  );
}

function Head({ it, empty }: { it?: ItemView; empty: string }) {
  if (!it) return <div className="meta">{empty}</div>;
  return (
    <div className="head">
      {it.bitmap && <img className="art" src={tex(it.bitmap)} alt="" loading="lazy" />}
      <h3 className={'rarity-' + it.rarity.toLowerCase()}>{it.name}</h3>
      <div className="meta">
        {it.rarity} · level {it.level}
        {it.set ? ` · ${it.set}` : ''}
      </div>
      {it.awakening && <div className="line awaken">{it.awakening}</div>}
    </div>
  );
}

/** For a ring slot: the ring on the other finger, to list beside the comparison. */
export function besideOf(sim: SimResult, slot: Slot): { item?: ItemView; title: string } | undefined {
  const pair = OTHER_RING[slot];
  return pair && { item: sim.items.find((i) => i.slot === pair), title: `Worn in ${slotWords(pair)} (stays on)` };
}

const MARK: Record<DiffRow['status'], [string, string]> = { same: ['', ''], changed: ['~', '~'], added: ['+', ''], removed: ['', '−'] };
const SAID: Record<DiffRow['status'], string> = { same: 'the same on both', changed: 'different numbers', added: 'added', removed: 'removed' };

interface Cell {
  status: DiffRow['status'];
  line: string;
}
/** Rows of two cells: lines on both items face each other, then what is added runs down the left as what is removed runs down the right. */
function cells(rows: DiffRow[]): [Cell | undefined, Cell | undefined][] {
  const both = rows.filter((r) => r.status === 'same' || r.status === 'changed').map((r): [Cell, Cell] => [{ status: r.status, line: r.next! }, { status: r.status, line: r.current! }]);
  const added = rows.filter((r) => r.status === 'added');
  const removed = rows.filter((r) => r.status === 'removed');
  const rest = Array.from({ length: Math.max(added.length, removed.length) }, (_, i): [Cell | undefined, Cell | undefined] => [added[i] && { status: 'added', line: added[i].next! }, removed[i] && { status: 'removed', line: removed[i].current! }]);
  return [...both, ...rest];
}

/**
 * A new item beside the worn item (or items) it would replace, line against line:
 * what is added, what is removed, and what stays with other numbers.
 */
export function ItemCompare({
  next,
  current,
  currentTitle,
  third,
  thirdTitle,
  beside,
}: {
  next?: ItemView;
  current: ItemView[];
  currentTitle?: string;
  /** Another item for the same slot, listed beside the two with its lines marked against the worn one. */
  third?: ItemView;
  thirdTitle?: string;
  /** What is worn in the slot's twin (the other ring) and stays on: a third column, its lines marked against the new item, so both worn items are compared at once. */
  beside?: { item?: ItemView; title: string };
}) {
  const sections = diffItems(next, current);
  const count = diffCount(sections);
  const skills = (it?: ItemView) => it?.parts.filter((p) => p.skill) ?? [];
  return (
    <div className="itemcompare">
      <div className="sum">
        <span className="up">{count.added} added</span>
        <span className="down">{count.removed} removed</span>
        <span className="chg">{count.changed} changed</span>
        <span className="meta">{count.same} the same</span>
      </div>
      <div className={third || beside ? 'withthird' : undefined} style={third && beside ? { gridTemplateColumns: '2fr 1fr 1fr' } : undefined}>
      <div className="cols">
        <div className="colhead">New</div>
        <div className="colhead">{currentTitle ?? 'Worn now'}</div>
        <Head it={next} empty="Nothing" />
        <Head it={current[0]} empty="Empty slot" />
        {sections.map((s, i) => (
          <Fragment key={i}>
            {s.also && s.role === 'base' && (
              <>
                <div className="also" />
                <div className="also">
                  Also taken off: <Head it={current[s.alsoIndex ?? -1]} empty="" />
                </div>
              </>
            )}
            {s.role !== 'base' && (
              <>
                <h4>{s.nextName ? `${s.role}: ${s.nextName}` : ''}</h4>
                <h4>{s.currentName ? `${s.role}: ${s.currentName}` : ''}</h4>
              </>
            )}
            {cells(s.rows).map(([a, b], j) => (
              <Fragment key={j}>
                {[a, b].map((c, side) => (
                  <div key={side} className={c ? `line ${c.status}` + (c.line.startsWith('Pets:') ? ' pet' : '') : 'line'} title={c && SAID[c.status]}>
                    {c && <i aria-hidden>{MARK[c.status][side]}</i>}
                    {c && <SkillLine text={c.line} />}
                  </div>
                ))}
              </Fragment>
            ))}
          </Fragment>
        ))}
        <div>
          {skills(next).map((p) => (
            <GrantedSkillView key={p.role} skill={p.skill!} />
          ))}
        </div>
        <div>
          {current.flatMap((c) => skills(c).map((p) => <GrantedSkillView key={c.slot + p.role} skill={p.skill!} />))}
        </div>
      </div>
      {third && (
        <div className="thirdcol">
          <div className="colhead">{thirdTitle ?? 'Seen copy'}</div>
          <Head it={third} empty="Nothing" />
          {diffItems(third, current).map((sec, i) => (
            <Fragment key={i}>
              {sec.role !== 'base' && sec.nextName && <h4>{`${sec.role}: ${sec.nextName}`}</h4>}
              {sec.rows
                .filter((r) => r.next)
                .map((r, k) => (
                  <div key={k} className={`line ${r.status}` + (r.next!.startsWith('Pets:') ? ' pet' : '')} title={SAID[r.status] + ' against what is worn'}>
                    <i aria-hidden>{MARK[r.status][0]}</i>
                    <SkillLine text={r.next!} />
                  </div>
                ))}
            </Fragment>
          ))}
          {skills(third).map((p) => (
            <GrantedSkillView key={p.role} skill={p.skill!} />
          ))}
        </div>
      )}
      {beside && (
        <div className="thirdcol">
          <div className="colhead">{beside.title}</div>
          <Head it={beside.item} empty="Empty slot" />
          {/* compared with the new item too: what only this one has, and what it has with other numbers */}
          {beside.item &&
            diffItems(next, [beside.item]).map((sec, i) => (
              <Fragment key={i}>
                {sec.role !== 'base' && sec.currentName && <h4>{`${sec.role}: ${sec.currentName}`}</h4>}
                {sec.rows
                  .filter((r) => r.current)
                  .map((r, k) => (
                    <div key={k} className={`line ${r.status}` + (r.current!.startsWith('Pets:') ? ' pet' : '')} title={r.status === 'removed' ? 'only on this one, not on the new item' : r.status === 'changed' ? 'on the new item with other numbers' : 'the same on the new item'}>
                      <i aria-hidden>{MARK[r.status][1]}</i>
                      <SkillLine text={r.current!} />
                    </div>
                  ))}
              </Fragment>
            ))}
          {skills(beside.item).map((p) => (
            <GrantedSkillView key={p.role} skill={p.skill!} />
          ))}
        </div>
      )}
      </div>
    </div>
  );
}
