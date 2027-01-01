import { useEffect, useRef, useState } from 'react';
import type { SeenVariant } from '../../src/core/seen.ts';
import { SeenList } from './SeenList.tsx';
import type { SimResult } from '../../src/core/engine/sim.ts';
import { OTHER_RING, slotWords, type Build, type Slot } from '../../src/core/engine/types.ts';
import type { ItemEntry } from '../../src/core/items.ts';
import type { AffixChance, RollInfo } from '../../src/core/roll.ts';
import { metricsOf, skillPointChange } from '../../src/core/metrics.ts';
import { api, settled, tex, type CharEntry, type Moved, type SaveAdded, type SavePlace } from './api.ts';
import { besideOf, Deltas, ItemCompare, SkillPointsLine } from './ItemCompare.tsx';
import { SLOTS_OF } from './EquipAsk.tsx';
import { AscendPick, classesOf } from './AscendPick.tsx';

const pct = (x: number) => (x >= 0.1 ? `${(x * 100).toFixed(0)}%` : x >= 0.001 ? `${(x * 100).toFixed(1)}%` : x > 0 ? `${(x * 100).toFixed(2)}%` : '0%');
const ANY = '';
const NONE = 'none';
const RARE = 'rare';

function AffixSelect({ label, list, value, onChange }: { label: string; list: AffixChance[]; value: string; onChange: (v: string) => void }) {
  return (
    <label>
      {label}{' '}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value={ANY}>by chance</option>
        <option value={NONE}>none</option>
        {list.some((a) => a.rare) && <option value={RARE}>rare only</option>}
        {[false, true].map((rare) => {
          const group = list.filter((a) => a.rare === rare);
          return group.length ? (
            <optgroup key={String(rare)} label={rare ? 'Rare' : 'Magic'}>
              {group.map((a) => (
                <option key={a.record} value={a.record}>
                  {a.name} ({pct(a.chance)})
                </option>
              ))}
            </optgroup>
          ) : null;
        })}
      </select>
    </label>
  );
}

/**
 * One item of the item database, opened: beside what the character wears in its slot, rolled as
 * the game would drop it, and added to a character's bags or stash or to the shared stash.
 */
