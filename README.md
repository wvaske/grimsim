# grimsim

A character simulator, item database and loot tracker for Grim Dawn that runs on your own machine.

Point it at your copy of the game and your saves and it shows what your character's numbers are, where each one comes from, and what would change if you wore something else. It does the jobs of an online build planner and a stash tool in one place, with pets and damage conversion worked out in full.

![The Overview tab: what is worn, weapon and skill damage, and the pets with their conversions](docs/screenshots/overview.jpg)

- **It reads your game, it does not ship it.** No game data is in this repository. Everything (items, skills, constellations, icons, text) is read from your own Grim Dawn install.
- **Your saves are never written.** Change anything on a character and a saved build is made beside it; the game's files are only read.
- **It runs locally.** A small Node server and a web page, with nothing tied to one operating system. It is developed on macOS against saves on a Linux machine; Windows has not been tried yet. Saves can sit on the same machine or on another one reached over SSH (a Steam Deck or Steam Machine, for instance).

## What it does

### Simulate a character

Open a game save and every number is worked out from the game's own formulas: attributes, health, energy, offensive and defensive ability, armor by hit location, resistances with their caps and the difficulty penalty, damage bonuses, and skill levels with the bonuses that raise them. Every number opens up into the items, skills and constellations it comes from.

The Damage tab has a row for the weapon attack and every skill that deals damage. The Debuffs tab adds up everything the character and the pets put on an enemy, resistance reduction included.

### Pets, in full

Every summon (from class skills, item skills and celestial powers) gets its own stats, resistances and damage per attack, with player bonuses to pets applied. Conversions are followed through and named: which item or skill converts what, and whether it reaches all pets or only some.

