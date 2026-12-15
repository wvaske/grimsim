import { useEffect, useMemo, useState } from 'react';
import { GrantedSkillView } from './Debuffs.tsx';
import type { ItemEntry, ItemQuery } from '../../src/core/items.ts';
import { api, tex, type StatOption } from './api.ts';

const TYPES = ['head', 'shoulders', 'chest', 'hands', 'legs', 'feet', 'waist', 'amulet', 'ring', 'medal', 'weapon', 'offhand', 'shield', 'relic', 'component', 'augment', 'prefix', 'suffix'];
const RARITIES = ['Common', 'Magical', 'Rare', 'Epic', 'Legendary'];

interface StatFilter {
  id: string;
  min: string;
}

function Chips({ all, value, onChange }: { all: string[]; value: string[]; onChange: (v: string[]) => void }) {
  return (
    <div className="chips">
      {all.map((t) => (
        <button key={t} className={value.includes(t) ? 'on' : ''} aria-pressed={value.includes(t)} onClick={() => onChange(value.includes(t) ? value.filter((x) => x !== t) : [...value, t])}>
          {t}
        </button>
      ))}
    </div>
  );
}

export interface ItemsProps {
  /** Limit results to these item types and hide the slot filter. */
  fixedTypes?: string[];
  /** Show a button on each result that hands the item back. */
  onPick?: (e: ItemEntry) => void;
  pickLabel?: string;
  /** Show a second button on each result, for a closer look before picking. */
  onInspect?: (e: ItemEntry) => void;
  inspectLabel?: string;
}