export function ItemBench({
  entry,
  startRolled,
  build,
  sim,
  chars,
  charId,
  onClose,
  onEquip,
  onEquipSeen,
}: {
  entry: ItemEntry;
  startRolled: boolean;
  build?: Build;
  sim?: SimResult;
  chars: CharEntry[];
  charId?: string;
  onClose: () => void;
  /** Put the item, as rolled, on the open character in this slot. */
  onEquip?: (slot: Slot, affixes: { prefix?: string; suffix?: string; ascendant?: string }) => void;
  /** Wear a copy the saves have held, as it was. */
  onEquipSeen?: (v: SeenVariant) => void;
}) {
  const [info, setInfo] = useState<RollInfo>();
  const [error, setError] = useState('');
  const [wish, setWish] = useState({ prefix: ANY, suffix: ANY });
  const [rolled, setRolled] = useState({ prefix: '', suffix: '' });
  const [rolls, setRolls] = useState(0);
  const [ascendant, setAscendant] = useState('');
  const slots = SLOTS_OF[entry.type] ?? [];
  const [slot, setSlot] = useState<Slot | undefined>(slots[0]);
  const [trial, setTrial] = useState<{ sim: SimResult; moved?: Moved; now?: { sim: SimResult; moved?: Moved } }>();
  const seq = useRef(0);
  const [seenAll, setSeenAll] = useState<SeenVariant[]>();
  const [seen, setSeen] = useState<SeenVariant>();
  const [seenTrial, setSeenTrial] = useState<{ sim: SimResult; moved?: Moved }>();
  const seenSeq = useRef(0);
  // the seen copy, exactly as it was, tried on the character too
  useEffect(() => {
    setSeenTrial(undefined);
    // whatever is still on its way is for another copy
    const mine = ++seenSeq.current;
    if (!build || !slot || !seen) return;
    const next = structuredClone(build);
    next.equipment[slot] = seen.ref;
    api
      .simulateMoved(next)
      .then((r) => seenSeq.current === mine && setSeenTrial(r))
      .catch((e) => seenSeq.current === mine && setError((e as Error).message));
  }, [build, slot, seen?.key]);

  const roll = (w = wish) => {
    setError('');
    api
      .roll(entry.record, w.prefix || undefined, w.suffix || undefined)
      .then((r) => {
        setRolled(r);
        setRolls((n) => n + 1);
      })
      .catch((e) => setError((e as Error).message));
  };
  useEffect(() => {
    api
      .rollInfo(entry.record)
      .then(setInfo)
      .catch((e) => setError((e as Error).message));
    if (startRolled) roll();
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  // the item, as rolled, tried on the character
  useEffect(() => {
    // what was tried before is for another slot or another roll
    setTrial(undefined);
    if (!build || !slot) return;
    const mine = ++seq.current;
    const next = structuredClone(build);
    next.equipment[slot] = { base: entry.record, prefix: rolled.prefix || undefined, suffix: rolled.suffix || undefined, ascendant: ascendant || undefined };
    const listed = !!build.skillPriority?.length;
    Promise.all([api.simulateMoved(next), listed ? api.simulateMoved(build) : undefined])
      .then(([after, now]) => seq.current === mine && setTrial({ sim: after.sim, moved: after.moved, now }))
      .catch((e) => seq.current === mine && setError((e as Error).message));
  }, [build, slot, rolled.prefix, rolled.suffix, ascendant]);

  const nameOf = (list: AffixChance[] | undefined, rec: string) => list?.find((a) => a.record === rec)?.name ?? '';
  const fullName = [nameOf(info?.prefixes, rolled.prefix), entry.name, nameOf(info?.suffixes, rolled.suffix)].filter(Boolean).join(' ');
  const canRoll = !!info && info.prefixes.length + info.suffixes.length > 0;
  const now = sim && (trial?.now ?? { sim });

  return (
    <div className="overlay" onClick={onClose}>
      <section className="panel trial bench" role="dialog" aria-label={entry.name} onClick={(e) => e.stopPropagation()}>
        <div className="title">
          <h3 className={'rarity-' + entry.rarity.toLowerCase()}>
            {entry.bitmap && <img className="art" src={tex(entry.bitmap)} alt="" />} {fullName}
          </h3>
          <button className="ghost" onClick={onClose}>
            Close
          </button>
        </div>
        {error && <div className="banner bad">{error}</div>}

        <h4>Roll a drop</h4>
        {!info && <div className="meta">Reading the loot tables…</div>}
        {info && !canRoll && (
          <div className="meta">
            {info.tables ? `The ${info.tables} loot tables that drop this give it no prefix or suffix: every drop is the item as it is.` : 'No loot table drops this with a prefix or suffix: it comes as it is.'} The numbers on it are rolled by the game from the seed it gets when it is added.
          </div>
        )}
        {info && canRoll && (
          <>
            <div className="meta">
              From {info.tables} loot {info.tables === 1 ? 'table' : 'tables'}, at item level {info.level}: {pct(info.plain)} of drops have no affix, {pct(info.rare)} have a rare one. Choose a prefix or suffix to hold a roll to it, or “rare only” to roll among the rare ones; the other is still rolled, among the drops that have yours.
            </div>
            <div className="rollrow">
              <AffixSelect label="Prefix" list={info.prefixes} value={wish.prefix} onChange={(v) => setWish({ ...wish, prefix: v })} />
              <AffixSelect label="Suffix" list={info.suffixes} value={wish.suffix} onChange={(v) => setWish({ ...wish, suffix: v })} />
              <button onClick={() => roll()}>{rolls ? 'Roll again' : 'Roll'}</button>
              {(rolled.prefix || rolled.suffix) && (
                <button className="ghost" onClick={() => setRolled({ prefix: '', suffix: '' })}>
                  Plain item
                </button>
              )}
            </div>
            <div className="meta">
              {rolls ? `Roll ${rolls}: ` : 'Not rolled yet: '}
              <b>{fullName}</b>
            </div>
          </>
        )}

        {slots.length > 0 && entry.type !== 'relic' && (
          <>
            <h4>Ascend it</h4>
            <AscendPick record={entry.record} classes={classesOf(sim)} value={ascendant} onChange={setAscendant} />
            {ascendant && <div className="meta">The ascended bonus counts in the comparison below and when you equip it here. It is not written when the item is added to a game save.</div>}
          </>
        )}

        <AddToSave entry={entry} rolled={rolled} info={info} fullName={fullName} chars={chars} charId={charId} />

        <h4>
          Copies your saves have held <small className="dim">{seenAll ? `${seenAll.length} seen` : ''}</small>
        </h4>
        <SeenList record={entry.record} picked={seen?.key} onPick={setSeen} onLoaded={setSeenAll} onEquip={slots.length ? onEquipSeen : undefined} />
        {seenAll && seenAll.length > 0 && <div className="meta">Choose one to put it beside the new item and what is worn. Click it again to let it go.</div>}
        {seen && !seen.held && <AddToSave entry={entry} rolled={rolled} info={info} fullName={seen.name} chars={chars} charId={charId} seen={seen} />}
        {seen?.held && <div className="meta">A save holds this copy now{seen.places.length ? ` (${seen.places.join(', ')})` : ''}, so there is nothing to send back.</div>}

        {slots.length > 0 && build && sim && (
          <>
            <h4>
              Beside what {build.name} wears{' '}
              {slots.length > 1 && (
                <select aria-label="Slot" value={slot} onChange={(e) => setSlot(e.target.value as Slot)}>
                  {slots.map((s) => (
                    <option key={s} value={s}>
                      {slotWords(s)}
                    </option>
                  ))}
                </select>
              )}{' '}
              {onEquip &&
                slot &&
                // a ring: either finger, whichever one is being looked at
                (OTHER_RING[slot] ? slots : [slot]).map((s) => (
                  <button key={s} className="ghost" title="Wear it on the open character, in the app: the game save is not changed" onClick={() => onEquip(s, { prefix: rolled.prefix || undefined, suffix: rolled.suffix || undefined, ascendant: ascendant || undefined })}>
                    Equip in {slotWords(s)}…
                  </button>
                ))}
            </h4>
            {!trial && <div className="meta">Trying it on…</div>}
            {trial && now && slot && (
              <>
                <Deltas now={metricsOf(settled(now))} after={metricsOf(settled(trial))} />
                <SkillPointsLine points={skillPointChange(settled(now), settled(trial))} />
                {seen && seenTrial && (
                  <div className="seendelta">
                    <b>The seen copy instead:</b> <Deltas now={metricsOf(settled(now))} after={metricsOf(settled(seenTrial))} />
                  </div>
                )}
                <ItemCompare next={trial.sim.items.find((i) => i.slot === slot)} current={sim.items.filter((i) => i.slot === slot)} currentTitle={OTHER_RING[slot] ? `Worn in ${slotWords(slot)} (replaced)` : undefined} third={seen && seenTrial?.sim.items.find((i) => i.slot === slot)} thirdTitle="Seen copy" beside={besideOf(sim, slot)} />
              </>
            )}
          </>
        )}
        {slots.length > 0 && !build && <div className="meta">Open a character to see this beside what it wears.</div>}
      </section>
    </div>
  );
}

function AddToSave({ entry, rolled, info, fullName, chars, charId, seen }: { entry: ItemEntry; rolled: { prefix: string; suffix: string }; info?: RollInfo; fullName: string; chars: CharEntry[]; charId?: string; /** A copy the saves once held, to send back as it was. */ seen?: SeenVariant }) {
  // the saves the game plays from first, then copies kept on this machine
  const real = [...chars.filter((c) => c.source === 'ssh'), ...chars.filter((c) => c.source === 'local')];
  const [to, setTo] = useState(real.find((c) => c.id === charId)?.id ?? real[0]?.id ?? '');
  const [places, setPlaces] = useState<SavePlace[]>();
  const [problem, setProblem] = useState('');
  const [place, setPlace] = useState(0);
  const [stack, setStack] = useState(1);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<SaveAdded & { where: string }>();
  const [error, setError] = useState('');

  const load = () => {
    if (!to) return;
    setPlaces(undefined);
    api
      .savePlaces(to, entry.record)
      .then((r) => {
        setPlaces(r.places);
        setProblem(r.problem ?? '');
        setPlace(Math.max(0, r.places.findIndex((p) => p.room > 0)));
      })
      .catch((e) => setError((e as Error).message));
  };
  // the list of characters can arrive after the item was opened
  useEffect(() => {
    if (!real.some((c) => c.id === to) && real.length) setTo(real.find((c) => c.id === charId)?.id ?? real[0].id);
  }, [real.map((c) => c.id).join('|')]);
  useEffect(load, [to]);
  useEffect(() => setAsking(false), [to, place, rolled.prefix, rolled.suffix, stack, seen?.key]);
  useEffect(() => setDone(undefined), [seen?.key]);

  const who = real.find((c) => c.id === to);
  const chosen = places?.[place];
  const write = () => {
    if (!chosen) return;
    setBusy(true);
    setError('');
    setDone(undefined);
    api
      .saveAdd(to, chosen.place, seen ? { base: entry.record, seenKey: seen.key } : { base: entry.record, prefix: rolled.prefix || undefined, suffix: rolled.suffix || undefined, stack })
      .then((r) => {
        setDone({ ...r, where: `${chosen.place.kind === 'shared' ? '' : `${who?.name}: `}${chosen.label}` });
        load();
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => {
        setBusy(false);
        setAsking(false);
      });
  };

  if (!real.length) return null;
  return (
    <>
      <h4>{seen ? 'Send the seen copy back to a save' : 'Add to a save'}</h4>
      {seen && (
        <div className="meta">
          It comes back with its own prefix, suffix and rolls (its seed).{seen.component || seen.augment || seen.ascendant ? ' What was attached to it is not written: ' + [seen.component && 'its component', seen.augment && 'its augment', seen.ascendant && 'its ascended bonus'].filter(Boolean).join(', ') + '.' : ''}
        </div>
      )}
      <div className="rollrow">
        <label>
          Character{' '}
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            {real.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.source === 'ssh' ? ' (on the game machine)' : ' (copy on this machine)'}
              </option>
            ))}
          </select>
        </label>
        <label>
          Where{' '}
          <select value={place} onChange={(e) => setPlace(Number(e.target.value))} disabled={!places}>
            {places?.map((p, i) => (
              <option key={i} value={i} disabled={!p.room}>
                {p.label}
                {p.room ? '' : ' (no room)'}
              </option>
            ))}
          </select>
        </label>
        {!seen && (info?.maxStack ?? 1) > 1 && (
          <label>
            How many <input type="number" min={1} max={info!.maxStack} value={stack} onChange={(e) => setStack(Math.max(1, Math.min(info!.maxStack, Math.floor(Number(e.target.value)) || 1)))} />
          </label>
        )}
        {!asking && (
          <button disabled={!chosen?.room || !!problem || busy} onClick={() => setAsking(true)}>
            {seen ? 'Send it…' : 'Add it…'}
          </button>
        )}
      </div>
      {problem && <div className="meta">{problem}</div>}
      {asking && chosen && (
        <div className="banner warn">
          This writes <b>{fullName}</b> into {chosen.place.kind === 'shared' ? 'the' : `${who?.name}'s`} {chosen.label.toLowerCase()} in the game's save{who?.source === 'ssh' ? ' on the other machine' : ''}. Grim Dawn has to be closed there. A copy of the save as it is now is kept first.{' '}
          <button disabled={busy} onClick={write}>
            {busy ? 'Writing…' : 'Write it'}
          </button>{' '}
          <button className="ghost" disabled={busy} onClick={() => setAsking(false)}>
            Cancel
          </button>
        </div>
      )}
      {error && <div className="banner bad">{error}</div>}
      {done && (
        <div className="banner good">
          Added {done.name} to {done.where}, column {done.x + 1}, row {done.y + 1}. The old save is kept at {done.backup}
          {done.remoteBackup ? ` (and on the other machine at ~/${done.remoteBackup})` : ''}.
        </div>
      )}
    </>
  );
}
