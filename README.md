# grimsim

A local character simulator, item database and stash manager for Grim Dawn.

It reads everything from your own copy of the game. No game data ships with this
project: you point it at a Grim Dawn install (or a copy of its `database/` and
`resources/` folders) and at a save folder, local or over SSH.

## What works

- Import a character save and simulate it: attributes, health, energy, offensive and
  defensive ability, armor per hit location, resistances with caps and difficulty
  penalties, damage bonuses, skill levels with their +skill sources
- Every number expands into the items, skills and constellations it comes from
- Pets: stats, resistances and per-attack damage for every summon (class skills, item
  skills and celestial powers), with each damage conversion listed as
  "x Physical -> y Vitality, converted by <item>"
- Saves from another machine over SSH (copied read-only into `.cache/remote-save`)
- Item database: search every item, affix, component and augment by text, slot, rarity
  and level, and by any attribute with a least and a most, each filter marked AND, OR or NOT
  (every AND, at least one OR, no NOT; attribute and skill filters count together). Attributes are indexed where they sit: on the item, on the skill it
  grants, on a modifier it gives to one of your skills, or on its full set bonus; bonuses
  to pets, conversions by type, bonuses against kinds of enemy, and resistance reduction
  (its three kinds, by damage type) are attributes of their own, so "Fire Resistance"
  never finds "-% Fire Resistance on enemies". Text search takes several terms that must
  all be found: `"quoted words"` stay together, `a|b` takes either, `-word` leaves out.
  Also by the skills, masteries or "all skills" an item gives levels to or modifies, and
  by "Any skill in <class>": at least one skill of that class, whichever it is.
  Results show skill modifiers, set bonuses by piece count, and sort by any chosen attribute

Not built yet: item roll quality, stash management and save editing.

## Run

    npm install
    npm run build      # builds the UI into dist/
    npm start          # http://127.0.0.1:4777

Open Sources in the UI and set the Grim Dawn install directory and your save directory
(or set `GD_GAME` / `GD_SAVE`). Remote saves use your system `ssh`/`scp`, so host aliases
and keys from `~/.ssh/config` work.

### Use it from another computer

By default the app only answers on the machine it runs on. To reach it from other
computers on your network, set `"host": "0.0.0.0"` in `grimsim.config.json` (or start
it with `HOST=0.0.0.0`) and open `http://<that machine>:4777`. There is no sign-in, so
do this only on a network you trust.

Sources (game and save locations, the SSH host) can by default only be changed from the
machine the app runs on. If that machine has no screen, add `"remoteSources": true` to
`grimsim.config.json` and restart: Sources can then be changed from any machine with a
private network address. That works when you open the app by address
(`http://192.168.1.5:4777`); to also allow a name, list it:
`"trustedHosts": ["grimsim.lan"]`. Neither setting can be changed from the web page.
Anyone on that network can then point the app at other folders or another SSH host, so
the same warning applies.

## Accuracy

The formulas come from the game database where it has them (`combatformulas.dbr`,
`playerlevels.dbr`, the difficulty attribute paks). Known gaps and assumptions:

- Item stats use the database values; the per-item random roll (seed) is not applied
- Health and energy regeneration from attributes are not included
- Temporary buffs and procs are listed but not counted; permanent toggles and passives are
- Pet attribute bonuses to damage use the same cunning/spirit equations as the player
- Duration damage is converted with its base type when the target type has a duration form
- Pet damage per second is a rough estimate (basic attack rate plus specials on their delay)

## Requirements

Node 23.6 or newer (TypeScript runs directly, there is no build step for the core).

## Developer commands

    npm install
    npm test                                   # needs data/game and data/save, or GD_GAME / GD_SAVE
    npm run gd -- rec records/creatures/pc/malepc01.dbr
    node scripts/save.ts path/to/player.gdc    # dump a save as JSON

`data/` is ignored by git. Put a copy of the game's `database/`, `gdx*/database/`
and `*/resources/Text_EN.arc` files under `data/game`, and saves under `data/save`.

