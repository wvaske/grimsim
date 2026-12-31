import { useEffect, useState } from 'react';
import type { SimResult } from '../../src/core/engine/sim.ts';
import { slotWords, type Build, type Slot } from '../../src/core/engine/types.ts';
import type { ItemEntry } from '../../src/core/items.ts';
import { fitLabel, fitsClass } from '../../src/core/fits.ts';
import type { SeenVariant } from '../../src/core/seen.ts';
import { api } from './api.ts';

/** The slots an item of each type can be worn in. */
export const SLOTS_OF: Record<string, Slot[]> = {
  head: ['head'],
  amulet: ['amulet'],
  chest: ['chest'],
  legs: ['legs'],
  feet: ['feet'],
  hands: ['hands'],
  ring: ['ring1', 'ring2'],
  waist: ['waist'],
  shoulders: ['shoulders'],
  medal: ['medal'],
  relic: ['relic'],
  weapon: ['mainhand', 'offhand'],
  offhand: ['offhand'],
  shield: ['offhand'],
};

/** Whether what is worn in a slot has a component or an augment: the question to ask before another item takes its place. */
export const hasAttached = (build: Build, slot: Slot) => !!(build.equipment[slot]?.component || build.equipment[slot]?.augment);

export interface EquipAskProps {
  entry: ItemEntry;
  build: Build;
  sim: SimResult;
  /** Only this slot; otherwise any the item can go in. */
  slot?: Slot;
  /** Where there is a choice, the slot to start on. */
  prefer?: Slot;
  /** A prefix and suffix the item was rolled with. */
  affixes?: { prefix?: string; suffix?: string; ascendant?: string };
  /** A copy a save has held: it goes on as it was, and what a player put on it can be kept or dropped. */
  variant?: SeenVariant;
  /** The change to make to the build, and words for what it was. */
  onEquip: (fn: (b: Build) => void, done: string) => void;
  onClose: () => void;
}

/**
 * Before an item goes on the character: which slot, and whether the component and augment of what
 * is worn there move onto it or are dropped. A component or augment asks which worn item it goes on,
 * and offers only those it can go on.
 */
