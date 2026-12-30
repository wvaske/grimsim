import { useEffect, useState } from 'react';
import type { SeenAffix, SeenVariant } from '../../src/core/seen.ts';
import { api } from './api.ts';

const day = (t: number) => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

function Affix({ a, kind }: { a?: SeenAffix; kind: string }) {
  if (!a) return <span className="dim">no {kind}</span>;
  return (
    <span className={'affix ' + (a.rare ? 'rarity-rare' : 'rarity-magical')} title={`${kind}: ${a.rare ? 'rare' : 'magic'}`}>
      {a.name}
      <small> {a.rare ? 'rare' : 'magic'} {kind}</small>
    </span>
  );
}

/** One seen copy: its affixes with how rare each is, what was on it, when it was seen and where it is. */
export function SeenRow({ v }: { v: SeenVariant }) {
  return (
    <div className="seenrow">
      <div>
        <Affix a={v.prefix} kind="prefix" /> · <Affix a={v.suffix} kind="suffix" />
        {v.stack > 1 ? ` · ×${v.stack}` : ''}
      </div>
      {v.ascendant && <div className="line sub ascended">Ascended: {v.ascendant.lines.join(', ') || 'a bonus the game data does not describe'}</div>}
      {(v.component || v.augment || v.modifier) && (
        <div className="line sub">
          {[v.component && `Component: ${v.component}${v.relicBonus ? ` (${v.relicBonus})` : ''}`, v.augment && `Augment: ${v.augment}`, v.modifier && `Also: ${v.modifier}`].filter(Boolean).join(' · ')}
        </div>
      )}
      <div className="meta">
        {v.initial ? `Already there when the record began (${day(v.first)})` : `First seen ${day(v.first)}`}
        {v.last > v.first ? `, last seen ${day(v.last)}` : ''} ·{' '}
        {v.held ? <span className="good">held now{v.places.length ? `: ${v.places.join(', ')}` : ''}</span> : <span className="warnc">not held now</span>} · seed {v.seed}
      </div>
    </div>
  );
}

/** Every copy of an item the saves have held. With `onPick`, one of them can be chosen. */
export function SeenList({ record, picked, onPick, onLoaded, onEquip }: { record: string; picked?: string; onPick?: (v?: SeenVariant) => void; onLoaded?: (l: SeenVariant[]) => void; /** Shows "Equip" on each copy. */ onEquip?: (v: SeenVariant) => void }) {
  const [list, setList] = useState<SeenVariant[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let stale = false;
    setList(undefined);
    setError('');
    api
      .seenItems(record)
      .then((l) => {
        if (stale) return;
        setList(l);
        onLoaded?.(l);
      })
      .catch((e) => !stale && setError((e as Error).message));
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record]);
  if (error) return <div className="banner bad">{error}</div>;
  if (!list) return <div className="meta">Looking through the records…</div>;
  if (!list.length) return <div className="meta">No save has held this item since the records began.</div>;
  return (
    <div className="seenlist">
      {list.map((v) => (
        <label key={v.key} className={'seenpick' + (picked === v.key ? ' on' : '')}>
          {onPick && <input type="radio" name={'seen-' + record} checked={picked === v.key} onChange={() => onPick(v)} onClick={() => picked === v.key && onPick(undefined)} />}
          <SeenRow v={v} />
          {onEquip && (
            <button
              className="ghost equipseen"
              title="Wear this copy on the open character as it was seen, in the app: the game save is not changed"
              onClick={(e) => {
                // not a choice of the row it sits in
                e.preventDefault();
                onEquip(v);
              }}
            >
              Equip…
            </button>
          )}
        </label>
      ))}
    </div>
  );
}
