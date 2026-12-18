#!/usr/bin/env python3
"""
grimsim item watcher: a lasting, timestamped record of every item the Grim Dawn saves have held.

It runs beside the game (on the Steam Machine), looks at the save folder every couple of seconds,
and each time a character or the shared stash is written it notes what turned up, moved or left.
It only ever READS the save files.

What it writes (in --data, default ~/.local/share/grimsim-watch):
  items.jsonl   the record: one JSON object per line, only ever added to. Any tool can read it.
  state.json    what the last look saw, so a restart carries on where it stopped.

A line of items.jsonl:
  t       when the save that showed the change was written, ms since 1970
  at      the same as text, UTC
  what    "initial"  it was already there when the record began
          "found"    never seen before
          "back"     seen before, was gone, is there again
          "moved"    lies somewhere else now
          "more" / "fewer"   more or fewer copies, still somewhere
          "gone"     no save holds it any more (sold, dropped, used, taken apart)
  key     the same for the same item: its records, attachments and seed (as grimsim keys items)
  from, to   how many lay where before and after: {"Roon: Bag 1": 1, "Shared stash, tab 2": 1}
             (a stack counts as its size, so using a potion shows as "fewer")
  item    everything the save holds about the item, enough to write it back one day
  money   on "gone"/"fewer": how each character's money changed in the same look (a rise suggests a sale)
The first line of a record is {"what": "start", ...}.

The game writes a character and the shared stash at different moments, so an item being moved
between them can show as "gone" and then "back" a little later.

Needs only Python 3.8+, nothing else.
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import struct
import sys
import time
from datetime import datetime, timezone

VERSION = 2  # 2: a stack counts as its size
POLL = 2.0  # seconds between looks at the folder
SETTLE = 2.0  # a changed folder is read once nothing in it has changed for this long
GAME_ID = '219990'


# ---- reading a save (a port of src/core/save/reader.ts and parse.ts) ----

class Reader:
    def __init__(self, data: bytes):
        self.d = data
        k = (struct.unpack_from('<I', data, 0)[0] ^ 0x55555555) & 0xFFFFFFFF
        self.p = 4
        self.key = k
        table = []
        for _ in range(256):
            k = ((k >> 1) | (k << 31)) & 0xFFFFFFFF
            k = (k * 39916801) & 0xFFFFFFFF
            table.append(k)
        self.table = table
        self.blocks: list[int] = []

    @property
    def eof(self) -> bool:
        return self.p >= len(self.d)

    def next_int(self) -> int:
        """An int that does not move the key on (block lengths and end markers)."""
        v = struct.unpack_from('<I', self.d, self.p)[0] ^ self.key
        self.p += 4
        return v

    def int(self) -> int:
        d, p, t = self.d, self.p, self.table
        v = struct.unpack_from('<I', d, p)[0] ^ self.key
        self.key ^= t[d[p]] ^ t[d[p + 1]] ^ t[d[p + 2]] ^ t[d[p + 3]]
        self.p = p + 4
        return v

    def byte(self) -> int:
        b = self.d[self.p]
        self.p += 1
        v = (b ^ self.key) & 0xFF
        self.key ^= self.table[b]
        return v

    def bytes(self, n: int) -> bytes:
        if n < 0 or self.p + n > len(self.d):
            raise ValueError(f'read past the end of the file at {self.p}')
        d, t, key, p = self.d, self.table, self.key, self.p
        out = bytearray(n)
        for i in range(n):
            b = d[p + i]
            out[i] = (b ^ key) & 0xFF
            key ^= t[b]
        self.key = key
        self.p = p + n
        return bytes(out)

    def str(self) -> str:
        n = self.int()
        if n > 65536:
            raise ValueError(f'string too long ({n}) at {self.p}')
        return self.bytes(n).decode('latin1')

    def wstr(self) -> str:
        n = self.int()
        if n > 65536:
            raise ValueError(f'wide string too long ({n}) at {self.p}')
        return self.bytes(n * 2).decode('utf-16-le', 'replace')

    def int_or_record(self):
        """A field that is an int or a record path; an empty string and 0 are stored the same."""
        n = self.int()
        if 8 <= n <= 300 and self.p + n <= len(self.d):
            key, p = self.key, self.p
            bs = self.bytes(n)
            if bs[:8] == b'records/':
                return bs.decode('latin1')
            self.key, self.p = key, p
        return n

    def block_start(self) -> int:
        block = self.int()
        length = self.next_int()
        self.blocks.append(self.p + length)
        return block

    def block_end(self) -> None:
        end = self.blocks.pop()
        if self.p > end:
            raise ValueError(f'read past block end (pos {self.p}, end {end})')
        if end + 4 > len(self.d):
            raise ValueError('block runs past the end of the file')
        if self.p < end:
            self.bytes(end - self.p)
        if self.next_int() != 0:
            raise ValueError(f'bad block end marker at {self.p}')


def read_item(r: Reader, new: bool) -> dict:
    it = {
        'base': r.str(), 'prefix': r.str(), 'suffix': r.str(), 'modifier': r.str(), 'transmute': r.str(),
        'seed': r.int(), 'component': r.str(), 'relicBonus': r.str(), 'componentSeed': r.int(),
        'augment': r.str(), 'unknown': r.int(), 'augmentSeed': r.int(),
    }
    if new:
        extra = [r.int_or_record(), r.int_or_record(), r.int_or_record()]
        it['stack'] = r.int()
        extra += [r.int_or_record(), r.int_or_record()]
    else:
        extra = [r.int()]
        it['stack'] = r.int()
    it['extra'] = extra
    return it


def read_stash_tab(r: Reader, new: bool) -> list[dict]:
    r.block_start()
    r.int()
    r.int()
    items = []
    for _ in range(r.int()):
        it = read_item(r, new)
        r.int()  # x and y, as floats
        r.int()
        items.append(it)
    r.block_end()
    return items


def parse_character(data: bytes) -> dict:
    """Name, hardcore, money and the items of a player.gdc, each with the place it lies in."""
    r = Reader(data)
    if r.int() != 0x58434447:
        raise ValueError('not a Grim Dawn character file')
    header = r.int()
    name = r.wstr()
    r.byte()
    r.str()
    r.int()
    hardcore = r.byte()
    if header >= 2:
        r.byte()
    if r.next_int() != 0:
        raise ValueError('bad header end marker')
    r.int()
    r.bytes(16)
    out = {'name': name, 'hardcore': bool(hardcore), 'money': None, 'items': []}
    seen = set()
    while not r.eof:
        block = r.block_start()
        ver = r.int()
        if block == 1:
            r.byte()
            r.byte()
            r.byte()
            r.byte()
            out['money'] = r.int()
        elif block == 3:
            new = ver >= 5
            if r.byte():
                bags = r.int()
                r.int()
                r.int()
                for b in range(bags):
                    r.block_start()
                    r.byte()
                    for _ in range(r.int()):
                        it = read_item(r, new)
                        r.int()
                        r.int()
                        out['items'].append((f'Bag {b + 1}', it))
                    r.block_end()
                r.byte()
                for _ in range(12):
                    out['items'].append(('Worn', read_item(r, new)))
                    r.byte()
                r.byte()
                for _ in range(2):
                    out['items'].append(('Worn', read_item(r, new)))
                    r.byte()
                r.byte()
                for _ in range(2):
                    out['items'].append(('Worn', read_item(r, new)))
                    r.byte()
        elif block == 4:
            for t in range(r.int()):
                for it in read_stash_tab(r, ver >= 7):
                    out['items'].append((f'Stash, tab {t + 1}', it))
        seen.add(block)
        r.block_end()
    # a file cut short mid-write must not read as a character that owns nothing
    if 3 not in seen or 4 not in seen:
        raise ValueError('the inventory or the stash is missing')
    return out


def parse_stash(data: bytes) -> list[list[dict]]:
    """The tabs of a shared stash (transfer.gst / transfer.gsh)."""
    r = Reader(data)
    r.int()
    r.block_start()
    version = r.int()
    r.next_int()
    r.str()
    if version >= 5:
        r.byte()
    tabs = [read_stash_tab(r, version >= 6) for _ in range(r.int())]
    r.block_end()
    return tabs


def item_key(it: dict) -> str:
    """The same key grimsim gives an item (refKey of itemRefFromSave)."""
    asc = it['extra'][0] if it['extra'] and isinstance(it['extra'][0], str) else ''
    return '|'.join([it['base'], it['prefix'], it['suffix'], it['modifier'], it['component'], it['relicBonus'], it['augment'], asc, str(it['seed'])])


# ---- the record ----

def sources(save_dir: str) -> dict[str, str]:
    """Every file that holds items, by a lasting name."""
    out = {}
    for f in sorted(glob.glob(os.path.join(glob.escape(save_dir), 'main', '*', 'player.gdc'))):
        out['char:' + os.path.basename(os.path.dirname(f))] = f
    for name, label in (('transfer.gst', 'shared'), ('transfer.gsh', 'shared-hc')):
        f = os.path.join(save_dir, name)
        if os.path.isfile(f):
            out[label] = f
    return out


def stamps(files: dict[str, str]) -> dict[str, list[int]]:
    out = {}
    for name, f in files.items():
        try:
            st = os.stat(f)
            out[name] = [st.st_mtime_ns, st.st_size]
        except OSError:
            pass
    return out


def read_source(name: str, path: str) -> dict:
    """One file's items: {'items': {key: {place: copies}}, 'catalog': {key: item}, 'money', 'who'}."""
    with open(path, 'rb') as fh:
        data = fh.read()
    placed = []
    money = None
    who = None
    if name.startswith('char:'):
        c = parse_character(data)
        who = c['name'] or name[5:].lstrip('_')
        money = c['money']
        placed = [(f'{who}: {place}', it) for place, it in c['items']]
    else:
        label = 'Shared stash' if name == 'shared' else 'Shared stash (hardcore)'
        for t, tab in enumerate(parse_stash(data)):
            placed += [(f'{label}, tab {t + 1}', it) for it in tab]
    items: dict[str, dict[str, int]] = {}
    catalog = {}
    for place, it in placed:
        if not it['base']:
            continue
        key = item_key(it)
        items.setdefault(key, {})
        # a stack counts as its size
        items[key][place] = items[key].get(place, 0) + max(1, it.get('stack') or 0)
        catalog[key] = it
    return {'items': items, 'catalog': catalog, 'money': money, 'who': who}


