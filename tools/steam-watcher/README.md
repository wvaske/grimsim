# Steam Machine item watcher

`grimsim_watch.py` runs beside the game and keeps a lasting, timestamped record of every item the
Grim Dawn saves have held: when it was first seen, where it moved, when it left. It only reads the
save files. It needs Python 3.8 or later and nothing else (SteamOS has it).

## Install

```bash
ssh deck@steam-machine 'mkdir -p ~/.local/share/grimsim-watch/bin ~/.config/systemd/user'
scp tools/steam-watcher/grimsim_watch.py deck@steam-machine:.local/share/grimsim-watch/bin/
scp tools/steam-watcher/grimsim-watch.service deck@steam-machine:.config/systemd/user/
ssh deck@steam-machine 'systemctl --user daemon-reload && systemctl --user enable --now grimsim-watch'
```

It runs whenever that user is logged in, which on a Steam Machine is whenever it is on.
With more than one Steam user on the machine, add `--save <folder>` to `ExecStart`.

## The record

`~/.local/share/grimsim-watch/items.jsonl`, one JSON object per line, only ever added to:

| field | meaning |
| --- | --- |
| `t`, `at` | when the save that showed the change was written (ms since 1970, and UTC text) |
| `what` | `initial` (there when the record began), `found`, `back`, `moved`, `more`, `fewer`, `gone` |
| `key` | the same for the same item: records, attachments and seed, as grimsim keys items |
| `from`, `to` | how many lay where before and after, e.g. `{"Roon: Bag 1": 1}`; a stack counts as its size |
| `item` | everything the save holds about the item |
| `money` | on `gone` and `fewer`: how each character's money changed in the same look |

The game writes a character and the shared stash at different moments, so an item moved between
them can show as `gone` and then `back` shortly after.

```bash
python3 ~/.local/share/grimsim-watch/bin/grimsim_watch.py --list 40   # the last 40 changes
journalctl --user -u grimsim-watch -n 20                              # what the watcher is doing
```
