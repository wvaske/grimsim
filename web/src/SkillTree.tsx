import { Fragment, useEffect, useMemo, useState } from 'react';
import type { MasteryLayout, SkillNode } from '../../src/core/layout.ts';
import { skillLinks } from '../../src/core/skilllinks.ts';
import type { SimResult } from '../../src/core/engine/sim.ts';
import type { Build } from '../../src/core/engine/types.ts';
import { api, tex } from './api.ts';

/** Points in a skill, whatever the case of the key the save used. */
export function points(build: Build, record: string): number {
  if (build.skills[record] !== undefined) return build.skills[record];
  const k = Object.keys(build.skills).find((x) => x.toLowerCase() === record);
  return k ? build.skills[k] : 0;
}
export function setPoints(build: Build, record: string, value: number): void {
  for (const k of Object.keys(build.skills)) if (k.toLowerCase() === record) delete build.skills[k];
  if (value > 0) build.skills[record] = value;
}

const PANEL_W = 983;
const PANEL_H = 605;
export function SkillTree({ build, sim, onChange, onDetail }: { build: Build; sim: SimResult; onChange: (fn: (b: Build) => void) => void; onDetail?: (record: string) => void }) {
  const [layouts, setLayouts] = useState<MasteryLayout[]>([]);
  const [error, setError] = useState('');
  const [tab, setTab] = useState(0);
  const [hover, setHover] = useState<SkillNode>();

  useEffect(() => {
    api.masteries().then(setLayouts).catch((e) => setError((e as Error).message));
  }, []);

  const mine = useMemo(() => layouts.filter((l) => points(build, l.record) > 0), [layouts, build]);
  const others = layouts.filter((l) => !mine.includes(l));
  const m = mine[Math.min(tab, mine.length - 1)];
  const simByRecord = useMemo(() => new Map(sim.skills.map((s) => [s.record.toLowerCase(), s])), [sim]);
  const spent = useMemo(() => {
    let n = 0;
    for (const l of layouts) {
      n += points(build, l.record);
      for (const s of l.skills) n += points(build, s.record);
    }
    return n;
  }, [layouts, build]);

  const links = useMemo(() => (m ? skillLinks(m.skills) : []), [m]);

  if (error) return <div className="banner bad">{error}</div>;
  if (!layouts.length) return null;

  const mastery = m ? points(build, m.record) : 0;
  /** The lowest mastery level the allocated skills allow. */
  const floor = m ? Math.max(1, ...m.skills.filter((s) => points(build, s.record) > 0).map((s) => s.masteryLevel)) : 1;

  const why = (s: SkillNode): string | undefined => {
    if (mastery < s.masteryLevel) return `Needs mastery level ${s.masteryLevel}`;
    if (s.parent && points(build, s.parent) < 1) return `Needs a point in ${m?.skills.find((x) => x.record === s.parent)?.name ?? 'its base skill'} first`;
    return undefined;
  };
  const bump = (s: SkillNode, by: number) => {
    const cur = points(build, s.record);
    if (by > 0 && why(s)) return;
    const next = Math.max(0, Math.min(s.maxLevel, cur + by));
    if (next === cur) return;
    onChange((b) => {
      setPoints(b, s.record, next);
      // a modifier cannot stay without its base skill
      if (next === 0 && m) for (const c of m.skills) if (c.parent === s.record) setPoints(b, c.record, 0);
    });
  };
  const setMastery = (l: MasteryLayout, level: number, min = 1) => {
    const next = Math.max(min, Math.min(l.maxLevel, level));
    if (next !== points(build, l.record)) onChange((b) => setPoints(b, l.record, next));
  };
  const removeMastery = (l: MasteryLayout) =>
    onChange((b) => {
      setPoints(b, l.record, 0);
      for (const s of l.skills) setPoints(b, s.record, 0);
    });

  const info = hover && m?.skills.includes(hover) ? hover : undefined;
  const infoSim = info && simByRecord.get(info.record);
  return (
    <section className="panel tree">
      <div className="treebar">
        {mine.map((l, i) => (
          <button key={l.record} className={l === m ? 'on' : ''} onClick={() => setTab(i)}>
            {l.name} · {points(build, l.record)}
          </button>
        ))}
        {mine.length < 2 && (
          <select
            value=""
            aria-label="Add a mastery"
            onChange={(e) => {
              const l = layouts.find((x) => x.record === e.target.value);
              if (l) {
                setMastery(l, 1);
                setTab(mine.length);
              }
            }}
          >
            <option value="">+ add a mastery…</option>
            {others.map((l) => (
              <option key={l.record} value={l.record}>
                {l.name}
              </option>
            ))}
          </select>
        )}
        <span className="meta">Skill points spent: {spent}</span>
        <span className="meta">Click adds a point, right-click removes one, Shift does five at a time. The Σ on a skill you have shows it with all its modifiers.</span>
      </div>
      {m && (
        <div className="treewrap">
          <div className="treepanel" style={{ width: PANEL_W, height: PANEL_H, backgroundImage: m.background ? `url(${tex(m.background)})` : undefined }} onContextMenu={(e) => e.preventDefault()}>
            {m.bar.image && (
              <div className="masterybar" style={{ left: m.bar.x, top: m.bar.y }}>
                <img src={tex(m.bar.image)} alt="" style={{ clipPath: `inset(0 ${100 - (mastery / m.maxLevel) * 100}% 0 0)` }} />
              </div>
            )}
            <div className="masterybox">
              <button aria-label="Lower mastery" disabled={mastery <= floor} onClick={(e) => setMastery(m, mastery - (e.shiftKey ? 5 : 1), floor)}>
                −
              </button>
              <b title={`Mastery level, at least ${floor} for the skills taken`}>
                {mastery}/{m.maxLevel}
              </b>
              <button aria-label="Raise mastery" disabled={mastery >= m.maxLevel} onClick={(e) => setMastery(m, mastery + (e.shiftKey ? 5 : 1), floor)}>
                +
              </button>
            </div>
            <svg className="skilllinks" width={PANEL_W} height={PANEL_H} aria-hidden="true">
              {links.map((l) => {
                const on = points(build, l.base.record) > 0 && points(build, l.to.record) > 0;
                const ready = !on && points(build, l.base.record) > 0;
                return <line key={l.to.record} className={on ? 'on' : ready ? 'ready' : ''} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />;
              })}
            </svg>
            {m.skills.map((s) => {
              const base = points(build, s.record);
              const total = simByRecord.get(s.record)?.level ?? base;
              const blocked = why(s);
              const inSim = simByRecord.get(s.record);
              const canDetail = !!onDetail && !!inSim && (!!inSim.totals || !!inSim.parentRecord);
              return (
                <Fragment key={s.record}>
                <button
                  className={'skillbtn' + (s.circular ? ' round' : '') + (base > 0 ? ' has' : '') + (blocked ? ' locked' : '') + (base >= s.maxLevel ? ' full' : '')}
                  style={{ left: s.x, top: s.y }}
                  aria-label={`${s.name}, ${base} of ${s.maxLevel}${blocked ? ', ' + blocked : ''}`}
                  onMouseEnter={() => setHover(s)}
                  onFocus={() => setHover(s)}
                  onClick={(e) => bump(s, e.shiftKey ? 5 : 1)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    bump(s, e.shiftKey ? -5 : -1);
                  }}
                >
                  {s.icon && <img src={tex(s.icon)} alt="" draggable={false} />}
                  <span className={'lvl' + (total > base ? ' plus' : '')}>
                    {total > base ? total : base}/{s.maxLevel}
                  </span>
                </button>
                {canDetail && (
                  <button className="skilltotal" style={{ left: s.x + 29, top: s.y - 7 }} title={`${s.name}: totals with every modifier`} aria-label={`${s.name}: totals with every modifier`} onMouseEnter={() => setHover(s)} onClick={() => onDetail!(s.record)}>
                    Σ
                  </button>
                )}
                </Fragment>
              );
            })}
          </div>
          <aside className="treeinfo">
            {info ? (
              <>
                <h3>{info.name}</h3>
                <div className="meta">
                  {points(build, info.record)} of {info.maxLevel} points
                  {infoSim && infoSim.level > points(build, info.record) ? ` · level ${infoSim.level} with bonuses` : ''}
                  {info.ultimateLevel > info.maxLevel ? ` · up to ${info.ultimateLevel} with bonuses` : ''}
                </div>
                {why(info) && <div className="line warn">{why(info)}</div>}
                {onDetail && infoSim && (infoSim.totals || infoSim.parentRecord) && (
                  <button className="link" onClick={() => onDetail(info.record)}>
                    {infoSim.parentRecord ? `Totals of ${infoSim.parent} with its modifiers` : 'Totals with its modifiers'}
                  </button>
                )}
                <p>{info.description}</p>
                {infoSim?.lines.map((l, i) => (
                  <div key={i} className="line">
                    {l}
                  </div>
                ))}
                {infoSim?.petLines.map((l, i) => (
                  <div key={'p' + i} className="line pet">
                    Pets: {l}
                  </div>
                ))}
                {!infoSim && (
                  <>
                    <h4>With one point</h4>
                    {info.preview.map((l, i) => (
                      <div key={i} className="line">
                        {l}
                      </div>
                    ))}
                    {info.petPreview.map((l, i) => (
                      <div key={'p' + i} className="line pet">
                        Pets: {l}
                      </div>
                    ))}
                    {!info.preview.length && !info.petPreview.length && <div className="meta">No numbers of its own.</div>}
                  </>
                )}
              </>
            ) : (
              <div className="meta">Point at a skill to see what it does.</div>
            )}
            <button className="ghost" onClick={() => removeMastery(m)}>
              Remove {m.name} and its skills
            </button>
          </aside>
        </div>
      )}
      {!m && <div className="meta">This character has no mastery yet. Add one above.</div>}
    </section>
  );
}
