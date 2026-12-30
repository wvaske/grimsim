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
- **Devotions**: take stars on the map, see affinities, and bind celestial powers to skills. Pointing at a star tells what its celestial power is and does at its highest level. "List and search" shows the constellations as a list to search like the item database: by text, by attribute among the star bonuses or on the power (resistance reduction of any kind, on what a power summons too), by kind of power, by affinity given or affordable now; stars and whole constellations are taken and dropped from the list.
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
- Changing an item that has a component or augment asks whether to keep them. Choosing a component or augment for a slot lists only those that can go on the item worn there.

### Search every item

The item database covers every item, affix, component and augment. Items that can be awakened into a better version (Fangs of Asterkarn) say so, with what it takes, there and on the Equipment and Compare tabs; a filter finds them or the awakened versions.

![The item database: filters on the left, two versions of an item with skill bonuses, the skill it grants and where it drops](docs/screenshots/items.jpg)

- **Text**: every word must be found. `"quoted words"` stay together, `a|b` takes either, `-word` leaves out.
- **Attributes**: any of about 500, each with a least and a most. Attributes are indexed where they sit: on the item, on the skill it grants, on a modifier it gives one of your skills, or on its set bonus. Bonuses to pets, conversions by type, bonuses against kinds of enemy and resistance reduction are attributes of their own, so "Fire Resistance" never finds "-% Fire Resistance on enemies".
- **Skills**: items that give levels to a skill, modify it, give levels to a whole class or to all skills, or to "any skill in" a class.
- **AND, OR, NOT**: each attribute and skill filter is marked as one of the three. Every AND must hold, at least one OR, and no NOT.
- **Attributes that stand for several**: resistance reduction of any kind for one resistance (or any resistance), and under "You or pets" everything an item can give to the character or to pets, matched when it gives either.
- **An effect on a modifier of chosen skills**: set an attribute filter to "skill modifier" and name the skills or classes the modifier may be on, for example chaos resistance reduction on any Occultist or Necromancer skill.
- **Where it comes from**: random drop, a specific creature, hero, boss or nemesis, chest, vendor, faction, or crafted. The sources are traced through the game's loot tables and listed on each item by name.
- **Faction**: pick one or more factions to see what their quartermasters sell, with the standing each item takes (Friendly to Revered). Items whose blueprint a faction sells count too. With a character from a game save open, each faction shows that character's standing, and **Only what <character> has the standing to buy** keeps just the items its reputation has unlocked.
- **Seen**: only what has been in your saves at some time, even if it was since sold or lost. This goes back as far as the item records do (the app's own, and the watcher's on the game machine).
- **Component or augment for**: pick kinds of equipment (ring, two-handed sword, shield…) to see only the components and augments that can go on them. Each one lists what it goes on.
- **Your skills stand out**: with a character open, a bonus to a skill of its classes is marked, and a bonus to a skill it has points in is marked more strongly, with the points you have in it.
- **Equip** puts an item on the open character from the search. It asks which slot, and whether the component and augment of what is worn there move onto the new item or are dropped (one that cannot go on the new item is dropped). A component or augment asks which worn item it goes on and offers only those it fits. This changes the build in the app, not the game save.
- **Pins**: pin anything you are after. A pinned item is marked wherever your own items are listed and in the Live tab when it turns up.
- Point at any skill bonus on an item to see the skill's class, description and what one point does.
- **Compare**: any item beside what the open character wears in that slot, line against line, with what it does to damage, health and resistances.

### Seen copies and sets

- An item the saves have held says how many copies were seen. Opening that lists each copy: its prefix and suffix, marked magic or rare, its ascended bonus, component and augment, when it was first and last seen, and whether a save holds it now.
- On an item's own view, a seen copy can be chosen: it is tried on the character exactly as it was and shown as a third column beside the new item and what is worn.
- A seen copy no save holds any more can be sent back to a bag or stash. It comes back with its own prefix, suffix and seed, so the same rolls. A component, augment or ascended bonus it had is not written. The server refuses a copy that a save still holds.
- Wherever a set's bonuses are listed, so are the items of the set, the worn ones marked. **Equip all in set** puts every piece on the open character, keeping components and augments where they fit. The game save is not changed.

