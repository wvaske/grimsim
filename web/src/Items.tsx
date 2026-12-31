import { useEffect, useMemo, useRef, useState } from 'react';
import { SeenList } from './SeenList.tsx';
import { SLOTS_OF } from './EquipAsk.tsx';
import type { SeenVariant } from '../../src/core/seen.ts';
import { SetPieces } from './SetPieces.tsx';
import { readKept, useKept } from './kept.ts';
import { SkillLine } from './SkillTip.tsx';
import { SOURCE_KINDS, SOURCE_LABEL, standingName, type Faction, type FactionOffer, type Renown, type SourceKind } from '../../src/core/sources.ts';
import { usePins } from './pins.ts';
import { awakenedFromLine, awakenLine } from '../../src/core/awaken.ts';
import { GrantedSkillView } from './Debuffs.tsx';
import { lineOrder } from './sorting.ts';
import type { AttrOption, FilterMode, ItemEntry, ItemQuery, SkillFilter, SkillOption, SkillRef } from '../../src/core/items.ts';
import type { SimResult } from '../../src/core/engine/sim.ts';
import { FITS, fitLabel } from '../../src/core/fits.ts';
import { ANY_POINTED, ANY_SKILL_IN, attrAt, attrFor, GROUPS, modOn, parseTerms, SCOPE_LABEL, SCOPES, type Scope } from '../../src/core/itemattrs.ts';
import { api, tex } from './api.ts';
import { AttrPicker } from './AttrPicker.tsx';

const TYPES = ['head', 'shoulders', 'chest', 'hands', 'legs', 'feet', 'waist', 'amulet', 'ring', 'medal', 'weapon', 'offhand', 'shield', 'relic', 'component', 'augment', 'prefix', 'suffix'];
const RARITIES = ['Common', 'Magical', 'Rare', 'Epic', 'Legendary'];

interface AttrRow {
  /** What is typed: the name of an attribute. */
  name: string;
  where: Scope | '';
  /** With "skill modifier": only modifiers on these skills or classes. */
  on?: string[];
  min: string;
  max: string;
  mode: FilterMode;
}
interface SkillRow {
  name: string;
  min: string;
  how: NonNullable<SkillFilter['how']>;
  mode: FilterMode;
}
const MODES: FilterMode[] = ['and', 'or', 'not'];
const MODE_TITLE = 'AND: the item must match this. OR: it must match at least one of the OR filters. NOT: it must not match this.';
/** A row as it was kept before each row had its own AND / OR / NOT. */
/** The mode of a kept row. Rows kept before each had a mode: "not" was a box, and "any one is enough" a switch over them all. */
const modeOf = (r: { mode?: FilterMode; not?: boolean }, oldAny = false): FilterMode => (MODES.includes(r.mode as FilterMode) ? r.mode! : r.not ? 'not' : oldAny ? 'or' : 'and');

function Mode({ value, onChange }: { value: FilterMode; onChange: (m: FilterMode) => void }) {
  return (
    <select className={'mode ' + value} aria-label="How this filter counts" title={MODE_TITLE} value={value} onChange={(e) => onChange(e.target.value as FilterMode)}>
      {MODES.map((m) => (
        <option key={m} value={m}>
          {m.toUpperCase()}
        </option>
      ))}
    </select>
  );
}
const number = (s: string) => (s !== '' && Number.isFinite(Number(s)) ? Number(s) : undefined);
const fmt = (v: number) => String(Math.round(v * 100) / 100);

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
  /** Keep the search in the browser under this name, so a reload brings it back. */
  keep?: string;
  /** Show "Compare" and "Roll a drop" on each result; `roll` says which was pressed. */
  onBench?: (e: ItemEntry, roll: boolean) => void;
  /** The open character, whose standing with the factions can narrow the search. */
  charId?: string;
  /** The open character as simulated: bonuses to skills of its classes are marked, and those to skills it has points in more so. */
  sim?: SimResult;
  /** Limit results to the components and augments that go on these kinds of equipment, and hide that filter. */
  fixedFits?: string[];
  /** Show "Equip" on each result that can be worn or attached. */
  onEquip?: (e: ItemEntry, seen?: SeenVariant) => void;
  /** Put every item of a set on the open character; answers with what was done. */
  onEquipSet?: (set: string, keep: boolean) => Promise<string>;
}