export function Items({ fixedTypes, onPick, pickLabel, onInspect, inspectLabel }: ItemsProps = {}) {
  const [options, setOptions] = useState<StatOption[]>([]);
  const [text, setText] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [rarities, setRarities] = useState<string[]>([]);
  const [minLevel, setMinLevel] = useState('');
  const [maxLevel, setMaxLevel] = useState('');
  const [filters, setFilters] = useState<StatFilter[]>([]);
  const [skillOpts, setSkillOpts] = useState<{ name: string; count: number; wide: boolean }[]>([]);
  const [skills, setSkills] = useState<{ name: string; min: string }[]>([]);
  const [anySkill, setAnySkill] = useState(false);
  const [result, setResult] = useState<{ total: number; items: ItemEntry[] }>();
  const [error, setError] = useState('');

  useEffect(() => {
    api.itemStats().then(setOptions).catch((e) => setError((e as Error).message));
    api.itemSkills().then(setSkillOpts).catch((e) => setError((e as Error).message));
  }, []);
  const optionId = (o: StatOption) => (o.pet ? 'pet:' : '') + o.key;
  const byId = useMemo(() => new Map(options.map((o) => [optionId(o), o])), [options]);
  // typed names are matched to the list whatever their case
  const skillByName = useMemo(() => new Map(skillOpts.map((o) => [o.name.toLowerCase(), o.name])), [skillOpts]);

  const query = useMemo<ItemQuery>(
    () => ({
      text,
      types: fixedTypes ?? types,
      rarities,
      minLevel: minLevel ? Number(minLevel) : undefined,
      maxLevel: maxLevel ? Number(maxLevel) : undefined,
      stats: filters.filter((f) => byId.has(f.id)).map((f) => ({ key: byId.get(f.id)!.key, pet: byId.get(f.id)!.pet, min: f.min && Number.isFinite(Number(f.min)) ? Number(f.min) : undefined })),
      skills: skills.filter((f) => skillByName.has(f.name.trim().toLowerCase())).map((f) => ({ name: skillByName.get(f.name.trim().toLowerCase())!, min: f.min ? Number(f.min) : undefined })),
      anySkill,
      limit: 150,
    }),
    [text, types, fixedTypes, rarities, minLevel, maxLevel, filters, byId, skills, anySkill, skillByName],
  );
  useEffect(() => {
    let stale = false;
    const t = setTimeout(() => {
      api
        .searchItems(query)
        .then((r) => !stale && (setResult(r), setError('')))
        .catch((e) => !stale && setError((e as Error).message));
    }, 150);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [query]);

  const shown = query.stats ?? [];
  const wanted = (query.skills ?? []).map((f) => f.name);
  return (
    <div className="itemdb">
      <aside className="panel">
        <h3>Find items</h3>
        <input className="search" placeholder="Name, set, skill, or any stat text…" value={text} onChange={(e) => setText(e.target.value)} />
        {!fixedTypes && (
          <>
            <h4>Slot</h4>
            <Chips all={TYPES} value={types} onChange={setTypes} />
          </>
        )}
        <h4>Rarity</h4>
        <Chips all={RARITIES} value={rarities} onChange={setRarities} />
        <h4>Required level</h4>
        <div className="lvl">
          <input inputMode="numeric" placeholder="min" value={minLevel} onChange={(e) => setMinLevel(e.target.value.replace(/\D/g, ''))} />
          <span>to</span>
          <input inputMode="numeric" placeholder="max" value={maxLevel} onChange={(e) => setMaxLevel(e.target.value.replace(/\D/g, ''))} />
        </div>
        <h4>Must have stat (results sort by the first)</h4>
        {filters.map((f, i) => (
          <div className="statfilter" key={i}>
            <select value={f.id} onChange={(e) => setFilters(filters.map((x, j) => (j === i ? { ...x, id: e.target.value } : x)))}>
              <option value="">choose a stat…</option>
              <optgroup label="Character">
                {options.filter((o) => !o.pet).map((o) => (
                  <option key={optionId(o)} value={optionId(o)}>
                    {o.label} ({o.count})
                  </option>
                ))}
              </optgroup>
              <optgroup label="Bonus to pets">
                {options.filter((o) => o.pet).map((o) => (
                  <option key={optionId(o)} value={optionId(o)}>
                    Pets: {o.label} ({o.count})
                  </option>
                ))}
              </optgroup>
            </select>
            <input inputMode="decimal" placeholder="min" value={f.min} onChange={(e) => setFilters(filters.map((x, j) => (j === i ? { ...x, min: e.target.value.replace(/[^\d.-]/g, '') } : x)))} />
            <button className="ghost" aria-label="Remove stat filter" onClick={() => setFilters(filters.filter((_, j) => j !== i))}>
              ×
            </button>
          </div>
        ))}
        <button className="ghost" onClick={() => setFilters([...filters, { id: '', min: '' }])}>
          + stat
        </button>
        <h4>Must give levels to skill</h4>
        <datalist id="skill-options">
          {skillOpts.map((o) => (
            <option key={o.name} value={o.name}>
              {o.count} items
            </option>
          ))}
        </datalist>
        {skills.map((f, i) => {
          const known = skillByName.has(f.name.trim().toLowerCase());
          return (
            <div className="statfilter" key={i}>
              <input list="skill-options" className={f.name && !known ? 'unknown' : ''} placeholder="type a skill or mastery…" aria-label="Skill" title={f.name && !known ? 'No item gives levels to a skill of this name; pick one from the list' : undefined} value={f.name} onChange={(e) => setSkills(skills.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <input inputMode="numeric" placeholder="min" aria-label="Fewest levels" value={f.min} onChange={(e) => setSkills(skills.map((x, j) => (j === i ? { ...x, min: e.target.value.replace(/\D/g, '') } : x)))} />
              <button className="ghost" aria-label="Remove skill filter" onClick={() => setSkills(skills.filter((_, j) => j !== i))}>
                ×
              </button>
            </div>
          );
        })}
        <button className="ghost" onClick={() => setSkills([...skills, { name: '', min: '' }])}>
          + skill
        </button>
        {skills.length > 1 && (
          <label className="picker anyskill">
            <input type="checkbox" checked={anySkill} onChange={(e) => setAnySkill(e.target.checked)} />
            <span>Any one of these is enough</span>
          </label>
        )}
      </aside>
      <div>
        {error && <div className="banner bad">{error}</div>}
        {result && (
          <div className="meta">
            {result.total.toLocaleString()} matches{result.total > result.items.length ? `, showing the first ${result.items.length}` : ''}
          </div>
        )}
        <div className="grid items">
          {result?.items.map((e) => (
            <section className="panel item" key={e.record}>
              <div className="slot">
                {e.subtype || e.type} · level {e.level}
              </div>
              {e.bitmap && <img className="art" src={tex(e.bitmap)} alt="" loading="lazy" />}
              <h3 className={'rarity-' + e.rarity.toLowerCase()}>{e.name}</h3>
              {e.set && <div className="meta">{e.set}</div>}
              {shown.length > 0 && (
                <div className="hit">
                  {shown.map((s) => (
                    <span key={(s.pet ? 'pet:' : '') + s.key}>
                      {(s.pet ? e.petStats : e.stats)[s.key]} <small>{(s.pet ? 'Pets: ' : '') + (byId.get((s.pet ? 'pet:' : '') + s.key)?.label ?? s.key)}</small>
                    </span>
                  ))}
                </div>
              )}
              {e.lines.map((l, i) => (
                <div key={i} className="line">
                  {l}
                </div>
              ))}
              {e.skills.map((l, i) => (
                <div key={'s' + i} className={'line skillbonus' + (wanted.some((w) => l.toLowerCase().endsWith(' to ' + w.toLowerCase())) ? ' wanted' : '')}>
                  {l}
                </div>
              ))}
              {e.grants && <div className="line skillbonus">Grants skill: {e.grants}</div>}
              {e.skill && <GrantedSkillView skill={e.skill} />}
              {e.petLines.map((l, i) => (
                <div key={'p' + i} className="line pet">
                  Pets: {l}
                </div>
              ))}
              <div className="rec">{e.record}</div>
              {(onPick || onInspect) && (
                <div className="actions">
                  {onInspect && (
                    <button className="pick" onClick={() => onInspect(e)}>
                      {inspectLabel ?? 'Look'}
                    </button>
                  )}
                  {onPick && (
                    <button className="pick" onClick={() => onPick(e)}>
                      {pickLabel ?? 'Use this'}
                    </button>
                  )}
                </div>
              )}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
