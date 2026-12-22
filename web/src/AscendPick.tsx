import { useEffect, useState } from 'react';
import type { SimResult } from '../../src/core/engine/sim.ts';
import type { AscendChance, AscendInfo } from '../../src/core/roll.ts';
import { api } from './api.ts';

const pct = (x: number) => (x >= 0.1 ? `${(x * 100).toFixed(0)}%` : `${(x * 100).toFixed(1)}%`);

/** The names of the classes a character has points in. */
export const classesOf = (sim: SimResult | undefined) => (sim ? sim.skills.filter((s) => s.cls === 'Skill_Mastery' && s.base > 0).map((s) => s.name) : []);

/** Draw one bonus by the chances listed. */
export function drawAscended(info: AscendInfo): string {
  let x = Math.random() * info.list.reduce((a, e) => a + e.chance, 0);
  for (const e of info.list) if ((x -= e.chance) < 0) return e.record;
  return info.list[info.list.length - 1]?.record ?? '';
}

/**
 * The ascended bonus of an item: rolled by the game's chances, or chosen. `value` is the bonus's
 * record, empty for none. With a character's classes, class bonuses can be held to those classes.
 */
export function AscendPick({ record, classes, value, onChange }: { record: string; classes: string[]; value: string; onChange: (record: string) => void }) {
  const [mine, setMine] = useState(classes.length > 0);
  const [info, setInfo] = useState<AscendInfo>();
  const [error, setError] = useState('');
  const only = mine && classes.length ? classes : [];
  useEffect(() => {
    let stale = false;
    // the list for another item or other classes is not rolled from while this one is fetched
    setInfo(undefined);
    api
      .ascendInfo(record, only)
      .then((r) => !stale && (setInfo(r), setError('')))
      .catch((e) => !stale && setError((e as Error).message));
    return () => {
      stale = true;
    };
  }, [record, only.join('|')]);

  if (error) return <div className="banner bad">{error}</div>;
  if (!info) return <div className="meta">Reading the ascension tables…</div>;
  if (!info.can) return <div className="meta">The game cannot ascend this kind of item.</div>;
  const groups = new Map<string, AscendChance[]>();
  for (const e of info.list) {
    const g = e.group === 'general' ? 'General' : (e.cls ?? 'Class');
    groups.set(g, [...(groups.get(g) ?? []), e]);
  }
  const chosen = info.list.find((e) => e.record === value.toLowerCase());
  return (
    <div className="ascend">
      <div className="meta">
        Ascending an item gives it one bonus: {pct(info.general)} a general one, {pct(info.ofClass)} one that changes a class skill. The chances are from the game's ascension formula for this rarity; its tables are taken as equally likely.
      </div>
      <div className="rollrow">
        <label>
          Ascended bonus{' '}
          <select value={chosen ? chosen.record : value ? value : ''} onChange={(e) => onChange(e.target.value)}>
            <option value="">none</option>
            {value && !chosen && <option value={value}>the one it has (not among these)</option>}
            {[...groups].map(([g, l]) => (
              <optgroup key={g} label={g}>
                {l.map((e) => (
                  <option key={e.record} value={e.record}>
                    {e.label.length > 90 ? e.label.slice(0, 88) + '…' : e.label} ({pct(e.chance)})
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <button onClick={() => onChange(drawAscended(info))}>{value ? 'Roll again' : 'Roll'}</button>
        {classes.length > 0 && (
          <label className="picker" title="Whether the game holds class bonuses to the classes of the character that ascends the item is not in the game data. Untick to roll among every class.">
            <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
            <span>Class bonuses only for {classes.join(' and ')}</span>
          </label>
        )}
      </div>
      {chosen && (
        <div className="ascended">
          {chosen.cls && <b>{chosen.cls}: </b>}
          {chosen.lines.map((l, i) => (
            <div key={i} className="line">
              {l}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