export function EquipAsk({ entry, build, sim, slot: only, prefer, affixes, variant, onEquip, onClose }: EquipAskProps) {
  const part = entry.type === 'component' || entry.type === 'augment' ? entry.type : undefined;
  const worn = new Map(sim.items.map((it) => [it.slot, it]));
  const slots: Slot[] = part
    ? sim.items.filter((it) => build.equipment[it.slot] && (!only || it.slot === only) && fitsClass(entry.fits, it.itemClass)).map((it) => it.slot)
    : (SLOTS_OF[entry.type] ?? []).filter((s) => (!only || s === only) && !(s === 'offhand' && /2h$/.test(entry.fitsAs ?? '')));
  // an empty slot first, so that nothing is replaced without need
  const [slot, setSlot] = useState<Slot | undefined>(() => (prefer && slots.includes(prefer) ? prefer : part ? (slots.find((s) => !build.equipment[s]?.[part]) ?? slots[0]) : (slots.find((s) => !build.equipment[s]) ?? slots[0])));
  const [keep, setKeep] = useState({ component: true, augment: true });
  /** What the seen copy came with and a player can put on or take off in the game: kept on it unless unticked. */
  const [own, setOwn] = useState({ component: true, augment: true, ascendant: true });
  const ref = variant?.ref;
  /** Whether the copy's own component or augment goes on with it: then the worn one has no place. */
  const brings = (role: 'component' | 'augment') => !!ref?.[role] && own[role];
  /** What the worn component and augment can go on, by record (lower case); undefined until read. */
  const [fits, setFits] = useState<Map<string, string[] | undefined>>();
  const [error, setError] = useState('');

  const cur = slot ? build.equipment[slot] : undefined;
  const attached = [cur?.component, cur?.augment].filter((r): r is string => !!r);
  useEffect(() => {
    if (part || !attached.length) return;
    let stale = false;
    api
      .searchItems({ records: attached, limit: 10 })
      // a record the game data no longer has is known too: nothing says what it fits
      .then((r) => !stale && setFits((was) => new Map([...(was ?? []), ...attached.map((a) => [a.toLowerCase(), undefined] as const), ...r.items.map((e) => [e.record.toLowerCase(), e.fits] as const)])))
      .catch((e) => !stale && setError((e as Error).message));
    return () => {
      stale = true;
    };
  }, [attached.join('|')]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  const it = slot ? worn.get(slot) : undefined;
  const nameOf = (role: 'component' | 'augment') => it?.parts.find((p) => p.role === role)?.name ?? role;
  /** Whether a worn component or augment can go on the new item; true while that is not known. */
  const canGo = (record: string | undefined) => {
    const f = record ? fits?.get(record.toLowerCase()) : undefined;
    return !f?.length || !entry.fitsAs || f.includes(entry.fitsAs);
  };
  // until it is known what the worn component and augment fit, nothing is equipped: not on a failed look either
  const waiting = !part && attached.some((r) => !fits?.has(r.toLowerCase()));

  const equip = () => {
    if (!slot) return;
    if (part) {
      onEquip(
        (b) => {
          const on = b.equipment[slot];
          if (!on) return;
          if (part === 'component' && on.component?.toLowerCase() !== entry.record.toLowerCase()) delete on.relicBonus;
          on[part] = entry.record;
        },
        `Put ${entry.name} on ${it?.name ?? slot}`,
      );
      return;
    }
    const c = keep.component && canGo(cur?.component);
    const a = keep.augment && canGo(cur?.augment);
    if (ref) {
      onEquip((b) => {
        const was = b.equipment[slot];
        b.equipment[slot] = {
          base: entry.record,
          prefix: ref.prefix || undefined,
          suffix: ref.suffix || undefined,
          modifier: ref.modifier || undefined,
          seed: ref.seed,
          ascendant: own.ascendant ? ref.ascendant || undefined : undefined,
          // its own, or what was worn there, or nothing
          component: brings('component') ? ref.component : c ? was?.component : undefined,
          relicBonus: brings('component') ? ref.relicBonus : c ? was?.relicBonus : undefined,
          augment: brings('augment') ? ref.augment : a ? was?.augment : undefined,
        };
      }, `Equipped ${variant.name} in ${slotWords(slot)}`);
      return;
    }
    onEquip((b) => {
      const was = b.equipment[slot];
      b.equipment[slot] = { base: entry.record, prefix: affixes?.prefix || undefined, suffix: affixes?.suffix || undefined, ascendant: affixes?.ascendant || undefined, component: c ? was?.component : undefined, relicBonus: c ? was?.relicBonus : undefined, augment: a ? was?.augment : undefined };
    }, `Equipped ${entry.name} in ${slotWords(slot)}`);
  };

  /** What the seen copy has of its own. */
  const ownRow = (role: 'component' | 'augment' | 'ascendant') => {
    if (!ref?.[role]) return null;
    const what = role === 'ascendant' ? variant!.ascendant?.lines.join(', ') || 'a bonus the game data does not describe' : `${variant![role]}${role === 'component' && variant!.relicBonus ? ` (${variant!.relicBonus})` : ''}`;
    return (
      <label className="picker keeprow" key={'own-' + role}>
        <input type="checkbox" checked={own[role]} onChange={(e) => setOwn({ ...own, [role]: e.target.checked })} />
        <span>
          Keep its {role === 'ascendant' ? 'ascended bonus' : role} <b>{what}</b>
          {!own[role] && <em> (dropped)</em>}
        </span>
      </label>
    );
  };
  const row = (role: 'component' | 'augment') => {
    const record = cur?.[role];
    // the copy's own takes that place
    if (!record || brings(role)) return null;
    const ok = canGo(record);
    return (
      <label className="picker keeprow" key={role}>
        <input type="checkbox" checked={keep[role] && ok} disabled={!ok} onChange={(e) => setKeep({ ...keep, [role]: e.target.checked })} />
        <span>
          Keep the {role} <b>{nameOf(role)}</b> on the new item
          {!ok && <em> (it cannot go on {entry.fitsAs ? `a ${fitLabel(entry.fitsAs)}` : 'this'}: it is dropped)</em>}
          {ok && !keep[role] && <em> (dropped)</em>}
        </span>
      </label>
    );
  };

  return (
    <div className="overlay" onClick={onClose}>
      <section className="panel trial equipask" role="dialog" aria-label={`Equip ${entry.name}`} onClick={(e) => e.stopPropagation()}>
        <div className="title">
          <h3>
            {part ? 'Attach' : 'Equip'} <span className={'rarity-' + (variant?.rarity ?? entry.rarity).toLowerCase()}>{variant?.name ?? entry.name}</span>
          </h3>
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
        </div>
        {error && <div className="banner bad">{error}{waiting ? ' Whether the component and augment fit could not be checked: close this and try again.' : ''}</div>}
        {!slots.length && <div className="meta">{part ? `${build.name} wears nothing this ${part} can go on${entry.fits ? ` (${entry.fits.map(fitLabel).join(', ')})` : ''}.` : 'This cannot be worn.'}</div>}
        {slots.length > 0 && slot && (
          <>
            <label className="picker">
              <span>{part ? 'On' : 'In'}</span>
              <select aria-label={part ? 'The item it goes on' : 'Slot'} value={slot} disabled={slots.length === 1} onChange={(e) => setSlot(e.target.value as Slot)}>
                {slots.map((s) => (
                  <option key={s} value={s}>
                    {slotWords(s)}
                    {worn.get(s) ? `: ${worn.get(s)!.name}` : ': empty'}
                  </option>
                ))}
              </select>
            </label>
            {part ? (
              <div className="meta">{cur?.[part] ? `It takes the place of the ${part} ${nameOf(part)}.` : `${it?.name ?? 'The item'} has no ${part} yet.`}</div>
            ) : (
              <>
                <div className="meta">{it ? `It takes the place of ${it.name}.` : 'Nothing is worn there.'}</div>
                {variant && (ref?.component || ref?.augment || ref?.ascendant) && <div className="meta">This copy was seen with these on it. Untick what should not come along.</div>}
                {ownRow('component')}
                {ownRow('augment')}
                {ownRow('ascendant')}
                {row('component')}
                {row('augment')}
              </>
            )}
            <div className="meta">This changes {build.name} in the app. The game save is not touched.</div>
            <div className="actions">
              <button disabled={waiting} onClick={equip}>
                {part ? 'Attach' : 'Equip'}
              </button>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
