import { useMemo } from 'react';
import type { Constellation, DevotionLayout, PowerKind, StarNode } from '../../src/core/layout.ts';
import { DEVO_SCOPE_LABEL, DEVO_SCOPES, devoAttr, devoAttrOptions, searchDevotions, type DevoMode, type DevoQuery, type DevoScope } from '../../src/core/devosearch.ts';
import { GROUPS, parseTerms } from '../../src/core/itemattrs.ts';
import { tex } from './api.ts';
import { useKept } from './kept.ts';
import { AttrPicker } from './AttrPicker.tsx';

interface Row {
  /** What is typed: the name of an attribute. */
  name: string;
  where: DevoScope | '';
  min: string;
  max: string;
  mode: DevoMode;
}
const MODES: DevoMode[] = ['and', 'or', 'not'];
const POWERS: [NonNullable<DevoQuery['power']>, string][] = [
  ['any', 'has a power'],
  ['attack', 'attack'],
  ['buff', 'buff or heal'],
  ['summon', 'summon'],
  ['none', 'no power'],
];
const KIND_LABEL: Record<PowerKind, string> = { attack: 'attack', buff: 'buff or heal', summon: 'summon' };
const number = (s: string) => (s !== '' && Number.isFinite(Number(s)) ? Number(s) : undefined);
const fmt = (v: number) => String(Math.round(v * 100) / 100);

/** What a celestial power is: the game's words for it and its numbers at its highest level. */
export function PowerInfo({ star, mark }: { star: StarNode; mark?: (base: string, l: string) => string }) {
  const cls = mark ?? ((base: string) => base);
  return (
    <div className="powerinfo">
      <div className="line skillbonus">
        {star.icon && <img src={tex(star.icon)} alt="" />}
        Celestial power: {star.power}
        {star.powerKind && <small> · {KIND_LABEL[star.powerKind]}</small>}
      </div>
      {star.powerDescription && <div className={cls('line told', star.powerDescription)}>{star.powerDescription}</div>}
      <div className={star.powerOnPets ? 'line pet' : 'meta'}>{star.powerOnPets ? 'Can be bound to a pet summon: the pet sets it off.' : 'Cannot be bound to a pet summon.'}</div>
      {!!star.powerLines?.length && <div className="meta">At level {star.powerMaxLevel}, its highest:</div>}
      {star.powerLines?.map((l, j) => (
        <div key={j} className={cls('line', l)}>
          {l}
        </div>
      ))}
      {star.powerPetLines?.map((l, j) => (
        <div key={'p' + j} className={cls('line pet', l)}>
          Pets: {l}
        </div>
      ))}
    </div>
  );
}

export interface DevotionListProps {
  layout: DevotionLayout;
  colors: Record<string, string>;
  /** Affinity the character has now, from its finished constellations. */
  have: Record<string, number>;
  taken: (s: StarNode) => boolean;
  /** Take or drop one star, with the stars it needs or that hang off it. */
  onToggle: (c: Constellation, star: number) => void;
  /** Take every star of a constellation, or drop them all. */
  onAll: (c: Constellation, on: boolean) => void;
  onShow: (c: Constellation) => void;
}