### Boss simulator

The **Boss** tab puts the open character against any boss, nemesis, quest creature or hero in the game data, at a level you choose.

- **What you and your pets take off its resistances**: the boss's resistance to each damage type, what is left with only the reductions that can be on the whole fight, and what is left with everything on at once, each with the share of a hit that gets through.
- **What it takes off yours**: the same for your resistances, counted from before the cap, so resistance over the cap is used up first.
- Every reduction is marked **constant** (an aura, toggle or passive, something with no recharge, or something that lasts at least as long as its recharge, after your cooldown reduction) or **timed**, with how long it lasts and how often it comes. Reductions the game would not count (a lower flat or percent one, the same skill twice) are shown dimmed.
- **Damage per second** each way: yours and each kind of pet's to the boss after its resistances, how long its health lasts, and what the boss deals to you and to one pet of each kind if that one is the only target, with how long their health lasts.
- **Its attacks**, one section each: every damage type before resistances, then what is left on you and on each kind of pet, one column each.
- Below are all the debuffs each side applies.
- The **Compare** tab has "Against a boss": choose one and every column gets the same numbers, side by side.

Damage here is after resistances only. Armor, absorption, blocking, dodging, hit chance, critical hits, healing and leech are not counted.

The boss is worked out from its record the way a pet is. Its level is yours to set; the numbers have not been checked against the game.

### Roll a drop, and add it to a save

**Roll a drop** on any item rolls it the way the game drops it. The game's loot tables say, for each item, how often a drop comes plain, with a magic or rare prefix, a suffix or both, and which affixes those can be at the item's level; an item in several tables gets the mean of them. Each affix is listed with the chance that a drop has it. Choose a prefix or a suffix to hold the roll to it: the other side is still rolled, among the drops that have yours. Unique items and components have no affixes, so a drop of one is the item as it is.

A roll can be **added to a save**: a character's bag or stash tab, or the shared stash. Only what a drop can be is accepted: an affix the loot tables never give the item is turned down. This is the only thing in the app that writes to game saves, and it is off until you set `"saveEdits": true` in `grimsim.config.json` (the web page cannot set it). Each write:

- refuses while Grim Dawn runs on the machine the save is on (the game would write over it),
- changes only the one bag or tab: every other byte of the file stays as the game wrote it,
- reads the new file back and checks it holds exactly what the old one did, plus the item,
- keeps a copy of the old file in `data/backups/` (and, for a save on another machine, there in `~/.local/share/grimsim/backups/`) before putting the new one in place.