## Saved builds

Changes save themselves. Change anything on a saved build (equipment, skills, devotions, toggles) and it is written a moment later. Change anything on a game save and a saved build named "<character> (edited)" is made for you and shown from then on; game save files are never written. "Save as…" makes a copy under a new name. Saved builds are one JSON file each under `data/builds/` on the machine grimsim runs on, are listed first in the character picker and survive restarts.

The Equipment editor lists the wearable items a character owns (worn in the game, in the bags, the private stash and the shared stash), each tried on the build: what your damage, pet damage, health, abilities, armor and resistances would become. "Wear" puts one on. Opening a row shows the item beside the one it would replace, line against line: what is added, what is removed, and what stays with other numbers. "Compare" on an item in the picker does the same before you equip it. The list can be narrowed to items with a bonus that reaches a skill the build has points in (to the skill, to its whole mastery, or to all skills). "Change item" on a slot starts with your own items that go in that slot, worn as they lie with their components and augments, above the search of every item in the game. Each comparison also counts the skill points gained and lost: the change in level of every skill the build has points in, after all bonuses and the cap, since points gained on a skill can be taken out and spent elsewhere. The list can be sorted by that count.

The Live tab watches a game save while you play. Every five seconds it looks at the save (on the SSH host, when the save comes from there, copying just the character and the shared stash when they change) and lists the items that have turned up, judged the same way. It can only see what the game has written to disk.

What it sees is kept for good in `data/record/`, one file per character: every item with the save's full entry for it, when it was first seen, and each time it moved, was put on, or left (with the change in money in the same save, which hints at a sale). The page reads from that record, so it shows the same after a reload: pick the current stretch of play, an earlier one, everything, or a time you set. Items that left are tried on the build as well. The server keeps looking by itself for half an hour after the last page asked or the save last changed. An item that comes and goes between two looks, or while nothing is watching, is not seen.

Each item also says where it comes from, traced back through the game's loot tables: general loot ("random drop"), the monsters that carry it by name (bosses, nemeses and heroes marked), chests, vendors, factions, and blueprints with how the blueprint is come by. The search can be limited to any of these kinds, and the names are part of the searchable text (`"dropped by" salazar`). Quest rewards are not in the game database, so an item that is only a reward shows no source; drop chances are not worked out.

"New…" beside the character list starts a character with nothing: a name and a level, kept as a saved build of its own. "Level and attributes" sets any build's level and the attribute points in physique, cunning and spirit; base health and energy follow as in the game.

A skill that summons something (a seal, totem, mine or creature) also lists what the summon does, each line under the ability's name and marked when it is an aura on allies or on enemies near it; a shape change lists the abilities it gives. These lines are for reading: a seal's or totem's aura is not yet added to the character's own numbers.

The Skills tab has a lookup over the skills of every class: by name, class, or what the skill does. Wherever an item's lines name a skill ("+2 to Doom Bolt", "Modifies Drain Essence") or a class, pointing at the line, or tapping it, shows the skill's class, what it needs, its description and what one point does.

Any item, affix, component or augment in the item database can be pinned as something you are after (kept in `data/pins.json`). A pinned item is marked wherever the items you own are listed and in the Live tab's list of what happened.

Tabs keep what you were doing when you switch away and back: the item search, filters, open lists and how far you had scrolled. The open tab and the item search also survive a reload. A hidden tab does not ask for items to be tried on the build again until it is opened; the Live tab is the exception and keeps looking at the save, so the record goes on while you are on another tab.

The Compare tab puts any number of characters and saved builds side by side, measured against the first column. Under the numbers it sets out what each column wears slot by slot (with components and augments), the points in each skill class by class (and the level bonuses take it to), and the stars taken in each constellation; whatever differs from the first column is marked. "Duplicate" copies a column into a new saved build and opens it for editing right there; the columns are remembered in `data/builds/compare.json`.
