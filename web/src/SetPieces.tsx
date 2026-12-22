import { useEffect, useState } from 'react';
import type { SetMember } from '../../src/core/candidates.ts';
import { api } from './api.ts';

/** The items of a set by name, the worn ones marked, with a way to put the whole set on the open character. */
export function SetPieces({ set, members, worn, onEquipAll }: { set: string; members?: SetMember[]; /** Records worn now, in lower case. */ worn?: Set<string>; /** Puts every piece on; answers with what it did. */ onEquipAll?: (set: string, keep: boolean) => Promise<string> }) {
  const [list, setList] = useState(members);
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    setError('');
    if (members) return setList(members);
    let stale = false;
    api
      .setMembers(set)
      .then((l) => !stale && setList(l))
      .catch((e) => !stale && setError((e as Error).message));
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [set, members]);
  const all = !!list?.length && !!worn && list.every((m) => worn.has(m.record.toLowerCase()));
  return (
    <div className="setpieces">
      <div className="line sub">
        <span className="dim">Items in the set: </span>
        {list?.map((m, i) => (
          <span key={m.record}>
            {i > 0 && ', '}
            <span className={worn?.has(m.record.toLowerCase()) ? 'wornpiece' : undefined} title={worn?.has(m.record.toLowerCase()) ? 'Worn now' : undefined}>
              {m.name}
              {worn?.has(m.record.toLowerCase()) ? ' ✓' : ''}
            </span>
          </span>
        ))}
      </div>
      {onEquipAll && !all && (
        <div className="setequip">
          <button
            className="pick"
            disabled={busy}
            title="Wear every item of the set on the open character, in the app: the game save is not changed"
            onClick={() => {
              setBusy(true);
              setError('');
              onEquipAll(set, keep)
                .then(setSaid)
                .catch((e) => setError((e as Error).message))
                .finally(() => setBusy(false));
            }}
          >
            Equip all in set
          </button>
          <label>
            <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> keep my components and augments where they fit
          </label>
        </div>
      )}
      {said && <div className="meta good">{said}</div>}
      {error && <div className="banner bad">{error}</div>}
    </div>
  );
}
