# grimsim

A local character simulator, item database and stash manager for Grim Dawn.

It reads everything from your own copy of the game. No game data ships with this
project: you point it at a Grim Dawn install (or a copy of its `database/` and
`resources/` folders) and at a save folder, local or over SSH.

Status: early. Working so far:

- `src/core/arz.ts`, `arc.ts`: game database and text archive readers
- `src/core/save/`: character (`player.gdc`) and shared stash (`transfer.gst`) parsers
- `src/core/engine/`: the simulation engine (in progress)

## Requirements

Node 23.6 or newer (TypeScript runs directly, there is no build step for the core).

## Developer commands

    npm install
    npm test                                   # needs data/game and data/save, or GD_GAME / GD_SAVE
    npm run gd -- rec records/creatures/pc/malepc01.dbr
    node scripts/save.ts path/to/player.gdc    # dump a save as JSON

`data/` is ignored by git. Put a copy of the game's `database/`, `gdx*/database/`
and `*/resources/Text_EN.arc` files under `data/game`, and saves under `data/save`.