![The Pets tab: damage per summon, bonuses to all pets, and one pet's attacks with their conversions](docs/screenshots/pets.jpg)

### Change the build

Equipment, skills and devotions can all be edited. The skill trees and the constellation map work the way they do in the game.

![The Skills tab: the mastery tree, and a lookup over the skills of every class](docs/screenshots/skills.jpg)

![The Devotions tab: the constellation map, affinities and celestial power bindings](docs/screenshots/devotions.jpg)

- **Skills**: add and remove points on the tree. A lookup finds any skill of any class by name, class or what it does. A skill that summons something lists what the summon does (a seal's auras, a totem's attack), and a shape change lists the abilities it gives.
- **Devotions**: take stars on the map, see affinities, and bind celestial powers to skills.
- **Skill priority**: list the skills that points should go to when gear takes another skill past its cap. The Skills tab shows the points that are wasted now and moves them on request, and every item you own is judged with them moved. Only points past a cap move.
- **New character**: "New…" starts an empty build from a name and a level. "Level and attributes" sets any build's level and attribute points.
- **Saved builds**: changes save themselves. Changing a game save makes a saved build named "<character> (edited)"; "Save as…" makes a copy under a new name.

### Try on what you own

The Equipment tab shows each worn item with its affixes, component and augment. Below it is a list of every wearable item the character owns (worn, in the bags, in the private and shared stash), each one tried on the build: what your damage, pet damage, health, abilities, armor and resistances would become.

![The Equipment tab: worn items with their parts, each line traced to the item, affix, component or augment](docs/screenshots/equipment.jpg)

- Open a row to see the item beside the one it replaces, line against line: what is added, what is removed and what changes.
- Each comparison counts the skill levels gained and lost, since points freed on one skill can be spent on another.
- Narrow the list to items with a bonus to a skill the build has points in.
- "Change item" on a slot starts with your own items for that slot, then the search over every item in the game.

### Search every item

The item database covers every item, affix, component and augment.

![The item database: filters on the left, two versions of an item with skill bonuses, the skill it grants and where it drops](docs/screenshots/items.jpg)

- **Text**: every word must be found. `"quoted words"` stay together, `a|b` takes either, `-word` leaves out.
- **Attributes**: any of about 500, each with a least and a most. Attributes are indexed where they sit: on the item, on the skill it grants, on a modifier it gives one of your skills, or on its set bonus. Bonuses to pets, conversions by type, bonuses against kinds of enemy and resistance reduction are attributes of their own, so "Fire Resistance" never finds "-% Fire Resistance on enemies".
- **Skills**: items that give levels to a skill, modify it, give levels to a whole class or to all skills, or to "any skill in" a class.
- **AND, OR, NOT**: each attribute and skill filter is marked as one of the three. Every AND must hold, at least one OR, and no NOT.
- **Where it comes from**: random drop, a specific creature, hero, boss or nemesis, chest, vendor, faction, or crafted. The sources are traced through the game's loot tables and listed on each item by name.
- **Pins**: pin anything you are after. A pinned item is marked wherever your own items are listed and in the Live tab when it turns up.
- Point at any skill bonus on an item to see the skill's class, description and what one point does.

### Compare builds

The Compare tab puts any number of characters and saved builds side by side, measured against the first column. Under the numbers it sets out what each one wears, the points in each skill and the stars taken in each constellation, with the differences marked. "Duplicate" copies a column into a new saved build and opens it for editing in place.

![The Compare tab: a game save against two saved builds, with the differences in green and red](docs/screenshots/compare.jpg)

### Watch a save while you play

The Live tab looks at a save every five seconds and lists the items that have turned up, each judged against your build. It works on the play machine's save over SSH, so it can sit open on a phone or a second screen.

What it sees is kept for good, one record per character: every item with its full entry from the save, when it was first seen, and each time it moved, was put on, or left (with the change in money, which hints at a sale). The page reads from that record, so a reload shows the same thing, and you can look at the current session, an earlier one, or everything.

It can only see what the game has written to disk. An item that comes and goes between two saves is not seen.

## Getting started

You need Node 23.6 or newer and your own copy of Grim Dawn.

    git clone https://github.com/wvaske/grimsim.git
    cd grimsim
    npm install
    npm run build
    npm start

Open http://127.0.0.1:4777, press **Sources**, and set:

- **Game directory**: the Grim Dawn install folder, or a copy of its `database/` and `resources/` folders (and the `gdx*/` folders of the expansions).
- **Save directory**: the folder that holds your characters. Or an SSH host and the path there.

`GD_GAME` and `GD_SAVE` set the same two things from the environment. After each start, the first look at the item database indexes the game's items, which takes a few seconds.

### Saves on another machine

Remote saves use your system's `ssh` and `scp`, so host aliases and keys from `~/.ssh/config` work. Files are copied read-only into `.cache/remote-save`; nothing is written on the other machine.

### Opening it from another computer

By default the app only answers on the machine it runs on. To reach it from other computers on your network, set `"host": "0.0.0.0"` in `grimsim.config.json` (or start it with `HOST=0.0.0.0`) and open `http://<that machine>:4777`.

**There is no sign-in. Do this only on a network you trust.**

Sources can by default only be changed from the machine the app runs on. If that machine has no screen, add `"remoteSources": true` to `grimsim.config.json` and restart: Sources can then be changed from any machine with a private network address. That works when you open the app by address (`http://192.168.1.5:4777`); to also allow a name, list it: `"trustedHosts": ["grimsim.lan"]`. Neither setting can be changed from the web page. Anyone on that network can then point the app at other folders or another SSH host, so the same warning applies.

## Where things are kept

Everything the app writes stays on the machine it runs on, under folders that git ignores.

| Path | What |
|---|---|
| `grimsim.config.json` | Sources and network settings |
| `data/builds/` | Saved builds, one JSON file each, and the Compare tab's columns |
| `data/record/` | The Live tab's item record, one file per character |
| `data/pins.json` | Pinned items |
| `.cache/remote-save/` | Copies of saves fetched over SSH |

## Accuracy

The formulas come from the game database where it has them (`combatformulas.dbr`, `playerlevels.dbr`, the difficulty records). The numbers have not been checked line by line against the in-game character sheet. Known gaps and assumptions:

- Item stats use the database values; the roll of each item (its seed) is not applied.
- Health and energy regeneration from attributes are not included.
- Temporary buffs and procs are listed but not counted. Permanent toggles and passives are.
- The auras of things you summon (a seal, a totem) are listed on the skill but not added to the character's own numbers.
- Pet attribute bonuses to damage use the same cunning and spirit equations as the player.
- Damage per second, for the character and for pets, is a rough estimate: no enemy resistances and no critical hits.
- Devotions: the order constellations would have to be taken in is not checked.
- Item sources: quest rewards are not in the game database, and drop chances are not worked out.

## Steam Machine item watcher

[`tools/steam-watcher`](tools/steam-watcher/README.md) is a small Python program that runs beside the game and keeps a lasting, timestamped record of every item the saves have held, in a plain JSON-lines file any tool can read. It only reads the saves. For a save on another machine, the Live tab fetches that record and shows it from the moment it begins, so nothing is missed while the app is not looking.

## Not built yet

- Item roll quality
- Stash management and moving items between stashes
- Editing saves (putting back an item you sold, for example)
- Skill priority beyond over-cap points: taking points from low-priority skills to feed higher ones

## Development

TypeScript runs directly in Node; only the web page has a build step.

    npm test                                   # needs the game data, see below
    npm run typecheck
    npm run dev                                # the server, restarting on change
    npm run web                                # the page with hot reload
    npm run gd -- rec records/creatures/pc/malepc01.dbr
    node scripts/save.ts path/to/player.gdc    # dump a save as JSON

Tests that need the game look for it under `data/game` (a copy of the game's `database/`, `gdx*/database/` and `*/resources/Text_EN.arc`) and for saves under `data/save`, or in `GD_GAME` and `GD_SAVE`. They are skipped when the game is not there.

| Folder | What |
|---|---|
| `src/core/` | Reading the game's archives and saves, the item index, sources, the item record |
| `src/core/engine/` | The simulation |
| `src/server/` | The HTTP server and what it stores |
| `web/src/` | The page (React) |
| `test/` | Tests |

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).

Grim Dawn is a trademark of Crate Entertainment. This project is not affiliated with or endorsed by Crate. The screenshots above show the app displaying art and text read from the author's own copy of the game; that art and text belong to Crate Entertainment and are not covered by this project's license.
