# Sync program

`grimsim_sync.py` runs on the machine you play Grim Dawn on and keeps a grimsim server (one with
accounts) in step with your saves:

- a character or shared stash the game has written is sent to the server;
- a save the server has changed (an item stored, taken out of storage, traded or rolled) is written
  back into your save folder, **only while Grim Dawn is not running**, after a copy of the old file
  is kept in `~/.local/share/grimsim-sync/backups`.

It needs Python 3.8 or later and nothing else. It signs in with a sync key, which only reaches the
save sync: make one on the server's page (your name, top right, "Keys for the sync program").

You do not need it to use the server: the Exchange tab can send and take saves from the browser.
The program is for a machine that should stay in step by itself, such as a Steam Deck or Steam Machine.

## The quick way

A grimsim server hands out the program and an installer: on its Exchange tab, open **Sync program**,
make a key, and run the one command it shows on the machine you play on.

- Linux, Steam Deck, Steam Machine (`install.sh`): puts the program in `~/.local/share/grimsim-sync/bin`,
  writes the settings, sends the saves once and starts a systemd user service.
- Windows (`install.ps1`): puts it in `%LOCALAPPDATA%\grimsim-sync`, offers to install Python through
  winget when there is none, and starts it without a window from a shortcut in the Startup folder
  (no administrator rights). Its log is `sync.log` in that folder.

Running the installer again updates the program and keeps the settings.

## Run it

```bash
python3 grimsim_sync.py --init --server https://grimsim.example.org --key gs_...
python3 grimsim_sync.py
```

`--init` writes `~/.config/grimsim-sync.json`, readable by you only. The save folder is found by
itself (Steam on Linux, `Documents\My Games\Grim Dawn\save` on Windows); give it with `--save` when
there is more than one: at a keyboard it asks which (the one written last first), otherwise it
stops and lists them. On Windows
it also looks under Steam's `userdata` folder, where the saves are with Steam Cloud on. `--once` does
one pass and stops; `--log FILE` also writes what happens to a file.

## As a service (SteamOS, Linux)

```bash
mkdir -p ~/.local/share/grimsim-sync/bin ~/.config/systemd/user
cp grimsim_sync.py ~/.local/share/grimsim-sync/bin/
cp grimsim-sync.service ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now grimsim-sync
journalctl --user -u grimsim-sync -f
```

On Windows, run it from a terminal, or add a Task Scheduler task that runs
`pythonw grimsim_sync.py` at sign-in.

## What it will not do

- Run twice at once on one machine (a second one stops with a message).
- Read or replace a save that was written in the last two seconds: the game may be in the middle of it.
- Clear out anything in the backups folder but folders named the way it names its own (a date and time).

- Write a save while the game runs, or when it cannot tell whether it runs.
- Write a file that is not exactly what the server said it has (by SHA-256).
- Write over a save the game has written since it was last sent: that one is sent first, and the
  server makes its waiting changes to the newer file.
- Send the key anywhere but an `https://` address (or this machine).

Tests: `python3 tools/sync/test_sync.py`.