/** The character's classes, and the class skills it has points in. */
function skillsOf(sim: SimResult | undefined) {
  if (!sim) return undefined;
  const classes = new Set<string>();
  const points = new Map<string, number>();
  const pointed = new Set<string>();
  for (const s of sim.skills) {
    if (s.base <= 0 || /\/devotion\//i.test(s.record) || s.group === 'Devotion' || s.group === 'Granted by items') continue;
    // a modifier an item gives is listed under the class of the skill it changes: no points are in it
    if (/\/itemskills/i.test(s.record)) continue;
    if (s.cls === 'Skill_Mastery') classes.add(s.name);
    else {
      points.set(s.record.toLowerCase(), s.base);
      pointed.add(s.group);
    }
  }
  return { classes, points, pointed };
}
/** The same for the search: the skills with points, and how many each class has. */
function pointedOf(sim: SimResult | undefined): ItemQuery['pointed'] {
  const classes: Record<string, number> = {};
  const skills: string[] = [];
  for (const s of sim?.skills ?? []) {
    if (s.base <= 0 || /\/devotion\//i.test(s.record) || s.group === 'Devotion' || s.group === 'Granted by items' || /\/itemskills/i.test(s.record) || s.cls === 'Skill_Mastery') continue;
    skills.push(s.record.toLowerCase());
    classes[s.group] = (classes[s.group] ?? 0) + 1;
  }
  return skills.length ? { skills, classes } : undefined;
}

/** The records of a set's items the character wears now. */
const wornOf = (sim: SimResult | undefined, set: string) => sim && new Set(sim.sets.find((s) => s.record.toLowerCase() === set.toLowerCase())?.members.filter((m) => m.worn).map((m) => m.record.toLowerCase()));

/** The seen copies of one item, fetched once its list is opened. */
function SeenWhenOpen({ record, onEquip }: { record: string; onEquip?: (v: SeenVariant) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const d = ref.current?.closest('details');
    if (!d) return;
    const on = () => d.open && setOpen(true);
    on();
    d.addEventListener('toggle', on);
    return () => d.removeEventListener('toggle', on);
  }, []);
  return <div ref={ref}>{open && <SeenList record={record} onEquip={onEquip} />}</div>;
}

export function Items({ fixedTypes, onPick, pickLabel, onInspect, inspectLabel, keep, onBench, charId, sim, fixedFits, onEquip, onEquipSet }: ItemsProps = {}) {
  const k = (name: string) => (keep ? `${keep}.${name}` : undefined);
  const pins = usePins();
  const [options, setOptions] = useState<AttrOption[]>([]);
  const [text, setText] = useKept(k('text'), '', (v) => typeof v === 'string');
  const [types, setTypes] = useKept<string[]>(k('types'), [], Array.isArray);
  const [fits, setFits] = useKept<string[]>(k('fits'), [], Array.isArray);
  const [rarities, setRarities] = useKept<string[]>(k('rarities'), [], Array.isArray);
  const mine = useMemo(() => skillsOf(sim), [sim]);
  /** How a skill bonus is marked: for a skill of the character's classes, and more so for one it has points in. */
  const mark = (r: SkillRef | undefined) => {
    if (!mine || !r) return '';
    const own = r.all ? mine.classes.size > 0 : !!r.cls && mine.classes.has(r.cls);
    const has = r.all ? mine.points.size > 0 : r.skill ? mine.points.has(r.skill) : !!r.cls && mine.pointed.has(r.cls);
    return has ? ' ofclass haspoints' : own ? ' ofclass' : '';
  };
  const yours = (r: SkillRef | undefined) => {
    const n = r?.skill ? mine?.points.get(r.skill) : undefined;
    return n ? <small className="yours"> · {n} {n === 1 ? 'point' : 'points'}</small> : null;
  };
  const [sources, setSources] = useKept<string[]>(k('sources'), [], Array.isArray);
  const [factions, setFactions] = useKept<string[]>(k('factions'), [], Array.isArray);
  const [byRenown, setByRenown] = useKept(k('byRenown'), false, (v) => typeof v === 'boolean');
  const [factionList, setFactionList] = useState<{ factions: Faction[]; character?: string; renown?: Renown[] }>({ factions: [] });
  const [owned, setOwned] = useKept(k('owned'), false, (v) => typeof v === 'boolean');
  const [seen, setSeen] = useKept(k('seen'), false, (v) => typeof v === 'boolean');
  const [awakening, setAwakening] = useKept<string[]>(k('awakening'), [], Array.isArray);
  const [minLevel, setMinLevel] = useKept(k('minLevel'), '', (v) => typeof v === 'string');
  const [maxLevel, setMaxLevel] = useKept(k('maxLevel'), '', (v) => typeof v === 'string');
  const [keptRows, setRows] = useKept<AttrRow[]>(k('rows'), [], Array.isArray);
  const oldAny = useMemo(() => ({ attr: !!keep && readKept<boolean>(`${keep}.anyAttr`, false) === true, skill: !!keep && readKept<boolean>(`${keep}.anySkill`, false) === true }), [keep]);
  const rows = useMemo(() => keptRows.map((r) => ({ ...r, mode: modeOf(r, oldAny.attr) })), [keptRows, oldAny]);
  const [skillOpts, setSkillOpts] = useState<SkillOption[]>([]);
  const [keptSkills, setSkills] = useKept<SkillRow[]>(k('skills'), [], Array.isArray);
  const skills = useMemo(() => keptSkills.map((r) => ({ ...r, mode: modeOf(r, oldAny.skill) })), [keptSkills, oldAny]);
  /** "" for the usual order, "level", "name", "skills" or "attr:<row number>". */
  const [sortBy, setSortBy] = useKept(k('sortBy'), '', (v) => typeof v === 'string');
  const [asc, setAsc] = useKept(k('asc'), false, (v) => typeof v === 'boolean');
  const [result, setResult] = useState<{ total: number; items: ItemEntry[]; owned?: Record<string, string[]>; seen?: string[]; seenCount?: Record<string, number> }>();
  const [error, setError] = useState('');

  useEffect(() => {
    api.itemAttrs().then(setOptions).catch((e) => setError((e as Error).message));
    api.itemSkills().then(setSkillOpts).catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => {
    let stale = false;
    // another character's standing never stands in while this one's is fetched, or if it cannot be
    setFactionList((was) => ({ factions: was.factions }));
    api
      .factions(charId)
      .then((r) => !stale && setFactionList(r))
      .catch((e) => !stale && setError((e as Error).message));
    return () => {
      stale = true;
    };
  }, [charId]);
  const renownOf = useMemo(() => new Map((factionList.renown ?? []).map((r) => [r.id, r])), [factionList]);
  /** With the box ticked and a character whose save says: its standing with each faction. */
  const standing = useMemo(() => (byRenown && factionList.renown ? Object.fromEntries(factionList.renown.map((r) => [r.id, r.rank])) : undefined), [byRenown, factionList]);
  /** "Rovers at Honored", and where the open character falls short of that. */
  const offerText = (o: FactionOffer) => {
    const mine = renownOf.get(o.faction);
    const short = mine && mine.rank < (o.standing || 5);
    return `${o.name}${o.blueprint ? ' blueprint' : ''}${o.standing ? ` at ${standingName(o.standing)}` : ''}${short ? ` (${factionList.character}: ${mine.standing || (mine.value < 0 ? 'hostile' : 'not yet Friendly')})` : ''}`;
  };
  // typed names are matched to the list whatever their case
  const byName = useMemo(() => new Map(options.map((o) => [o.label.toLowerCase(), o])), [options]);
  const byId = useMemo(() => new Map(options.map((o) => [o.id, o])), [options]);
  /** The skills the open character has points in; the text of it changes only when they do. */
  const pointedKey = useMemo(() => JSON.stringify(pointedOf(sim) ?? null), [sim]);
  const pointed = useMemo(() => (JSON.parse(pointedKey) as ItemQuery['pointed'] | null) ?? undefined, [pointedKey]);
  const skillByName = useMemo(() => new Map([...(pointed ? [ANY_POINTED] : []), ...skillOpts.map((o) => o.name)].map((n) => [n.toLowerCase(), n])), [skillOpts, pointed]);
  const known = (r: AttrRow) => byName.get(r.name.trim().toLowerCase());
  /** The skills some item modifies, classes first; a class is typed by its bare name. */
  const modSkillOpts = useMemo(() => skillOpts.filter((o) => o.modified > 0 && (!o.wide || o.name.startsWith(ANY_SKILL_IN))).sort((a, b) => Number(b.wide) - Number(a.wide)), [skillOpts]);
  const modSkillByName = useMemo(() => new Map(modSkillOpts.map((o) => [(o.wide ? o.name.slice(ANY_SKILL_IN.length) : o.name).toLowerCase(), o.name])), [modSkillOpts]);
  /** What is being typed into each row's skill box. */
  const [onDraft, setOnDraft] = useState<Record<number, string>>({});

  const query = useMemo<ItemQuery>(() => {
    const onOf = (r: AttrRow) => (r.where === 'mod' && r.on?.length ? r.on : undefined);
    const attrs = rows.filter(known).map((r) => ({ id: known(r)!.id, where: r.where || undefined, on: onOf(r), min: number(r.min), max: number(r.max), mode: r.mode }));
    const picked = sortBy.startsWith('attr:') ? rows[Number(sortBy.slice(5))] : undefined;
    const sort: ItemQuery['sort'] =
      picked && known(picked) ? { by: 'attr', id: known(picked)!.id, where: picked.where || undefined, on: onOf(picked), asc } : sortBy === 'level' || sortBy === 'name' || sortBy === 'skills' || (sortBy === 'pointed' && pointed) ? { by: sortBy, asc: sortBy === 'name' ? !asc : asc } : undefined;
    return {
      text,
      types: fixedTypes ?? types,
      fits: fixedFits ?? (fits.length ? fits : undefined),
      rarities,
      sources,
      factions: factions.length ? factions : undefined,
      standing,
      owned: owned || undefined,
      seen: seen || undefined,
      awakening: awakening.length ? awakening : undefined,
      minLevel: number(minLevel),
      maxLevel: number(maxLevel),
      attrs,
      skills: skills.filter((f) => skillByName.has(f.name.trim().toLowerCase())).map((f) => ({ name: skillByName.get(f.name.trim().toLowerCase())!, min: number(f.min), how: f.how, mode: f.mode })),
      // sent only when something goes by it, so that a change of skill points does not search again for nothing
      pointed: sort?.by === 'pointed' || skills.some((f) => f.name.trim().toLowerCase() === ANY_POINTED.toLowerCase()) ? pointed : undefined,
      sort,
      limit: 150,
    };
  }, [pointed, text, types, fixedTypes, fits, fixedFits, rarities, sources, factions, standing, owned, seen, awakening, minLevel, maxLevel, rows, byName, skills, skillByName, sortBy, asc]);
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

  const setRow = (i: number, change: Partial<AttrRow>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...change } : x)));
  const setSkill = (i: number, change: Partial<SkillRow>) => setSkills(skills.map((x, j) => (j === i ? { ...x, ...change } : x)));
  const removeRow = (i: number) => {
    setRows(rows.filter((_, j) => j !== i));
    // the order may have pointed at this row or one after it
    if (sortBy.startsWith('attr:')) {
      const n = Number(sortBy.slice(5));
      setSortBy(n === i ? '' : n > i ? `attr:${n - 1}` : sortBy);
    }
  };
  /** Adds a skill or class by name to the row's "on" list; false when the text names none. */
  const takeOn = (i: number, r: AttrRow, value: string): boolean => {
    const name = modSkillByName.get(value.trim().toLowerCase());
    if (!name) return false;
    if (!r.on?.includes(name)) setRow(i, { on: [...(r.on ?? []), name] });
    setOnDraft({ ...onDraft, [i]: '' });
    return true;
  };
  const clear = () => {
    setText('');
    setTypes([]);
    setFits([]);
    setRarities([]);
    setSources([]);
    setAwakening([]);
    setFactions([]);
    setByRenown(false);
    setOwned(false);
    setSeen(false);
    setMinLevel('');
    setMaxLevel('');
    setRows([]);
    setSkills([]);
    setSortBy('');
    setAsc(false);
  };
  const filtered = !!(text || types.length || fits.length || rarities.length || sources.length || factions.length || standing || owned || seen || awakening.length || minLevel || maxLevel || rows.length || skills.length);

  const shown = (query.attrs ?? []).filter((f) => f.mode !== 'not');
  const wanted = (query.skills ?? []).filter((f) => f.mode !== 'not').map((f) => f.name);
  const terms = useMemo(() => parseTerms(text).filter((t) => !t.not).flatMap((t) => t.any), [text]);
  /** Class of a line of item text: marked when it holds one of the words searched for. */
  const line = (base: string, l: string) => base + (terms.some((t) => l.toLowerCase().includes(t)) ? ' found' : '');
  return (
    <div className="itemdb">
      <aside className="panel">
        <h3>
          Find items
          {filtered && (
            <button className="ghost clear" onClick={clear}>
              Clear all
            </button>
          )}
        </h3>
        <input className="search" placeholder="Name, set, skill, or any text on the item…" aria-label="Search text" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="hint">
          Every word must be found. <code>"fire resistance"</code> keeps words together, <code>burn|frostburn</code> takes either, <code>-pets</code> leaves out.
        </div>
        {!fixedTypes && (
          <>
            <h4>Slot</h4>
            <Chips all={TYPES} value={types} onChange={setTypes} />
          </>
        )}
        {!fixedFits && !fixedTypes && (
          <>
            <h4 title="Components and augments that can be attached to this kind of equipment, and prefixes and suffixes that drop on it. Choosing any shows only those; choose prefix or suffix under Slot to see only affixes.">Component, augment, prefix or suffix for</h4>
            <div className="chips">
              {FITS.map((f) => (
                <button key={f} className={fits.includes(f) ? 'on' : ''} aria-pressed={fits.includes(f)} onClick={() => setFits(fits.includes(f) ? fits.filter((x) => x !== f) : [...fits, f])}>
                  {fitLabel(f)}
                </button>
              ))}
            </div>
          </>
        )}
        <h4>Rarity</h4>
        <Chips all={RARITIES} value={rarities} onChange={setRarities} />
        <h4 title="Traced through the game's loot tables. Quest rewards are not in them.">Where it comes from</h4>
        <div className="chips">
          {SOURCE_KINDS.map((s) => (
            <button key={s} className={sources.includes(s) ? 'on' : ''} aria-pressed={sources.includes(s)} onClick={() => setSources(sources.includes(s) ? sources.filter((x) => x !== s) : [...sources, s])}>
              {SOURCE_LABEL[s].toLowerCase()}
            </button>
          ))}
        </div>
        <h4 title="What each faction's quartermaster sells, and the items whose blueprints they sell.">Faction</h4>
        <div className="chips">
          {factionList.factions.map((f) => {
            const r = renownOf.get(f.id);
            return (
              <button
                key={f.id}
                className={factions.includes(f.id) ? 'on' : ''}
                aria-pressed={factions.includes(f.id)}
                title={r ? `${factionList.character}: ${r.standing || (r.value < 0 ? 'hostile' : 'not yet Friendly')} (${Math.round(r.value)} reputation)` : undefined}
                onClick={() => setFactions(factions.includes(f.id) ? factions.filter((x) => x !== f.id) : [...factions, f.id])}
              >
                {f.name.toLowerCase()}
                {r && <span className="standing"> · {r.standing ? r.standing.toLowerCase() : r.value < 0 ? 'hostile' : 'none'}</span>}
              </button>
            );
          })}
        </div>
        <label className="picker ownedonly" title="Only what a faction sells at a standing the open character has reached, going by the reputation in its game save. Blueprints the faction sells count for the item they make.">
          <input type="checkbox" checked={byRenown && !!factionList.renown} disabled={!factionList.renown} onChange={(e) => setByRenown(e.target.checked)} />
          <span>{factionList.renown ? `Only what ${factionList.character} has the standing to buy` : 'Only what my standing lets me buy (open a character from a game save)'}</span>
        </label>
        <label className="picker ownedonly" title="Things your characters hold: worn, in a bag or a stash, or on such an item (an affix, a component, an augment). From every game save the app can see, and the shared stash.">
          <input type="checkbox" checked={owned} onChange={(e) => setOwned(e.target.checked)} />
          <span>Owned: only what my characters have</span>
        </label>
        <label className="picker ownedonly" title="Things a game save has held at some time, as far back as the item records go: what your characters have now, and what was since sold, used up or lost. The records are the app's own, kept while a character is watched on the Live tab, and the watcher's on the game machine.">
          <input type="checkbox" checked={seen} onChange={(e) => setSeen(e.target.checked)} />
          <span>Seen: only what has been in my saves, even if since sold</span>
        </label>
        <h4 title="Fangs of Asterkarn: some items can be made into a better version of themselves, for Ashes of Awakening, a component and iron.">Awakening</h4>
        <div className="chips">
          {(
            [
              ['can', 'can be awakened'],
              ['made', 'awakened version'],
            ] as const
          ).map(([id, label]) => (
            <button key={id} className={awakening.includes(id) ? 'on' : ''} aria-pressed={awakening.includes(id)} onClick={() => setAwakening(awakening.includes(id) ? awakening.filter((x) => x !== id) : [...awakening, id])}>
              {label}
            </button>
          ))}
        </div>
        <h4>Required level</h4>
        <div className="lvl">
          <input inputMode="numeric" placeholder="min" aria-label="Lowest level" value={minLevel} onChange={(e) => setMinLevel(e.target.value.replace(/\D/g, ''))} />
          <span>to</span>
          <input inputMode="numeric" placeholder="max" aria-label="Highest level" value={maxLevel} onChange={(e) => setMaxLevel(e.target.value.replace(/\D/g, ''))} />
        </div>
        <h4>Attributes</h4>
        {rows.map((r, i) => {
          const o = known(r);
          return (
            <div className={'attrfilter' + (r.mode === 'not' ? ' not' : '')} key={i}>
              <Mode value={r.mode} onChange={(mode) => setRow(i, { mode })} />
              <AttrPicker options={options} things="items" unknown={!!r.name && !o} title={r.name && !o ? 'No item has an attribute of this name; pick one from the list' : undefined} value={r.name} onChange={(name) => setRow(i, { name })} />
              <button className="ghost" aria-label="Remove attribute filter" onClick={() => removeRow(i)}>
                ×
              </button>
              <div className="how">
                <select aria-label="Where on the item" value={r.where} onChange={(e) => setRow(i, { where: e.target.value as Scope | '' })}>
                  <option value="">anywhere{o ? ` (${o.count})` : ''}</option>
                  {SCOPES.map((s) => (
                    <option key={s} value={s}>
                      {SCOPE_LABEL[s]}
                      {o ? ` (${o.where[s] ?? 0})` : ''}
                    </option>
                  ))}
                </select>
                <input inputMode="decimal" placeholder="min" aria-label="At least" value={r.min} onChange={(e) => setRow(i, { min: e.target.value.replace(/[^\d.-]/g, '') })} />
                <input inputMode="decimal" placeholder="max" aria-label="At most" value={r.max} onChange={(e) => setRow(i, { max: e.target.value.replace(/[^\d.-]/g, '') })} />
              </div>
              {r.where === 'mod' && (
                <div className="onskills">
                  <span>on</span>
                  {(r.on ?? []).map((n) => (
                    <button key={n} className="picked" title="Remove" onClick={() => setRow(i, { on: r.on!.filter((x) => x !== n) })}>
                      {n.startsWith(ANY_SKILL_IN) ? `any ${n.slice(ANY_SKILL_IN.length)} skill` : n} ×
                    </button>
                  ))}
                  <input
                    list="modskill-options"
                    placeholder={r.on?.length ? 'or…' : 'any skill: type a skill or class to narrow'}
                    aria-label="Only modifiers on this skill or class"
                    value={onDraft[i] ?? ''}
                    onChange={(e) => {
                      // picked from the list: taken at once. Typed: kept as typed until Enter or leaving the box,
                      // so a name that begins with another ("Inquisitor Seal") can be typed out
                      const kind = (e.nativeEvent as InputEvent).inputType;
                      const typed = !!kind && kind !== 'insertReplacementText';
                      if (typed || !takeOn(i, r, e.target.value)) setOnDraft({ ...onDraft, [i]: e.target.value });
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') takeOn(i, r, e.currentTarget.value);
                    }}
                    onBlur={(e) => takeOn(i, r, e.target.value)}
                  />
                </div>
              )}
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
        {rows.length + skills.length > 1 && <div className="hint">An item must match every AND filter, at least one of the OR filters when there are any, and no NOT filter. Attributes and skills count together.</div>}
        <datalist id="modskill-options">
          {modSkillOpts.map((o) => (
            <option key={o.name} value={o.wide ? o.name.slice(ANY_SKILL_IN.length) : o.name}>
              {o.wide ? 'class · ' : ''}
              {o.modified} {o.modified === 1 ? 'item modifies' : 'items modify'} {o.wide ? 'one of its skills' : 'it'}
            </option>
          ))}
        </datalist>
        <h4>Skills</h4>
        <datalist id="skill-options">
          {pointed && <option value={ANY_POINTED}>whichever skills {sim?.name ?? 'the character'} has points in</option>}
          {skillOpts.map((o) => (
            <option key={o.name} value={o.name}>
              {o.count} give levels{o.modified ? `, ${o.modified} modify it` : ''}
            </option>
          ))}
        </datalist>
        {skills.map((f, i) => {
          const ok = skillByName.has(f.name.trim().toLowerCase());
          return (
            <div className={'attrfilter' + (f.mode === 'not' ? ' not' : '')} key={i}>
              <Mode value={f.mode} onChange={(mode) => setSkill(i, { mode })} />
              <input list="skill-options" className={f.name && !ok ? 'unknown' : ''} placeholder="type a skill or mastery…" aria-label="Skill" title={f.name && !ok ? (f.name.trim().toLowerCase() === ANY_POINTED.toLowerCase() ? 'Open a character with points in skills to use this' : 'No item gives levels to or modifies a skill of this name; pick one from the list') : undefined} value={f.name} onChange={(e) => setSkill(i, { name: e.target.value })} />
              <button className="ghost" aria-label="Remove skill filter" onClick={() => setSkills(skills.filter((_, j) => j !== i))}>
                ×
              </button>
              <div className="how">
                <select aria-label="How the item helps the skill" value={f.how} onChange={(e) => setSkill(i, { how: e.target.value as SkillRow['how'] })}>
                  <option value="levels">gives levels</option>
                  <option value="modifier">modifies it</option>
                  <option value="either">either</option>
                </select>
                {f.how !== 'modifier' && <input inputMode="numeric" placeholder="min" aria-label="Fewest levels" value={f.min} onChange={(e) => setSkill(i, { min: e.target.value.replace(/\D/g, '') })} />}
              </div>
            </div>
          );
        })}
        <button className="ghost" onClick={() => setSkills([...skills, { name: '', min: '', how: 'levels', mode: 'and' }])}>
          + skill
        </button>{' '}
        {pointed && !skills.some((f) => f.name === ANY_POINTED) && (
          <button className="ghost" title={`Items with a bonus that reaches a skill ${sim?.name ?? 'the character'} has points in: to the skill itself, to all skills of its class, or to all skills`} onClick={() => setSkills([...skills, { name: ANY_POINTED, min: '', how: 'levels', mode: 'and' }])}>
            + any skill with points
          </button>
        )}
        <h4>Order</h4>
        <div className="order">
          <select aria-label="Order of the results" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
            <option value="">{shown.length ? 'first attribute' : wanted.length ? 'skill levels' : 'level'} (usual)</option>
            <option value="level">level</option>
            <option value="name">name</option>
            {skills.length > 0 && <option value="skills">total bonus to the skills selected</option>}
            {pointed && <option value="pointed">total bonus to skills with points</option>}
            {rows.map((r, i) =>
              known(r) && r.mode !== 'not' ? (
                <option key={i} value={`attr:${i}`}>
                  {known(r)!.label}
                  {r.where ? `, ${SCOPE_LABEL[r.where]}` : ''}
                </option>
              ) : null,
            )}
          </select>
          <button className="ghost" aria-pressed={asc} title="Turn the order around" onClick={() => setAsc(!asc)}>
            {asc ? 'lowest first' : 'highest first'}
          </button>
        </div>
        {pins.list.length > 0 && (
          <>
            <h4>Pinned ({pins.list.length})</h4>
            <div className="pinlist">
              {pins.list.map((p) => (
                <div key={p.record}>
                  <button className="link plain" title="Search for it" onClick={() => setText(`"${p.name.toLowerCase()}"`)}>
                    <b className={'rarity-' + p.rarity.toLowerCase()}>{p.name || p.record}</b>
                  </button>
                  <span className="meta">
                    {p.type}
                    {p.level ? ` · ${p.level}` : ''}
                  </span>
                  <button className="link plain" aria-label={`Unpin ${p.name}`} title="Unpin" onClick={() => void pins.toggle(p.record).catch((x) => setError((x as Error).message))}>
                    ×
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </aside>
      <div>
        {error && <div className="banner bad">{error}</div>}
        {result && (
          <div className="meta">
            {result.total.toLocaleString()} matches{result.total > result.items.length ? `, showing the first ${result.items.length}` : ''}
            {mine && mine.classes.size > 0 && (
              <span className="legend">
                Skill bonuses: <span className="line skillbonus ofclass">a skill of {sim!.name}'s classes</span> <span className="line skillbonus ofclass haspoints">one it has points in</span>
              </span>
            )}
          </div>
        )}
        <div className="grid items">
          {result?.items.map((e) => (
            <section className={'panel item' + (pins.has(e.record) ? ' wanted' : '')} key={e.record}>
              <div className="slot">
                {[e.subtype || e.type, e.armor, `level ${e.level}`, ...(e.factions ? e.factions.map(offerText) : [e.faction])].filter(Boolean).join(' · ')}
              </div>
              {e.bitmap && <img className="art" src={tex(e.bitmap)} alt="" loading="lazy" />}
              <h3 className={'rarity-' + e.rarity.toLowerCase()}>{e.name}</h3>
              {e.set && <div className="meta">{e.set}</div>}
              {result.owned?.[e.record] && <div className="meta ownedby">Owned: {result.owned[e.record].join(', ')}</div>}
              {result.seen?.includes(e.record) && <div className="meta seenonce">Seen in your saves; not held now</div>}
              {!!result.seenCount?.[e.record] && (
                <details className="seenvariants">
                  <summary>
                    {result.seenCount[e.record]} {result.seenCount[e.record] === 1 ? 'copy' : 'copies'} seen in your saves
                  </summary>
                  <SeenWhenOpen record={e.record} onEquip={onEquip && SLOTS_OF[e.type] ? (v) => onEquip(e, v) : undefined} />
                </details>
              )}
              {shown.length > 0 && (
                <div className="hit">
                  {shown.map((s, i) => {
                    const at: ReturnType<typeof attrFor> = attrFor(e, s.id, s.where, s.on);
                    return at.where ? (
                      <span key={i}>
                        {fmt(at.value)}{' '}
                        <small>
                          {byId.get(s.id)?.label ?? s.id}
                          {at.skill ? ` (modifier on ${at.skill})` : at.where !== 'item' ? ` (${SCOPE_LABEL[at.where]})` : ''}
                        </small>
                      </span>
                    ) : null;
                  })}
                </div>
              )}
              {/* armor first, then A to Z within each kind: the item's own attributes (its pets' after them), skill bonuses, skill modifiers, the granted skill, the set */}
              {lineOrder(e.lines).map((i) => (
                <div key={i} className={line('line', e.lines[i])}>
                  {e.lines[i]}
                </div>
              ))}
              {lineOrder(e.petLines).map((i) => (
                <div key={'p' + i} className={line('line pet', 'pets: ' + e.petLines[i])}>
                  Pets: {e.petLines[i]}
                </div>
              ))}
              {lineOrder(e.skills).map((i) => (
                <div key={'s' + i} className={line('line skillbonus' + mark(e.skillRefs?.[i]) + (wanted.some((w) => e.skills[i].toLowerCase().endsWith(' to ' + w.toLowerCase())) ? ' wanted' : ''), e.skills[i])}>
                  <SkillLine text={e.skills[i]} />
                  {yours(e.skillRefs?.[i])}
                </div>
              ))}
              {lineOrder(e.modifiers.map((m) => m.skill)).map((i) => [e.modifiers[i], i] as const).map(([m, i]) => (
                <div key={'m' + i} className={'modifier' + (wanted.includes(m.skill) || shown.some((s) => s.on && modOn(m, s.on) && m.attrs && Object.hasOwn(m.attrs, s.id)) ? ' wanted' : '')}>
                  <div className={'line skillbonus' + mark({ skill: m.record, cls: m.mastery })}>
                    <SkillLine text={`Modifies ${m.skill}`} />
                    {yours({ skill: m.record })}
                  </div>
                  {lineOrder(m.lines).map((j) => (
                    <div key={j} className={line('line sub', `${m.skill}: ${m.lines[j]}`)}>
                      {m.lines[j]}
                    </div>
                  ))}
                </div>
              ))}
              {e.grants && <div className={line('line skillbonus', 'grants skill: ' + e.grants)}>Grants skill: {e.grants}</div>}
              {e.skill && <GrantedSkillView skill={e.skill} />}
              {e.setBonus && (
                <details className="setbonus" open={e.setBonus.lines.some((l) => terms.some((t) => ('set: ' + l).toLowerCase().includes(t))) || shown.some((s) => attrAt(e.attrs, s.id, s.where).where === 'set')}>
                  <summary>
                    Set bonus, {e.setBonus.pieces} pieces
                  </summary>
                  {e.setBonus.lines.map((l, i) => (
                    <div key={i} className={line('line sub', 'set: ' + l)}>
                      {l}
                    </div>
                  ))}
                  <SetPieces set={e.setBonus.record} members={e.setBonus.members} worn={wornOf(sim, e.setBonus.record)} onEquipAll={onEquipSet} />
                </details>
              )}
              {e.fits && <div className="line note">{e.type === 'prefix' || e.type === 'suffix' ? 'Drops on' : 'Goes on'}: {e.fits.map(fitLabel).join(', ')}</div>}
              {e.awakens && (
                <div className={line('line awaken', awakenLine(e.awakens))}>
                  {awakenLine(e.awakens)}{' '}
                  <button className="link" title="Show the awakened version" onClick={() => setText(`"${e.awakens!.name.toLowerCase()}"`)}>
                    show it
                  </button>
                </div>
              )}
              {e.awakenedFrom && (
                <div className={line('line awaken', awakenedFromLine(e.awakenedFrom))}>
                  {awakenedFromLine(e.awakenedFrom)}{' '}
                  <button className="link" title="Show the item it is made from" onClick={() => setText(`"${e.awakenedFrom!.name.toLowerCase()}"`)}>
                    show it
                  </button>
                </div>
              )}
              {e.sourceLines?.map((l, i) => (
                <div key={'src' + i} className={line('line source', l)}>
                  {l}
                </div>
              ))}
              {e.sources?.includes('none' satisfies SourceKind) && <div className="line source">No source in the loot tables: a quest reward, or not obtainable</div>}
              {e.note && <div className={line('line note', e.note)}>{e.note}</div>}
              <div className="rec">{e.record}</div>
              {(
                <div className="actions">
                  <button className={'ghost pin' + (pins.has(e.record) ? ' on' : '')} aria-pressed={pins.has(e.record)} title="Pinned items are marked when you find them: on the Live tab and among the items you own" onClick={() => void pins.toggle(e.record).catch((x) => setError((x as Error).message))}>
                    {pins.has(e.record) ? '★ Pinned' : '☆ Pin'}
                  </button>
                  {onBench && e.type !== 'prefix' && e.type !== 'suffix' && e.type !== 'augment' && (
                    <>
                      <button className="pick" title="Beside what the character wears in that slot" onClick={() => onBench(e, false)}>
                        Compare
                      </button>
                      <button className="pick" title="Roll a drop of this item: its prefix and suffix by the game's chances. A roll can be added to a character or the shared stash." onClick={() => onBench(e, true)}>
                        Roll a drop
                      </button>
                    </>
                  )}
                  {onEquip && e.type !== 'prefix' && e.type !== 'suffix' && (
                    <button className="pick" title={e.type === 'component' || e.type === 'augment' ? 'Attach it to something the character wears' : 'Wear it on the open character, in the app: the game save is not changed'} onClick={() => onEquip(e)}>
                      Equip
                    </button>
                  )}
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