/** The constellations as a list that can be searched like the item database, and picked from. */
export function DevotionList({ layout, colors, have, taken, onToggle, onAll, onShow }: DevotionListProps) {
  const [text, setText] = useKept('devo.text', '', (v) => typeof v === 'string');
  const [power, setPower] = useKept<string>('devo.power', '', (v) => typeof v === 'string');
  const [onPets, setOnPets] = useKept('devo.onPets', false, (v) => typeof v === 'boolean');
  const [gives, setGives] = useKept<string[]>('devo.gives', [], Array.isArray);
  const [afford, setAfford] = useKept('devo.afford', false, (v) => typeof v === 'boolean');
  const [state, setState] = useKept<string>('devo.state', '', (v) => typeof v === 'string');
  const [maxPoints, setMaxPoints] = useKept('devo.maxPoints', '', (v) => typeof v === 'string');
  const [rows, setRows] = useKept<Row[]>('devo.rows', [], Array.isArray);
  /** "" for the usual order, "name", "points", "attr:<row>" or "per:<row>". */
  const [sortBy, setSortBy] = useKept('devo.sortBy', '', (v) => typeof v === 'string');
  const [asc, setAsc] = useKept('devo.asc', false, (v) => typeof v === 'boolean');

  const options = useMemo(() => devoAttrOptions(layout.constellations), [layout]);
  const byName = useMemo(() => new Map(options.map((o) => [o.label.toLowerCase(), o])), [options]);
  const byId = useMemo(() => new Map(options.map((o) => [o.id, o])), [options]);
  const known = (r: Row) => byName.get(r.name.trim().toLowerCase());

  const query = useMemo<DevoQuery>(() => {
    const picked = /^(attr|per):/.test(sortBy) ? rows[Number(sortBy.split(':')[1])] : undefined;
    const sort: DevoQuery['sort'] =
      picked && known(picked) ? { by: sortBy.startsWith('per:') ? 'perPoint' : 'attr', id: known(picked)!.id, where: picked.where || undefined, asc } : sortBy === 'name' || sortBy === 'points' ? { by: sortBy, asc: sortBy === 'name' ? !asc : asc } : undefined;
    return {
      text,
      attrs: rows.filter(known).map((r) => ({ id: known(r)!.id, where: r.where || undefined, min: number(r.min), max: number(r.max), mode: r.mode })),
      power: (power || undefined) as DevoQuery['power'],
      onPets: onPets || undefined,
      gives: gives.length ? gives : undefined,
      afford: afford ? have : undefined,
      maxPoints: number(maxPoints),
      taken: state === 'taken' ? true : state === 'free' ? false : undefined,
      sort,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, rows, byName, power, onPets, gives, afford, have, maxPoints, state, sortBy, asc]);
  const count = (c: Constellation) => c.stars.filter(taken).length;
  const found = searchDevotions(layout.constellations, query, count);

  const setRow = (i: number, change: Partial<Row>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...change } : x)));
  const removeRow = (i: number) => {
    setRows(rows.filter((_, j) => j !== i));
    const m = sortBy.match(/^(attr|per):(\d+)$/);
    if (m) setSortBy(Number(m[2]) === i ? '' : Number(m[2]) > i ? `${m[1]}:${Number(m[2]) - 1}` : sortBy);
  };
  const filtered = !!(text || power || onPets || gives.length || afford || state || maxPoints || rows.length);
  const clear = () => {
    setText('');
    setPower('');
    setOnPets(false);
    setGives([]);
    setAfford(false);
    setState('');
    setMaxPoints('');
    setRows([]);
    setSortBy('');
    setAsc(false);
  };
  const shown = (query.attrs ?? []).filter((f) => f.mode !== 'not');
  const terms = useMemo(() => parseTerms(text).filter((t) => !t.not).flatMap((t) => t.any), [text]);
  const line = (base: string, l: string) => base + (terms.some((t) => l.toLowerCase().includes(t)) ? ' found' : '');
  const affinity = (o: Record<string, number>) =>
    Object.entries(o).map(([a, v], i) => (
      <span key={a} style={{ color: colors[a] }}>
        {i ? ', ' : ''}
        {v} {a}
      </span>
    ));

  return (
    <div className="itemdb devolist">
      <aside className="panel">
        <h3>
          Find constellations
          {filtered && (
            <button className="ghost clear" onClick={clear}>
              Clear all
            </button>
          )}
        </h3>
        <input className="search" placeholder="Name, power, or any text on a star…" aria-label="Search text" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="hint">
          Every word must be found. <code>"fire resistance"</code> keeps words together, <code>burn|frostburn</code> takes either, <code>-pets</code> leaves out.
        </div>
        <h4>Celestial power</h4>
        <div className="chips">
          {POWERS.map(([id, label]) => (
            <button key={id} className={power === id ? 'on' : ''} aria-pressed={power === id} onClick={() => setPower(power === id ? '' : id)}>
              {label}
            </button>
          ))}
        </div>
        <label className="picker ownedonly" title="Only constellations whose celestial power the game lets you bind to a skill that summons a pet. The pet then sets the power off.">
          <input type="checkbox" checked={onPets} onChange={(e) => setOnPets(e.target.checked)} />
          <span>Only powers that can go on a pet summon</span>
        </label>
        <h4>Gives affinity</h4>
        <div className="chips">
          {layout.affinities.map((a) => (
            <button key={a} className={gives.includes(a) ? 'on' : ''} aria-pressed={gives.includes(a)} onClick={() => setGives(gives.includes(a) ? gives.filter((x) => x !== a) : [...gives, a])}>
              {a.toLowerCase()}
            </button>
          ))}
        </div>
        <label className="picker ownedonly" title="Only constellations whose affinity requirement is met by the constellations this character has finished.">
          <input type="checkbox" checked={afford} onChange={(e) => setAfford(e.target.checked)} />
          <span>Only what my affinity allows now</span>
        </label>
        <h4>On this character</h4>
        <div className="chips">
          {[
            ['taken', 'taken'],
            ['free', 'not taken'],
          ].map(([id, label]) => (
            <button key={id} className={state === id ? 'on' : ''} aria-pressed={state === id} onClick={() => setState(state === id ? '' : id)}>
              {label}
            </button>
          ))}
        </div>
        <h4>Most stars</h4>
        <div className="lvl">
          <input inputMode="numeric" placeholder="any" aria-label="Most stars" value={maxPoints} onChange={(e) => setMaxPoints(e.target.value.replace(/\D/g, ''))} />
          <span>devotion points to finish it</span>
        </div>
        <h4>Attributes</h4>
        {rows.map((r, i) => {
          const o = known(r);
          return (
            <div className={'attrfilter' + (r.mode === 'not' ? ' not' : '')} key={i}>
              <select className={'mode ' + r.mode} aria-label="How this filter counts" title="AND: the constellation must match this. OR: it must match at least one of the OR filters. NOT: it must not match this." value={r.mode} onChange={(e) => setRow(i, { mode: e.target.value as DevoMode })}>
                {MODES.map((m) => (
                  <option key={m} value={m}>
                    {m.toUpperCase()}
                  </option>
                ))}
              </select>
              <AttrPicker options={options} things="constellations" unknown={!!r.name && !o} title={r.name && !o ? 'No constellation has an attribute of this name; pick one from the list' : undefined} value={r.name} onChange={(name) => setRow(i, { name })} />
              <button className="ghost" aria-label="Remove attribute filter" onClick={() => removeRow(i)}>
                ×
              </button>
              <div className="how">
                <select aria-label="Where on the constellation" value={r.where} onChange={(e) => setRow(i, { where: e.target.value as DevoScope | '' })}>
                  <option value="">stars or power{o ? ` (${o.count})` : ''}</option>
                  {DEVO_SCOPES.map((s) => (
                    <option key={s} value={s}>
                      {DEVO_SCOPE_LABEL[s]}
                      {o ? ` (${o.where[s] ?? 0})` : ''}
                    </option>
                  ))}
                </select>
                <input inputMode="decimal" placeholder="min" aria-label="At least" value={r.min} onChange={(e) => setRow(i, { min: e.target.value.replace(/[^\d.-]/g, '') })} />
                <input inputMode="decimal" placeholder="max" aria-label="At most" value={r.max} onChange={(e) => setRow(i, { max: e.target.value.replace(/[^\d.-]/g, '') })} />
              </div>
            </div>
          );
        })}
        <div className="addattr">
          <button className="ghost" onClick={() => setRows([...rows, { name: '', where: '', min: '', max: '', mode: 'and' }])}>
            + attribute
          </button>
          <select
            aria-label="Add an attribute from the full list"
            value=""
            onChange={(e) => {
              const o = byId.get(e.target.value);
              if (o) setRows([...rows, { name: o.label, where: '', min: '', max: '', mode: 'and' }]);
            }}
          >
            <option value="">or pick from all {options.length}…</option>
            {GROUPS.map((g) => (
              <optgroup key={g} label={g}>
                {options
                  .filter((o) => o.group === g)
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label} ({o.count})
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </div>
        <div className="hint">Star bonuses are those of the whole constellation, all stars taken. A power's numbers are at its highest level.</div>
        <h4>Order</h4>
        <div className="order">
          <select aria-label="Order of the results" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
            <option value="">{shown.length ? 'first attribute' : 'as on the map'} (usual)</option>
            <option value="name">name</option>
            <option value="points">stars</option>
            {rows.flatMap((r, i) =>
              known(r) && r.mode !== 'not'
                ? [
                    <option key={i} value={`attr:${i}`}>
                      {known(r)!.label}
                    </option>,
                    <option key={'p' + i} value={`per:${i}`}>
                      {known(r)!.label}, for each star
                    </option>,
                  ]
                : [],
            )}
          </select>
          <button className="ghost" aria-pressed={asc} title="Turn the order around" onClick={() => setAsc(!asc)}>
            {asc ? 'lowest first' : 'highest first'}
          </button>
        </div>
      </aside>
      <div>
        <div className="meta">
          {found.length} of {layout.constellations.length} constellations
        </div>
        <div className="grid items">
          {found.map((c) => {
            const n = count(c);
            const short = Object.entries(c.requires).filter(([a, v]) => (have[a] ?? 0) < v);
            return (
              <section className={'panel item devocard' + (n === c.stars.length ? ' done' : n ? ' part' : '')} key={c.name + c.stars[0].record}>
                <div className="slot">
                  {c.stars.length} {c.stars.length === 1 ? 'star' : 'stars'}
                  {n > 0 && ` · ${n === c.stars.length ? 'all' : n} taken`}
                </div>
                <h3>{c.name}</h3>
                <div className="meta">
                  {Object.keys(c.requires).length ? <>Needs {affinity(c.requires)}</> : 'No requirement'}
                  {Object.keys(c.grants).length > 0 && <> · gives {affinity(c.grants)}</>}
                </div>
                {short.length > 0 && <div className="meta short">Short of {short.map(([a, v]) => `${v - (have[a] ?? 0)} ${a}`).join(', ')}</div>}
                {shown.length > 0 && (
                  <div className="hit">
                    {shown.map((f, i) => {
                      const at = devoAttr(c, f.id, f.where);
                      return at.where ? (
                        <span key={i}>
                          {fmt(at.value)}{' '}
                          <small>
                            {byId.get(f.id)?.label} ({DEVO_SCOPE_LABEL[at.where]}
                            {at.where === 'stars' ? `, ${fmt(at.value / c.stars.length)} a star` : ''})
                          </small>
                        </span>
                      ) : null;
                    })}
                  </div>
                )}
                {c.stars.map((s, i) => (
                  <div key={i} className={'starinfo' + (taken(s) ? ' on' : '')}>
                    <button className="starpick" aria-pressed={taken(s)} aria-label={`${c.name} star ${i + 1}${taken(s) ? ', taken' : ''}`} title={taken(s) ? 'Drop this star and those that hang off it' : 'Take this star and those leading up to it'} onClick={() => onToggle(c, i)}>
                      {i + 1}
                    </button>
                    <div>
                      {s.power && <PowerInfo star={s} mark={line} />}
                      {s.lines.map((l, j) => (
                        <div key={j} className={line('line', l)}>
                          {l}
                        </div>
                      ))}
                      {s.petLines.map((l, j) => (
                        <div key={'p' + j} className={line('line pet', `pets: ${l}`)}>
                          Pets: {l}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
                <div className="actions">
                  {n < c.stars.length && (
                    <button className="pick" onClick={() => onAll(c, true)}>
                      {n ? 'Take the rest' : `Take all ${c.stars.length}`}
                    </button>
                  )}
                  {n > 0 && (
                    <button className="pick ghost" onClick={() => onAll(c, false)}>
                      Drop
                    </button>
                  )}
                  <button className="pick ghost" onClick={() => onShow(c)}>
                    Show on the map
                  </button>
                </div>
              </section>
            );
          })}
        </div>
        {!found.length && <div className="meta">Nothing matches.</div>}
      </div>
    </div>
  );
}