def merged(per_source: dict[str, dict]) -> dict[str, dict[str, int]]:
    out: dict[str, dict[str, int]] = {}
    for src in per_source.values():
        for key, places in src['items'].items():
            mine = out.setdefault(key, {})
            for place, n in places.items():
                mine[place] = mine.get(place, 0) + n
    return out


def iso(ms: int) -> str:
    return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def new_state() -> dict:
    return {'version': VERSION, 'stamps': {}, 'sources': {}, 'catalog': {}, 'known': {}, 'started': 0}


def look(state: dict, save_dir: str, log=lambda m: None) -> tuple[list[dict], bool]:
    """Read every file that changed since the last look; return the lines to add to the record, and whether a file could not be read."""
    files = sources(save_dir)
    now_stamps = stamps(files)
    changed = [n for n in now_stamps if state['stamps'].get(n) != now_stamps[n]]
    removed = [n for n in state['sources'] if n not in files]
    if not changed and not removed:
        return [], False
    failed = False
    first = not state['started']
    # a state from before stacks were counted by size: everything is read again, and a count that
    # differs only because of that is not a change
    recount = bool(state.get('recount')) and not first
    before = merged(state['sources'])
    money: dict[str, int] = {}
    if first or recount:
        # the record begins with everything readable: what a half-written file holds must not turn up later as found
        try:
            for name in changed:
                read_source(name, files[name])
        except (ValueError, IndexError, struct.error, OSError) as e:
            log(f'waiting, cannot read {files[name]}: {e}')
            return [], True
        state.pop('recount', None)
    for name in changed:
        try:
            src = read_source(name, files[name])
        except (ValueError, IndexError, struct.error, OSError) as e:
            # written at this moment, or a format this does not know: what it held is taken to be there still
            log(f'cannot read {files[name]}: {e}')
            failed = True
            continue
        old = state['sources'].get(name)
        if src['money'] is not None and old and old.get('money') is not None and src['money'] != old['money']:
            money[src['who'] or name] = src['money'] - old['money']
        state['catalog'].update(src.pop('catalog'))
        state['sources'][name] = src
        state['stamps'][name] = now_stamps[name]
    for name in removed:
        del state['sources'][name]
        state['stamps'].pop(name, None)
    after = merged(state['sources'])
    # the moment the newest of the changed files was written
    t = max([now_stamps[n][0] // 1_000_000 for n in changed] or [int(time.time() * 1000)])
    lines: list[dict] = []
    if first:
        state['started'] = t
        lines.append({'t': t, 'at': iso(t), 'what': 'start', 'version': VERSION, 'saveDir': save_dir})
    total = lambda p: sum(p.values())
    for key in sorted(set(before) | set(after)):
        a, b = before.get(key, {}), after.get(key, {})
        if a == b or (recount and set(a) == set(b)):
            continue
        if not a:
            what = 'initial' if first else 'back' if key in state['known'] else 'found'
        elif not b:
            what = 'gone'
        elif total(b) != total(a):
            what = 'more' if total(b) > total(a) else 'fewer'
        else:
            what = 'moved'
        state['known'].setdefault(key, t)
        line = {'t': t, 'at': iso(t), 'what': what, 'key': key, 'from': a, 'to': b, 'item': state['catalog'].get(key)}
        if what in ('gone', 'fewer') and money:
            line['money'] = money
        lines.append(line)
    return lines, failed


def load_state(path: str) -> dict:
    try:
        with open(path, encoding='utf-8') as fh:
            s = json.load(fh)
        if s.get('version') == VERSION:
            return s
        if s.get('version') == 1:
            s.update(version=VERSION, stamps={}, recount=True)
            return s
        raise ValueError(f'state version {s.get("version")}')
    except FileNotFoundError:
        return new_state()
    except (ValueError, AttributeError, OSError) as e:
        # damaged, or from another version: set aside, and the record begins again (a new "start" line and "initial" items)
        aside = f'{path}.bad-{int(time.time())}'
        print(f'cannot use {path} ({e}); kept as {aside}, starting again', file=sys.stderr, flush=True)
        try:
            os.replace(path, aside)
        except OSError:
            pass
        return new_state()


def save_state(path: str, state: dict) -> None:
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(state, fh, separators=(',', ':'))
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def append(path: str, lines: list[dict]) -> None:
    # a line cut short by a crash is closed, so the next one stands by itself
    try:
        with open(path, 'rb') as fh:
            fh.seek(-1, os.SEEK_END)
            torn = fh.read(1) != b'\n'
    except OSError:
        torn = False
    with open(path, 'a', encoding='utf-8') as fh:
        if torn:
            fh.write('\n')
        for line in lines:
            fh.write(json.dumps(line, separators=(',', ':'), ensure_ascii=False) + '\n')
        fh.flush()
        os.fsync(fh.fileno())


def find_save_dir() -> str:
    found = sorted(glob.glob(os.path.expanduser(f'~/.local/share/Steam/userdata/*/{GAME_ID}/remote/save')))
    if len(found) == 1:
        return found[0]
    raise SystemExit('Say where the saves are with --save: ' + ('found none.' if not found else 'found ' + ', '.join(found)))


def show(path: str, count: int) -> None:
    try:
        with open(path, encoding='utf-8') as fh:
            rows = []
            for line in fh:
                try:
                    rows.append(json.loads(line))
                except ValueError:
                    pass  # blank, or cut short by a crash
    except FileNotFoundError:
        raise SystemExit(f'No record yet at {path}')
    rows = [r for r in rows if isinstance(r, dict) and r.get('what') not in ('start', 'initial', None)]
    for r in rows[-count:] if count > 0 else []:
        it = r.get('item') or {}
        name = it.get('base', r.get('key', '')).rsplit('/', 1)[-1].replace('.dbr', '')
        where = ', '.join(r['to']) if r['to'] else 'was in ' + ', '.join(r['from'])
        print(f"{r['at']}  {r['what']:<6} {name}  [{where}]")


def main() -> None:
    ap = argparse.ArgumentParser(description='Keep a lasting record of the items in the Grim Dawn saves. Only reads the saves.')
    ap.add_argument('--save', help='the save folder (holds main/ and transfer.gst); found by itself when there is one Steam user')
    ap.add_argument('--data', default=os.path.expanduser('~/.local/share/grimsim-watch'), help='where the record is kept')
    ap.add_argument('--once', action='store_true', help='look once and stop')
    ap.add_argument('--list', type=int, nargs='?', const=40, metavar='N', help='print the last N changes of the record and stop')
    args = ap.parse_args()
    record = os.path.join(args.data, 'items.jsonl')
    state_file = os.path.join(args.data, 'state.json')
    if args.list is not None:
        return show(record, args.list)
    save_dir = os.path.abspath(args.save or find_save_dir())
    if not os.path.isdir(os.path.join(save_dir, 'main')):
        raise SystemExit(f'{save_dir} has no main/ folder: not a Grim Dawn save folder')
    os.makedirs(args.data, exist_ok=True)
    state = load_state(state_file)
    log = lambda m: print(m, file=sys.stderr, flush=True)
    log(f'watching {save_dir}, record in {record}')
    seen = None
    quiet_since = 0.0
    while True:
        now_stamps = stamps(sources(save_dir))
        if now_stamps != seen:
            seen = now_stamps
            quiet_since = time.monotonic()
        # read once the folder has been still for a moment, so a save is not read half written
        if args.once or time.monotonic() - quiet_since >= SETTLE:
            lines, failed = look(state, save_dir, log)
            if lines:
                # the record first: after a crash between the two a change is noted twice, never lost
                append(record, lines)
                log(f'{len(lines)} lines: ' + ', '.join(f"{n} {w}" for w, n in sorted(_count(lines).items())))
            save_state(state_file, state)
            if args.once:
                return
            # a file that could not be read (half written) is tried again after a moment, for as long as it stays so
            quiet_since = time.monotonic() + 30 if failed else float('inf')
        time.sleep(POLL)


def _count(lines: list[dict]) -> dict[str, int]:
    out: dict[str, int] = {}
    for line in lines:
        out[line['what']] = out.get(line['what'], 0) + 1
    return out


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