The numbers on the item (each stat's roll within its range) come from the item's seed, which is picked at random; the app cannot yet say what a seed will roll. With Steam Cloud, Steam may ask which copy to keep the next time the game starts: keep the local one.

**Ascend it** gives the item an ascended bonus: rolled by the chances of the game's ascension formula for the item's rarity (a general bonus, or one that changes a class skill), or picked from the list. Class bonuses can be held to the open character's classes. The same choice is on every worn item on the Equipment tab. The bonus counts in the simulation; it is not written to a game save.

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

Remote saves use your system's `ssh` and `scp`, so host aliases and keys from `~/.ssh/config` work. Files are copied read-only into `.cache/remote-save`. Nothing is written on the other machine unless you turn on adding items to saves (see "Roll a drop, and add it to a save").

### Opening it from another computer

By default the app only answers on the machine it runs on. To reach it from other computers on your network, set `"host": "0.0.0.0"` in `grimsim.config.json` (or start it with `HOST=0.0.0.0`) and open `http://<that machine>:4777`.

**Without accounts there is no sign-in. Do this only on a network you trust.** For more than one player, or for the internet, see "A shared server with accounts".

Sources can by default only be changed from the machine the app runs on. If that machine has no screen, add `"remoteSources": true` to `grimsim.config.json` and restart: Sources can then be changed from any machine with a private network address. That works when you open the app by address (`http://192.168.1.5:4777`); to also allow a name, list it: `"trustedHosts": ["grimsim.lan"]`. Neither setting can be changed from the web page. Anyone on that network can then point the app at other folders or another SSH host, so the same warning applies.

## A shared server with accounts

One grimsim can serve several players, each with their own saves and builds, and can then be opened to the internet (behind a tunnel or a reverse proxy that does https). Set `"multiUser": true` in `grimsim.config.json`, or start it with `GRIMSIM_MULTIUSER=1`.

- **Invite only.** The first start prints an invite code in the server log; whoever signs up with it is the admin. The admin makes more invites under their name (top right): each is a link that works once, for two weeks.
- **Sign-in.** A name and a password of ten characters or more. Passwords are kept as scrypt hashes; sign-in cookies, invite codes and sync keys only as hashes. Failed tries are held off for a quarter of an hour, by address and by name.
- **Each player's own data.** Saves, saved builds, the item record and pins live in `<data>/users/<number>/`. Nothing of one player is read for another, except what they share.
- **Sharing.** Under your name, choose who can see the character on screen: everyone on the server, or the players you tick. They find it under "Shared with me", can look at everything, and their first change makes a copy of their own. Only you can change yours. The same panel copies a link to that character, and **Players** (top right) lists every player with the characters they share with you; a player's page has a link too. A link works for whoever the character is shared with, once signed in.
- **Saves.** Your saves stay on your machine; the server keeps a copy. On the **Exchange** tab, connect your save folder (Chrome and Edge) and press Sync, or send the folder by hand. When the server changes a save, the changed file has to go back into your save folder with the game closed: Sync writes it (keeping the old file beside it), or you download it and put it in place. [`tools/sync`](tools/sync/README.md) is a small program that does this by itself on the machine you play on: the Exchange tab's **Sync program** page hands it out with a one-command installer for a Steam Machine or Deck and for a Windows PC.
- **Storage.** Move an item from a bag or stash into your storage on the server, and from there into any of your characters. An item is in one place: storing it takes it out of the save, and it can be used again only once the changed save is back on your machine. Items with a component, an augment or an ascended bonus cannot be stored yet.
- **Trades.** Offer items from your storage to another player, ask for some of theirs, or give without asking. Everything changes hands when they accept. Items made with Roll a Drop are marked "rolled".

On such a server the Sources cannot be changed from the page, and no save on another machine is read over SSH: the game folder comes from the config file or `GD_GAME`, and saves come from the players.

### In Docker

The [`Dockerfile`](Dockerfile) builds an image with no game data in it. Mount a copy of your game's `database/` and `resources/` folders and a volume for the data:

```bash
docker build -t grimsim .
docker run -d --name grimsim -p 4777:4777 -v grimsim-data:/data -v "/path/to/Grim Dawn:/game:ro" grimsim
docker logs grimsim   # the first invite code
```

Put https in front of it before opening it to the internet, and set `GRIMSIM_TRUST_PROXY=1` when that proxy is the only way in (a Cloudflare tunnel, for one), so failed sign-ins are counted by the visitor's address and not the proxy's.

## Where things are kept

Everything the app writes stays on the machine it runs on, under folders that git ignores.

| Path | What |
|---|---|
| `grimsim.config.json` | Sources and network settings |
| `data/builds/` | Saved builds, one JSON file each, and the Compare tab's columns |
| `data/record/` | The Live tab's item record, one file per character |
| `data/pins.json` | Pinned items |
| `.cache/remote-save/` | Copies of saves fetched over SSH |
| `data/backups/` | Save files as they were before an item was added to them |
| `data/grimsim.db`, `data/users/` | With accounts: the accounts, storage and trades, and each player's folder |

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

- Item roll quality: what a seed rolls on each stat
- Stash management inside one save; storing or trading items that carry a component, an augment or an ascended bonus
- More save editing: putting back an item you sold from the item record, adding a component or augment to an added item, ascended affixes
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
