import { useEffect, useMemo, useRef, useState } from 'react';
import type { Constellation, DevotionLayout, StarNode } from '../../src/core/layout.ts';
import type { Build } from '../../src/core/engine/types.ts';
import type { SimResult } from '../../src/core/engine/sim.ts';
import { api, tex } from './api.ts';
import { points, setPoints } from './SkillTree.tsx';
import { PET_SUMMON_CLASS } from '../../src/core/devosearch.ts';
import { DevotionList, PowerInfo } from './DevotionList.tsx';
import { useKept } from './kept.ts';

const STAR = 64; // star buttons are 64 px squares in the game's layout
const MAX_POINTS = 55;
const AFFINITY_COLOR: Record<string, string> = { Ascendant: '#cc80ff', Chaos: '#ff5980', Eldritch: '#a6ff33', Order: '#ffb366', Primordial: '#99c8eb' };

interface View {
  x: number;
  y: number;
  k: number;
}

export function Devotions({ build, sim, onChange }: { build: Build; sim: SimResult; onChange: (fn: (b: Build) => void) => void }) {
  const [layout, setLayout] = useState<DevotionLayout>();
  const [error, setError] = useState('');
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 0.3 });
  const [hover, setHover] = useState<{ c: Constellation; s?: StarNode }>();
  const [find, setFind] = useState('');
  /** The map, or the constellations as a list to search. */
  const [mode, setMode] = useKept<string>('devo.view', 'map', (v) => v === 'map' || v === 'list');
  /** A constellation to show once the map is back. */
  const [show, setShow] = useState<Constellation>();
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ px: number; py: number; x: number; y: number } | undefined>(undefined);

  useEffect(() => {
    let gone = false;
    api
      .devotions()
      .then((l) => !gone && setLayout(l))
      .catch((e) => !gone && setError((e as Error).message));
    return () => {
      gone = true;
    };
  }, []);

  const bounds = useMemo(() => {
    if (!layout || !layout.constellations.length) return { x0: 0, y0: 0, w: 1, h: 1 };
    const xs = layout.constellations.flatMap((c) => c.stars.map((s) => s.x));
    const ys = layout.constellations.flatMap((c) => c.stars.map((s) => s.y));
    const pad = 300;
    const x0 = Math.min(...xs) - pad;
    const y0 = Math.min(...ys) - pad;
    return { x0, y0, w: Math.max(...xs) + STAR + pad - x0, h: Math.max(...ys) + STAR + pad - y0 };
  }, [layout]);

  // start centred on the middle of the map
  useEffect(() => {
    const el = box.current;
    if (!el || !layout) return;
    const k = 0.3;
    setView({ k, x: el.clientWidth / 2 - (bounds.w / 2) * k, y: el.clientHeight / 2 - (bounds.h / 2) * k });
  }, [layout, bounds, mode]);

  // zoom on the wheel without also scrolling the page (needs a non-passive listener)
  const zoomRef = useRef<(factor: number, cx?: number, cy?: number) => void>(() => {});
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomRef.current(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [layout, mode]);

  const powers = sim.skills.filter((s) => s.power);
  const bindable = sim.skills.filter((s) => s.bindable);
  /** Records of the powers the game lets sit on a pet summon. */
  const onPets = useMemo(() => new Set((layout?.constellations ?? []).flatMap((c) => c.stars.filter((s) => s.powerOnPets).map((s) => s.record.toLowerCase()))), [layout]);
  /** Bind a power to a skill ('' unbinds). A skill holds one power, so whatever was on it comes off. */
  const bind = (power: string, skill: string) =>
    onChange((b) => {
      for (const [k, v] of Object.entries(b.bindings)) if (k.toLowerCase() === power.toLowerCase() || (skill && v.toLowerCase() === skill.toLowerCase())) delete b.bindings[k];
      if (skill) b.bindings[power] = skill;
    });
  const taken = (s: StarNode) => points(build, s.record) > 0;
  const state = useMemo(() => {
    const have: Record<string, number> = {};
    let used = 0;
    const unmet: { c: Constellation; missing: string }[] = [];
    if (!layout) return { have, used, unmet };
    for (const c of layout.constellations) {
      const n = c.stars.filter(taken).length;
      used += n;
      if (n === c.stars.length) for (const [a, v] of Object.entries(c.grants)) have[a] = (have[a] ?? 0) + v;
    }
    for (const c of layout.constellations) {
      if (!c.stars.some(taken)) continue;
      // a finished constellation's own affinity counts toward keeping it, as in the game
      const missing = Object.entries(c.requires)
        .filter(([a, v]) => (have[a] ?? 0) < v)
        .map(([a, v]) => `${v} ${a}`);
      if (missing.length) unmet.push({ c, missing: missing.join(', ') });
    }
    return { have, used, unmet };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, build]);

  // after the centring above, once the map is drawn again
  useEffect(() => {
    if (mode !== 'map' || !show || !box.current) return;
    goToRef.current(show);
    setShow(undefined);
  }, [mode, show]);
  const goToRef = useRef<(c: Constellation) => void>(() => {});

  if (error) return <div className="banner bad">{error}</div>;
  if (!layout) return <div className="meta">Loading the devotion map…</div>;

  const setStar = (b: Build, star: StarNode, on: boolean) => {
    if (points(b, star.record) > 0 === on) return;
    setPoints(b, star.record, on ? 1 : 0);
    if (star.power) {
      if (on) b.devotionLevels[star.record] = star.powerMaxLevel ?? 1;
      else {
        delete b.devotionLevels[star.record];
        for (const [k, v] of Object.entries(b.bindings)) if (k === star.record || v === star.record) delete b.bindings[k];
      }
    }
  };
  const setAll = (c: Constellation, on: boolean) => onChange((b) => c.stars.forEach((s) => setStar(b, s, on)));
  const toggle = (c: Constellation, i: number) => {
    const s = c.stars[i];
    onChange((b) => {
      const set = (star: StarNode, on: boolean) => setStar(b, star, on);
      if (points(b, s.record) > 0) {
        // dropping a star drops every star that hangs off it
        const drop = new Set([i]);
        for (let again = true; again; ) {
          again = false;
          c.stars.forEach((x, j) => {
            if (!drop.has(j) && x.after !== undefined && drop.has(x.after)) {
              drop.add(j);
              again = true;
            }
          });
        }
        for (const j of drop) set(c.stars[j], false);
      } else {
        // taking a star takes the stars leading up to it
        for (let j: number | undefined = i, guard = 0; j !== undefined && c.stars[j] && guard < c.stars.length; j = c.stars[j].after, guard++) set(c.stars[j], true);
      }
    });
  };

  const zoom = (factor: number, cx?: number, cy?: number) => {
    const el = box.current;
    if (!el) return;
    const px = cx ?? el.clientWidth / 2;
    const py = cy ?? el.clientHeight / 2;
    setView((v) => {
      const k = Math.max(0.12, Math.min(1.5, v.k * factor));
      return { k, x: px - ((px - v.x) / v.k) * k, y: py - ((py - v.y) / v.k) * k };
    });
  };
  zoomRef.current = zoom;
  const goTo = (c: Constellation) => {
    const el = box.current;
    if (!el) return;
    const k = Math.max(view.k, 0.7);
    const cx = c.stars.reduce((a, s) => a + s.x, 0) / c.stars.length + STAR / 2 - bounds.x0;
    const cy = c.stars.reduce((a, s) => a + s.y, 0) / c.stars.length + STAR / 2 - bounds.y0;
    setView({ k, x: el.clientWidth / 2 - cx * k, y: el.clientHeight / 2 - cy * k });
    setHover({ c });
  };
  goToRef.current = goTo;

  const q = find.trim().toLowerCase();
  const matches = q ? layout.constellations.filter((c) => c.name.toLowerCase().includes(q) || c.stars.some((s) => s.power?.toLowerCase().includes(q) || s.powerDescription?.toLowerCase().includes(q) || s.powerLines?.some((l) => l.toLowerCase().includes(q)) || s.lines.some((l) => l.toLowerCase().includes(q)) || s.petLines.some((l) => l.toLowerCase().includes(q)))) : [];
  const matchSet = new Set(matches);

  return (
    <div className="devo">
      {mode === 'list' ? (
        <DevotionList
          layout={layout}
          colors={AFFINITY_COLOR}
          have={state.have}
          taken={taken}
          onToggle={toggle}
          onAll={setAll}
          onShow={(c) => {
            setShow(c);
            setMode('map');
          }}
        />
      ) : (
      <div
        className="devomap"
        ref={box}
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          drag.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          setView((v) => ({ ...v, x: d.x + e.clientX - d.px, y: d.y + e.clientY - d.py }));
        }}
        onPointerUp={() => (drag.current = undefined)}
        onPointerCancel={() => (drag.current = undefined)}
      >
        <div className="devoworld" style={{ width: bounds.w, height: bounds.h, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
          {layout.constellations.map((c, ci) => {
            const n = c.stars.filter(taken).length;
            return c.image ? <img key={ci} className={'conart' + (n ? ' lit' : '') + (n === c.stars.length ? ' done' : '') + (matchSet.has(c) ? ' match' : '')} src={tex(c.image)} alt="" loading="lazy" draggable={false} style={{ left: c.x - bounds.x0, top: c.y - bounds.y0 }} /> : null;
          })}
          <svg className="devolinks" width={bounds.w} height={bounds.h}>
            {layout.constellations.flatMap((c, ci) =>
              c.stars.map((s, si) => {
                if (s.after === undefined) return null;
                const p = c.stars[s.after];
                if (!p) return null;
                const on = taken(s) && taken(p);
                return <line key={`${ci}-${si}`} x1={p.x + STAR / 2 - bounds.x0} y1={p.y + STAR / 2 - bounds.y0} x2={s.x + STAR / 2 - bounds.x0} y2={s.y + STAR / 2 - bounds.y0} className={on ? 'on' : ''} />;
              }),
            )}
          </svg>
          {layout.constellations.flatMap((c, ci) =>
            c.stars.map((s, si) => (
              <button
                key={`${ci}-${si}`}
                className={'star' + (taken(s) ? ' on' : '') + (s.power ? ' power' : '') + (matchSet.has(c) ? ' match' : '')}
                style={{ left: s.x - bounds.x0, top: s.y - bounds.y0 }}
                aria-label={`${c.name} star ${si + 1}${s.power ? ', ' + s.power : ''}${taken(s) ? ', taken' : ''}`}
                aria-pressed={taken(s)}
                onMouseEnter={() => setHover({ c, s })}
                onFocus={() => setHover({ c, s })}
                onClick={() => toggle(c, si)}
              >
                {s.power && s.icon ? <img src={tex(s.icon)} alt="" draggable={false} /> : <i />}
              </button>
            )),
          )}
          {layout.constellations.map((c, ci) => {
            const cx = c.stars.reduce((a, s) => a + s.x, 0) / c.stars.length + STAR / 2 - bounds.x0;
            const top = Math.max(...c.stars.map((s) => s.y)) + STAR + 6 - bounds.y0;
            return (
              <div key={ci} className={'conname' + (c.stars.some(taken) ? ' lit' : '')} style={{ left: cx, top }}>
                {c.name}
              </div>
            );
          })}
        </div>
        <div className="devozoom">
          <button aria-label="Zoom in" onClick={() => zoom(1.3)}>
            +
          </button>
          <button aria-label="Zoom out" onClick={() => zoom(1 / 1.3)}>
            −
          </button>
        </div>
      </div>
      )}
      <aside className="panel devoside">
        <div className="chips devoview" role="group" aria-label="How the constellations are shown">
          <button className={mode === 'map' ? 'on' : ''} aria-pressed={mode === 'map'} onClick={() => setMode('map')}>
            Map
          </button>
          <button className={mode === 'list' ? 'on' : ''} aria-pressed={mode === 'list'} onClick={() => setMode('list')}>
            List and search
          </button>
        </div>
        <h3>Devotion</h3>
        <div className={'big' + (state.used > MAX_POINTS ? ' over' : '')}>
          {state.used} <small>of {MAX_POINTS} points</small>
        </div>
        <div className="affin">
          {layout.affinities.map((a) => (
            <span key={a} style={{ color: AFFINITY_COLOR[a] }}>
              {state.have[a] ?? 0} <small>{a}</small>
            </span>
          ))}
        </div>
        <div className="meta">Affinity comes from finished constellations. The order you would have to take them in is not checked.</div>
        {state.unmet.map(({ c, missing }) => (
          <button key={c.name + missing} className="line warn linkish" onClick={() => goTo(c)}>
            {c.name} needs {missing}
          </button>
        ))}
        {powers.length > 0 && (
          <div className="powers">
            <h4>Celestial powers</h4>
            {powers.map((p) => (
              <label key={p.record} className={p.power?.boundTo ? '' : 'unboundrow'}>
                <span>
                  {p.name} <small>level {p.level}</small>
                </span>
                <select aria-label={`Skill ${p.name} is bound to`} value={p.power?.boundTo ?? ''} onChange={(e) => bind(p.record, e.target.value)}>
                  <option value="">not bound (never fires)</option>
                  {bindable.map((s) => {
                    const summon = PET_SUMMON_CLASS.test(s.cls);
                    const fits = !summon || onPets.has(p.record.toLowerCase());
                    return (
                      <option key={s.record} value={s.record} disabled={!fits && p.power?.boundTo !== s.record}>
                        {s.name}
                        {s.group === 'Granted by items' ? ' (item)' : ''}
                        {summon ? (fits ? ' (pet summon)' : ' (pet summon: not for this power)') : ''}
                      </option>
                    );
                  })}
                </select>
              </label>
            ))}
            <div className="meta">A power only fires through the skill it is bound to. A skill holds one power. On a pet summon the pet sets it off, and only some powers can go there.</div>
          </div>
        )}
        {mode === 'map' && <input className="search" placeholder="Find a constellation, power or bonus…" value={find} onChange={(e) => setFind(e.target.value)} />}
        {mode === 'map' && q && (
          <div className="found">
            {matches.slice(0, 30).map((c, i) => (
              <button key={i} className="linkish" onClick={() => goTo(c)}>
                {c.name}
              </button>
            ))}
            {!matches.length && <span className="meta">Nothing matches.</span>}
          </div>
        )}
        {mode === 'list' ? null : hover ? (
          <div className="devoinfo">
            <h3>{hover.c.name}</h3>
            <div className="meta">
              {Object.keys(hover.c.requires).length ? 'Needs ' + Object.entries(hover.c.requires).map(([a, v]) => `${v} ${a}`).join(', ') : 'No requirement'}
              {Object.keys(hover.c.grants).length ? ' · gives ' + Object.entries(hover.c.grants).map(([a, v]) => `${v} ${a}`).join(', ') : ''}
            </div>
            {hover.c.stars.map((s, i) => (
              <div key={i} className={'starinfo' + (s === hover.s ? ' cur' : '') + (taken(s) ? ' on' : '')}>
                <b>{i + 1}</b>
                <div>
                  {s.power && <PowerInfo star={s} />}
                  {s.lines.map((l, j) => (
                    <div key={j} className="line">
                      {l}
                    </div>
                  ))}
                  {s.petLines.map((l, j) => (
                    <div key={'p' + j} className="line pet">
                      Pets: {l}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="meta">Drag to move, scroll to zoom. Click a star to take it (and the stars before it); click again to drop it.</div>
        )}
      </aside>
    </div>
  );
}
