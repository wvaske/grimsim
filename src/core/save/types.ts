/** An item as stored in a save file. Empty slots have base === ''. */
export interface SaveItem {
  base: string;
  prefix: string;
  suffix: string;
  modifier: string;
  transmute: string;
  seed: number;
  component: string;
  relicBonus: string;
  componentSeed: number;
  augment: string;
  unknown: number;
  augmentSeed: number;
  /** Format-specific trailing fields kept verbatim so files can be written back unchanged. */
  extra: (number | string)[];
  stack: number;
  x?: number;
  y?: number;
  attached?: number;
}

export interface SaveSkill {
  name: string;
  level: number;
  enabled: number;
  devotionLevel: number;
  devotionXp: number;
  active: number;
  autocastSkill: string;
  autocastController: string;
}

export interface ItemSkill {
  name: string;
  autocastSkill: string;
  autocastController: string;
  slot: number;
  item: string;
}

export interface StashTab {
  w: number;
  h: number;
  items: SaveItem[];
}

export interface CharacterSave {
  headerVersion: number;
  name: string;
  sex: number;
  classTag: string;
  level: number;
  hardcore: number;
  expansionStatus?: number;
  dataVersion: number;
  uid: string;
  info?: { difficulty: number; greatestDifficulty: number; money: number };
  bio?: {
    level: number;
    xp: number;
    attrUnspent: number;
    skillUnspent: number;
    devotionUnspent: number;
    devotionTotal: number;
    physique: number;
    cunning: number;
    spirit: number;
    health: number;
    energy: number;
  };
  inventory?: {
    sacks: SaveItem[][];
    /** head, amulet, chest, legs, feet, hands, ring1, ring2, waist, shoulders, medal, relic */
    equipment: SaveItem[];
    weapon1: SaveItem[];
    weapon2: SaveItem[];
    alternate: number;
  };
  stash?: StashTab[];
  skills?: SaveSkill[];
  itemSkills?: ItemSkill[];
  masteriesAllowed?: number;
  /** Reputation with each faction, in the game's own order (see `SAVE_FACTIONS`). */
  factions?: { unlocked: number; value: number; positiveBoost: number; negativeBoost: number }[];
  /** Per-block notes on anything the parser did not fully understand. */
  warnings: string[];
}

export interface StashSave {
  mod: string;
  version: number;
  tabs: StashTab[];
}

export const EQUIP_SLOTS = ['head', 'amulet', 'chest', 'legs', 'feet', 'hands', 'ring1', 'ring2', 'waist', 'shoulders', 'medal', 'relic'] as const;
