import { useEffect, useMemo, useState } from 'react';
import type { Build } from '../../src/core/engine/types.ts';
import type { MasteryLayout } from '../../src/core/layout.ts';
import type { OverCap, SkillMove } from '../../src/core/priority.ts';
import { api } from './api.ts';
import { movesText } from './FoundItems.tsx';
import { points } from './SkillTree.tsx';

interface State {
  over: OverCap[];
  moves: SkillMove[];
  left: number;
  skills?: Record<string, number>;
}

/**
 * The build's skill priority list: where points go when gear takes another skill past its cap.
 * Shows the points that are past a cap now and what the list would do with them.
 */
export function SkillPriority({ build, onChange }: { build: Build; onChange: (fn: (b: Build) => void) => void }) {
  const [layouts, setLayouts] = useState<MasteryLayout[]>([]);
  const [state, setState] = useState<State>();
  const [open, setOpen] = useState(false);
  const list = build.skillPriority ?? [];
  useEffect(() => {
    let gone = false;
    api.masteries().then((l) => !gone && setLayouts(l)).catch(() => undefined);
    return () => {
      gone = true;
    };
  }, []);
  useEffect(() => {
    let gone = false;
    // what was worked out for the build as it was is no longer true: nothing is offered until the new answer is in
    setState(undefined);
    api
      .priority(build)
      .then((s) => !gone && setState(s))
      .catch(() => !gone && setState(undefined));
    return () => {
      gone = true;
    };
  }, [build]);

  // every skill of the classes the build has, and the class bars themselves
  const choices = useMemo(() => {
    const out: { record: string; name: string; cls: string }[] = [];
    for (const l of layouts) {
      if (points(build, l.record.toLowerCase()) <= 0 && points(build, l.record) <= 0) continue;
      out.push({ record: l.record, name: `${l.name} mastery`, cls: l.name });
      for (const s of l.skills) out.push({ record: s.record, name: s.name, cls: l.name });
    }
    return out;
  }, [layouts, build]);
  const nameOf = (record: string) => {
    const r = record.toLowerCase();
    for (const l of layouts) {
      if (l.record.toLowerCase() === r) return { name: `${l.name} mastery`, cls: l.name };
      const s = l.skills.find((x) => x.record.toLowerCase() === r);
      if (s) return { name: s.name, cls: l.name };
    }
    return { name: record.split('/').pop() ?? record, cls: '' };
  };
  const listed = new Set(list.map((r) => r.toLowerCase()));
  const set = (next: string[]) => onChange((b) => void (b.skillPriority = next));
  const move = (i: number, by: number) => {
    const next = [...list];
    const [x] = next.splice(i, 1);
    next.splice(i + by, 0, x);
    set(next);
  };
  const overTotal = state?.over.reduce((a, o) => a + o.points, 0) ?? 0;

  return (
    <section className="panel priority">
      <button className="row head" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <b>{open ? '▾' : '▸'} Skill priority</b>
        <span className="meta">
          {list.length ? `${list.length} ${list.length === 1 ? 'skill' : 'skills'} listed` : 'no list yet'}
          {overTotal > 0 && ` · ${overTotal} ${overTotal === 1 ? 'point is' : 'points are'} past a cap`}
        </span>
      </button>
      {overTotal > 0 && state && (
        <div className="banner">
          Gear takes {state.over.map((o) => `${o.name} ${o.points} past its cap`).join(', ')}: those points do nothing where they are.{' '}
          {state.moves.length > 0 ? (
            <>
              Your list would move {movesText(state.moves)}
              {state.left > 0 && ` (${state.left} found no room)`}.{' '}
              <button className="ghost" onClick={() => state.skills && onChange((b) => void (b.skills = state.skills!))}>
                Move them now
              </button>
            </>
          ) : list.length ? (
            'Nothing on your list has room for them.'
          ) : (
            'List the skills they should go to.'
          )}
        </div>
      )}
      {open && (
        <div className="body">
          <div className="meta">
            When gear takes a skill past its cap, the points that wastes go to these skills, first to last, each up to what it can hold. Items you own are judged with the points moved. Only points past a cap move; nothing else is taken from any skill, and a skill must be open (its mastery high enough, and for a modifier a point in the skill it changes).
          </div>
          <ol>
            {list.map((r, i) => {
              const n = nameOf(r);
              return (
                <li key={r}>
                  <span className="name">
                    {n.name} <span className="cls">{n.cls}</span>
                  </span>
                  <button className="ghost" aria-label={`Move ${n.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>
                    ↑
                  </button>
                  <button className="ghost" aria-label={`Move ${n.name} down`} disabled={i === list.length - 1} onClick={() => move(i, 1)}>
                    ↓
                  </button>
                  <button className="ghost" aria-label={`Take ${n.name} off the list`} onClick={() => set(list.filter((_, j) => j !== i))}>
                    ×
                  </button>
                </li>
              );
            })}
          </ol>
          <select
            aria-label="Add a skill to the priority list"
            value=""
            onChange={(e) => {
              if (e.target.value) set([...list, e.target.value]);
            }}
          >
            <option value="">+ add a skill…</option>
            {[...new Set(choices.map((c) => c.cls))].map((cls) => (
              <optgroup key={cls} label={cls}>
                {choices
                  .filter((c) => c.cls === cls && !listed.has(c.record.toLowerCase()))
                  .map((c) => (
                    <option key={c.record} value={c.record}>
                      {c.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </div>
      )}
    </section>
  );
}
