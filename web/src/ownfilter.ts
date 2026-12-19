/** Filters of the list of owned items. */

export const RARITIES = ['Common', 'Magical', 'Rare', 'Epic', 'Legendary'];

/** The slot an owned item goes in, as the list names it: rings are one, a shield is apart from the other things held in the off hand. */
export function slotLabel(item: { slot: string; itemClass: string }): string {
  if (item.slot === 'mainhand') return 'main hand';
  if (item.slot === 'offhand') return /^WeaponArmor_Shield/i.test(item.itemClass) ? 'shield' : /^WeaponArmor_/i.test(item.itemClass) ? 'off hand' : 'off-hand weapon';
  return item.slot.replace(/\d$/, '');
}

/** The Mythical version of an item: the game marks it in the name only. */
export const isMythical = (item: { name: string }) => /\bMythical\b/.test(item.name);

/** No rarity chosen lets every rarity through. */
export function rarityOk(item: { name: string; rarity: string }, rarities: string[], mythicalOnly: boolean): boolean {
  return (rarities.length === 0 || rarities.includes(item.rarity)) && (!mythicalOnly || isMythical(item));
}
