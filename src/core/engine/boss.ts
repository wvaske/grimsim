import { str, num, type GameDB } from '../gamedb.ts';
import { Bag } from './bag.ts';
import { RESIST_TYPES, summarizeDebuffs, type DebuffEffect, type DebuffSource } from './debuffs.ts';
import { simulatePet, type AttackView, type SimResult, type StatValue } from './sim.ts';
import { TYPE_LABEL } from './types.ts';

/** A creature that can be fought in the boss simulator. */
export interface BossOption {
  record: string;
  name: string;
  /** Boss, SuperBoss (nemeses and the like), Quest or Hero. */
  kind: string;
  /** The game data's own note on the record, which tells versions of one boss apart (such as the difficulty). */
  note: string;
  minLevel: number;
  maxLevel: number;
}

const KINDS = ['SuperBoss', 'Boss', 'Quest', 'Hero'];
const lists = new WeakMap<GameDB, BossOption[]>();

/** Every named boss, quest creature and hero in the game data, the biggest first. */
export function bossList(db: GameDB): BossOption[] {
  let l = lists.get(db);
  if (!l) {
    l = [];
    for (const p of db.names()) {
      if (db.classOf(p) !== 'Monster' || !p.startsWith('records/creatures/enemies/')) continue;
      const r = db.get(p)!;
      const kind = str(r.monsterClassification);
      const name = db.tag(r.description);
      if (!KINDS.includes(kind) || !name || /^tag/i.test(name)) continue;
      l.push({ record: p, name, kind, note: str(r.FileDescription), minLevel: num(r.minLevel) || 1, maxLevel: num(r.maxLevel) || 250 });
    }
    l.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.name.localeCompare(b.name) || a.record.localeCompare(b.record));
    lists.set(db, l);
  }
  return l;
}

/** One reduction of one resistance, with who puts it there and when it is on. */
export interface ReductionPart {
  owner: string;
  name: string;
  /** stack: "-X% resistance", adds up across skills. flat: "X reduced resistance", highest only. percent: "X% reduced resistance", highest only. */
  kind: 'stack' | 'flat' | 'percent';
  value: number;
  always: boolean;
  /** When it is on, in words. */
  when: string;
  /** Counted in the column it belongs to: a flat or percent reduction that a higher one outdoes is not. */
  counted: { always: boolean; all: boolean };
}

/** What happens to one resistance of the one being hit. */
export interface ResistFight {
  type: string;
  label: string;
  /** Before any reduction; for the character, before the cap. */
  base: number;
  /** The most it can be; only the character has one. */
  cap?: number;
  /** With only what can be on the whole fight. */
  always: number;
  /** With everything on at once. */
  all: number;
  /** Damage of this type that gets through, as a share of the hit: with the constant reductions, and with everything. */
  takenAlways: number;
  takenAll: number;
  parts: ReductionPart[];
}

export interface BossSource extends DebuffSource {
  always: boolean;
  when: string;
}

export interface BossFight {
  boss: {
    record: string;
    name: string;
    kind: string;
    note: string;
    level: number;
    stats: StatValue[];
    attacks: AttackView[];
    passives: { name: string; level: number; lines: string[] }[];
  };
  /** The boss's resistances, and what the character and its pets take off them. */
  onBoss: ResistFight[];
  /** The character's resistances, and what the boss takes off them. */
  onYou: ResistFight[];
  /** Everything the character and pets put on the boss, resistance or not. */
  yours: BossSource[];
  /** Everything the boss puts on the character. */
  theirs: BossSource[];
  notes: string[];
}

/** The game's order: the stacking amount comes off first, then the percent reduction scales what is left above zero, then the flat one comes off. */
export function reduceResist(base: number, stack: number, percent: number, flat: number): number {
  let v = base - stack;
  if (v > 0) v *= 1 - percent / 100;
  return v - flat;
}

const whenOf = (s: DebuffSource) => s.timing?.text ?? 'on gear: lands with every hit';
const alwaysOf = (s: DebuffSource) => s.timing?.always ?? true;

/**
 * Whether one effect of a source can be on the whole fight. An effect with a time or a chance of its
 * own is judged by those against the source's recharge; one without goes by the source as a whole.
 */
function effectAlways(s: DebuffSource, e: DebuffEffect): boolean {
  const t = s.timing;
  if (!t) return true;
  if (e.chance !== undefined && e.chance < 100) return false;
  if (e.duration !== undefined && t.recharge) return e.duration >= t.recharge;
  // the source is timed only because another of its effects has a chance to land
  if (!t.always && e.chance === undefined && s.effects.some((x) => x.chance !== undefined && x.chance < 100)) return !t.recharge || (e.duration ?? t.duration ?? 0) >= t.recharge;
  return t.always;
}
const effectWhen = (s: DebuffSource, e: DebuffEffect) => {
  const t = s.timing;
  if (!t || e.duration === undefined || !t.recharge || e.duration === t.duration) return whenOf(s);
  return e.duration >= t.recharge ? `lasts ${e.duration}s, recharge ${t.recharge}s: can be kept up` : `lasts ${e.duration}s of every ${t.recharge}s (${Math.round((e.duration / t.recharge) * 1000) / 10}% of the time)`;
};

