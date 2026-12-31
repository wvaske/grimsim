/** Where a number came from. Every stat in the simulation keeps its list of sources. */
export interface Source {
  kind: 'base' | 'attribute' | 'item' | 'set' | 'mastery' | 'skill' | 'devotion' | 'pet' | 'petskill' | 'setting';
  /** Display name, e.g. the item or skill name. */
  name: string;
  /** Extra context: equipment slot, "prefix", "component", skill level... */
  detail?: string;
}

export interface Contribution {
  value: number;
  source: Source;
}

export interface Conversion {
  from: string;
  to: string;
  pct: number;
  source: Source;
}

/** An item in a build: a base record plus the parts attached to it. */
export interface ItemRef {
  base: string;
  prefix?: string;
  suffix?: string;
  modifier?: string;
  component?: string;
  relicBonus?: string;
  augment?: string;
  ascendant?: string;
  seed?: number;
}

export const SLOTS = ['head', 'amulet', 'chest', 'legs', 'feet', 'hands', 'ring1', 'ring2', 'waist', 'shoulders', 'medal', 'relic', 'mainhand', 'offhand'] as const;
export type Slot = (typeof SLOTS)[number];
/** The other finger: a ring can be worn in either slot, and the ring in the other one stays on. */
export const OTHER_RING: Partial<Record<Slot, Slot>> = { ring1: 'ring2', ring2: 'ring1' };
/** A slot in words: "ring 1", "main hand". */
export const slotWords = (s: Slot): string => (s === 'mainhand' ? 'main hand' : s === 'offhand' ? 'off hand' : s.replace(/(\d)$/, ' $1'));

/**
 * A character build: everything the simulation needs, independent of any save file.
 * Imported characters and hypothetical builds use the same shape.
 */
export interface Build {
  name: string;
  level: number;
  classTag?: string;
  hardcore?: boolean;
  /** Attribute values from invested points only (50 + 8 per point). */
  physique: number;
  cunning: number;
  spirit: number;
  /** Base health / energy from level and invested points (as stored in the save). */
  baseHealth: number;
  baseEnergy: number;
  /** Skill record -> invested points (masteries, skills, devotion stars). */
  skills: Record<string, number>;
  /** Celestial power record -> its experience level. */
  devotionLevels: Record<string, number>;
  /** Celestial power record -> the skill it is bound to. */
  bindings: Record<string, string>;
  equipment: Partial<Record<Slot, ItemRef>>;
  /** 0 normal, 1 elite, 2 ultimate (sets the resistance penalty). */
  difficulty: number;
  /** Skill record -> forced on/off. Unset means the default for that kind of skill. */
  toggles: Record<string, boolean>;
  /**
   * Skill records in the order points should go to them when gear takes another skill past its cap.
   * Unset or empty: points are left where they are.
   */
  skillPriority?: string[];
}

export const DAMAGE_TYPES = ['Physical', 'Pierce', 'Fire', 'Cold', 'Lightning', 'Poison', 'Life', 'Aether', 'Chaos'] as const;
export const ELEMENTAL = ['Fire', 'Cold', 'Lightning'] as const;
export const DOT_TYPES = ['SlowPhysical', 'SlowBleeding', 'SlowFire', 'SlowCold', 'SlowLightning', 'SlowPoison', 'SlowLife'] as const;
/** Duration damage counterpart of each direct damage type. */
export const DOT_OF: Record<string, string | undefined> = {
  Physical: 'SlowPhysical',
  Fire: 'SlowFire',
  Cold: 'SlowCold',
  Lightning: 'SlowLightning',
  Poison: 'SlowPoison',
  Life: 'SlowLife',
};
export const BASE_OF: Record<string, string | undefined> = Object.fromEntries(Object.entries(DOT_OF).map(([k, v]) => [v, k]));

export const TYPE_LABEL: Record<string, string> = {
  Physical: 'Physical',
  Pierce: 'Piercing',
  Fire: 'Fire',
  Cold: 'Cold',
  Lightning: 'Lightning',
  Poison: 'Acid',
  Life: 'Vitality',
  Aether: 'Aether',
  Chaos: 'Chaos',
  Elemental: 'Elemental',
  SlowPhysical: 'Internal Trauma',
  SlowBleeding: 'Bleeding',
  SlowFire: 'Burn',
  SlowCold: 'Frostburn',
  SlowLightning: 'Electrocute',
  SlowPoison: 'Poison',
  SlowLife: 'Vitality Decay',
  Bleeding: 'Bleeding',
};
