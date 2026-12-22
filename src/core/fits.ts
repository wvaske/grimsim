/** What components and augments can go on: the kinds of equipment the game data marks them for. */

export const FITS = ['head', 'shoulders', 'chest', 'hands', 'legs', 'feet', 'waist', 'amulet', 'ring', 'medal', 'offhand', 'shield', 'sword', 'axe', 'mace', 'dagger', 'scepter', 'sword2h', 'axe2h', 'mace2h', 'spear2h', 'ranged1h', 'ranged2h'] as const;
export type Fit = (typeof FITS)[number];

export const FIT_LABEL: Record<Fit, string> = {
  head: 'head',
  shoulders: 'shoulders',
  chest: 'chest',
  hands: 'hands',
  legs: 'legs',
  feet: 'feet',
  waist: 'waist',
  amulet: 'amulet',
  ring: 'ring',
  medal: 'medal',
  offhand: 'off hand',
  shield: 'shield',
  sword: 'sword',
  axe: 'axe',
  mace: 'mace',
  dagger: 'dagger',
  scepter: 'scepter',
  sword2h: 'two-handed sword',
  axe2h: 'two-handed axe',
  mace2h: 'two-handed mace',
  spear2h: 'spear',
  ranged1h: 'one-handed ranged',
  ranged2h: 'two-handed ranged',
};

export const fitLabel = (f: string) => (Object.hasOwn(FIT_LABEL, f) ? FIT_LABEL[f as Fit] : f);

/** The kind a piece of equipment counts as, by its class in the game data ("WeaponMelee_Sword2h" is `sword2h`); undefined for what takes no component or augment, such as a relic. */
export function fitOfClass(itemClass: string): Fit | undefined {
  const kind = /^(?:ArmorProtective|ArmorJewelry|WeaponArmor|WeaponMelee|WeaponHunting)_(\w+)$/i.exec(itemClass)?.[1].toLowerCase();
  return (FITS as readonly string[]).includes(kind ?? '') ? (kind as Fit) : undefined;
}

/** Whether a component or augment marked for `fits` can go on a piece of equipment of this class. One with no marks at all is not held back. */
export const fitsClass = (fits: readonly string[] | undefined, itemClass: string) => {
  const kind = fitOfClass(itemClass);
  return !!kind && (!fits?.length || fits.includes(kind));
};