export function fights(sources: DebuffSource[], base: (type: string) => { value: number; cap?: number }): ResistFight[] {
  const constant = summarizeDebuffs(sources.map((s) => ({ ...s, effects: s.effects.filter((e) => effectAlways(s, e)) }))).resist;
  const every = summarizeDebuffs(sources).resist;
  return RESIST_TYPES.map((type, i) => {
    const b = base(type);
    const c = constant[i];
    const e = every[i];
    const capped = (v: number) => (b.cap === undefined ? v : Math.min(b.cap, v));
    const always = capped(reduceResist(b.value, c.stack, c.percent, c.flat));
    const all = capped(reduceResist(b.value, e.stack, e.percent, e.flat));
    const parts: ReductionPart[] = [];
    // what the game counts is counted once: of two sources that match it, only the first is marked
    const used = { always: new Set<string>(), all: new Set<string>() };
    for (const s of sources) {
      const who = s.owner === 'You' ? s.name : `${s.name} (${s.owner})`;
      for (const kind of ['stack', 'percent', 'flat'] as const) {
        for (const constantOnly of [true, false]) {
          // the constant and the timed effects of one source are told apart
          const fx = s.effects.filter((x) => x.reduction === kind && x.types.includes(type) && effectAlways(s, x) === constantOnly);
          const value = kind === 'stack' ? fx.reduce((a, x) => a + x.value, 0) : Math.max(0, ...fx.map((x) => x.value));
          if (!value) continue;
          const counts = (r: typeof c, seen: Set<string>, whole: number) => {
            const hit = kind === 'stack' ? r.stackParts.some((p) => p.name === s.name && p.owner === s.owner && p.value === whole) : kind === 'flat' ? r.flatFrom === who && r.flat === value : r.percentFrom === who && r.percent === value;
            const key = `${kind}|${who}|${constantOnly}`;
            if (!hit || seen.has(key)) return false;
            seen.add(key);
            return true;
          };
          // a stacking amount is counted with the source's other stacking effects on this resistance
          const stackOf = (l: DebuffEffect[]) => l.filter((x) => x.reduction === 'stack' && x.types.includes(type)).reduce((a, x) => a + x.value, 0);
          const inAlways = constantOnly && counts(c, used.always, stackOf(s.effects.filter((x) => effectAlways(s, x))));
          const inAll = counts(e, used.all, stackOf(s.effects));
          parts.push({ owner: s.owner, name: s.name, kind, value, always: constantOnly, when: effectWhen(s, fx.find((x) => x.value === value) ?? fx[0]), counted: { always: inAlways, all: inAll } });
        }
      }
    }
    parts.sort((x, y) => Number(y.always) - Number(x.always) || y.value - x.value);
    return { type, label: TYPE_LABEL[type] ?? type, base: b.value, cap: b.cap, always, all, takenAlways: 1 - always / 100, takenAll: 1 - all / 100, parts };
  });
}

/**
 * The character against one boss at a level: what each side takes off the other's resistances, and
 * which of it can be on the whole fight. The boss is worked out the way a pet is: its own stats, its
 * passive skills at their levels, and the debuffs of its attacks.
 */
export function bossFight(db: GameDB, sim: SimResult, record: string, level: number): BossFight {
  const rec = db.get(record);
  if (!rec || db.classOf(record) !== 'Monster') throw new Error('unknown boss');
  const opt = bossList(db).find((b) => b.record === rec._path) ?? { record: rec._path!, name: db.tag(rec.description) || str(rec.FileDescription), kind: str(rec.monsterClassification), note: str(rec.FileDescription), minLevel: 1, maxLevel: 250 };
  const lvl = Math.max(opt.minLevel, Math.min(opt.maxLevel, Math.round(level) || 1));
  const b = simulatePet(db, rec, 1, lvl, new Bag(), new Map());
  const bossResist = new Map(b.resistances.map((r) => [r.type, r.value]));
  const mine = new Map(sim.resistances.map((r) => [r.type, r]));
  const mark = (l: DebuffSource[]): BossSource[] => l.map((s) => ({ ...s, always: alwaysOf(s), when: whenOf(s) })).sort((x, y) => Number(y.always) - Number(x.always) || x.owner.localeCompare(y.owner) || x.name.localeCompare(y.name));
  const theirs = b.debuffs.map((d) => ({ ...d, owner: b.name }));
  const notes = [
    'A reduction counts as constant when it is an aura, a toggle or a passive, has no recharge, or lasts at least as long as its recharge. Everything else is timed.',
    'The boss is taken at the level given; the game sets it from the area and your level. Its resistances are its own plus its passive skills; a buff it casts on itself in the fight is not counted.',
  ];
  if (lvl !== Math.round(level)) notes.push(`This boss only exists from level ${opt.minLevel} to ${opt.maxLevel}: taken at ${lvl}.`);
  return {
    boss: { record: opt.record, name: opt.name, kind: opt.kind, note: opt.note, level: b.level, stats: b.stats, attacks: b.attacks, passives: b.passives },
    onBoss: fights(sim.debuffs.sources, (t) => ({ value: bossResist.get(t) ?? 0 })),
    onYou: fights(theirs, (t) => ({ value: mine.get(t)?.total ?? 0, cap: mine.get(t)?.cap })),
    yours: mark(sim.debuffs.sources),
    theirs: mark(theirs),
    notes,
  };
}
