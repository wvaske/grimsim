#!/usr/bin/env python3
"""
grimsim sync: keeps a grimsim server's copy of your Grim Dawn saves current, and puts the saves
the server has changed (an item stored, taken out, traded or rolled) back into your save folder.

It runs on the machine you play on. Every few seconds it looks at the save folder; a character or
shared stash that was written is sent to the server. When the server has a changed save waiting,
and Grim Dawn is not running, it replaces the file in the save folder with it, after keeping a
copy of the old one. It never writes while the game runs: the game keeps its saves in memory and
would write over the change.

It signs in with a sync key (make one on the server's page under your name), never your password.
The key only reaches the save sync.

  grimsim_sync.py --server https://grimsim.example.org --key gs_...        run until stopped
  grimsim_sync.py --once ...                                               one pass, then stop
  grimsim_sync.py --init --server ... --key ...                            write the settings file

Settings can also come from the file ~/.config/grimsim-sync.json ({"server", "key", "save"}), or
from GRIMSIM_SERVER, GRIMSIM_KEY and GRIMSIM_SAVE. Old files are kept in --backups
(default ~/.local/share/grimsim-sync/backups), the last 100 of them.

Needs only Python 3.8+, nothing else.
"""
from __future__ import annotations

import argparse
import glob
import hashlib
import json
import http.client
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

CONFIG = os.path.expanduser("~/.config/grimsim-sync.json")
KEEP_BACKUPS = 100
MAX_SAVE = 8 * 1024 * 1024
# a save is left alone until it has been still this long (seconds): the game may be in the middle of writing it
STEADY = 2.0
LOCK = os.path.expanduser("~/.config/grimsim-sync.lock")


LOG = ""


def log(msg: str) -> None:
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}"
    if sys.stdout is not None:  # there is none when started without a window (pythonw)
        print(line, flush=True)
    if LOG:
        try:
            # the log starts over once it is large
            mode = "w" if os.path.isfile(LOG) and os.path.getsize(LOG) > 1024 * 1024 else "a"
            with open(LOG, mode, encoding="utf-8") as fh:
                fh.write(line + "\n")
        except OSError:
            pass


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def steam_dirs_windows() -> list[str]:
    """Where Steam is installed on Windows: what the registry says, and the usual places."""
    out = [os.path.join(os.environ.get(v, ""), "Steam") for v in ("ProgramFiles(x86)", "ProgramFiles") if os.environ.get(v)]
    try:
        import winreg  # only on Windows

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Valve\Steam") as k:
            out.insert(0, os.path.normpath(winreg.QueryValueEx(k, "SteamPath")[0]))
    except Exception:  # noqa: BLE001
        pass
    return out


def newest(save_dir: str) -> float:
    """When anything in a save folder was last written."""
    times = [0.0]
    for base, _dirs, names in os.walk(save_dir):
        for n in names:
            if n.endswith((".gdc", ".gst", ".gsh")):
                try:
                    times.append(os.path.getmtime(os.path.join(base, n)))
                except OSError:
                    pass
    return max(times)


def find_save_dir() -> str:
    """The save folder: the one that holds main/ and transfer.gst. Of several, the one the game wrote last."""
    places = [
        os.path.expanduser("~/.local/share/Steam/userdata/*/219990/remote/save"),
        os.path.expanduser("~/.steam/steam/userdata/*/219990/remote/save"),
        os.path.expanduser("~/.var/app/com.valvesoftware.Steam/.local/share/Steam/userdata/*/219990/remote/save"),
        *[os.path.join(d, "userdata", "*", "219990", "remote", "save") for d in (steam_dirs_windows() if os.name == "nt" else [])],
        os.path.expanduser("~/Documents/My Games/Grim Dawn/save"),
        os.path.join(os.environ.get("USERPROFILE", ""), "Documents", "My Games", "Grim Dawn", "save"),
        os.path.join(os.environ.get("USERPROFILE", ""), "OneDrive", "Documents", "My Games", "Grim Dawn", "save"),
    ]
    found = [d for p in places for d in glob.glob(p) if os.path.isdir(os.path.join(d, "main"))]
    found = sorted(set(os.path.realpath(d) for d in found))
    if not found:
        raise SystemExit("No Grim Dawn save folder found. Give it with --save (the folder that holds main/ and transfer.gst).")
    if len(found) == 1:
        return found[0]
    # several: another Steam account on this machine, or an older folder left in Documents. Which is yours is for you to say.
    found.sort(key=newest, reverse=True)
    return choose(found)


def choose(found: list[str], ask=None) -> str:
    """Ask which of several save folders to sync (the one written last first). Without a keyboard to ask at, stop and list them."""
    lines = [f"  {i}. {d}  (last written {time.strftime('%Y-%m-%d %H:%M', time.localtime(newest(d)))})" for i, d in enumerate(found, 1)]
    if ask is None:
        if sys.stdin is None or not sys.stdin.isatty():
            raise SystemExit("More than one save folder found; choose one with --save:\n" + "\n".join(lines))
        ask = input
    print("More than one Grim Dawn save folder is on this machine:\n" + "\n".join(lines))
    while True:
        said = ask(f"Which one is yours to sync? (1-{len(found)}) ").strip()
        if said.isdigit() and 1 <= int(said) <= len(found):
            return found[int(said) - 1]


def save_files(save_dir: str) -> dict[str, str]:
    """Every save file, by the path the server knows it by (always with /)."""
    out: dict[str, str] = {}
    for group in ("main", "user"):
        base = os.path.join(save_dir, group)
        if not os.path.isdir(base):
            continue
        for name in sorted(os.listdir(base)):
            f = os.path.join(base, name, "player.gdc")
            if os.path.isfile(f):
                out[f"{group}/{name}/player.gdc"] = f
    for name in ("transfer.gst", "transfer.gsh"):
        f = os.path.join(save_dir, name)
        if os.path.isfile(f):
            out[name] = f
    return out


def game_running() -> bool:
    """Whether Grim Dawn runs on this machine. When that cannot be told, it counts as running: nothing is written."""
    try:
        if os.name == "nt":
            r = subprocess.run(["tasklist", "/fo", "csv", "/nh"], capture_output=True, text=True, timeout=20)
            # a list that could not be had, or is empty, tells nothing: that counts as running
            if r.returncode != 0 or "exe" not in r.stdout.lower():
                return True
            return "grim dawn.exe" in r.stdout.lower()
        r = subprocess.run(["pgrep", "-fi", "[G]rim [D]awn.exe"], capture_output=True, text=True, timeout=20)
        if r.returncode not in (0, 1):
            return True
        return r.stdout.strip() != ""
    except Exception:  # noqa: BLE001
        return True


class ServerError(RuntimeError):
    """What the server answered when it refused."""

    def __init__(self, code: int, msg: str):
        super().__init__(f"the server said {code}: {msg}")
        self.code = code


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """The key goes to the server it was made for and nowhere a redirect points."""

    def redirect_request(self, *a, **k):  # noqa: ANN002, ANN003
        return None


OPENER = urllib.request.build_opener(NoRedirect)


class Server:
    def __init__(self, url: str, key: str):
        self.url = url.rstrip("/")
        self.key = key
        if not self.url.startswith("https://") and not self.url.startswith(("http://localhost", "http://127.0.0.1", "http://[::1]")) and os.environ.get("GRIMSIM_ALLOW_HTTP") != "1":
            raise SystemExit("The server address has to begin with https:// so the key is not sent in the clear. (For a server on your own network: GRIMSIM_ALLOW_HTTP=1.)")

    def call(self, method: str, path: str, body: bytes | None = None, kind: str = "application/json") -> bytes:
        req = urllib.request.Request(self.url + path, data=body, method=method, headers={"authorization": f"Bearer {self.key}", "content-type": kind, "user-agent": "grimsim-sync"})
        try:
            with OPENER.open(req, timeout=60) as r:
                return r.read(MAX_SAVE + 1)
        except urllib.error.HTTPError as e:
            try:
                msg = json.loads(e.read()).get("error", "")
            except Exception:  # noqa: BLE001
                msg = ""
            raise ServerError(e.code, msg or str(e.reason)) from None

    def files(self) -> list[dict]:
        return json.loads(self.call("GET", "/api/sync/files"))["files"]

    def send(self, path: str, data: bytes) -> dict:
        return json.loads(self.call("PUT", "/api/sync/file?path=" + urllib.parse.quote(path, safe=""), data, "application/octet-stream"))

    def fetch(self, path: str) -> bytes:
        return self.call("GET", "/api/sync/file?path=" + urllib.parse.quote(path, safe=""))

    def taken(self, path: str, digest: str) -> bool:
        return bool(json.loads(self.call("POST", "/api/sync/taken", json.dumps({"path": path, "hash": digest}).encode())).get("ok"))


BACKUP_NAME = re.compile(r"^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}(-\d+)?$")


def keep_copy(backups: str, path: str, data: bytes) -> str:
    """Keep the old file in a folder of its own, named by the time."""
    name = time.strftime("%Y-%m-%dT%H-%M-%S") + f"-{int(time.time() * 1000) % 1000:03d}"
    n = 1
    while True:
        try:
            os.makedirs(os.path.join(backups, name if n == 1 else f"{name}-{n}"))
            break
        except FileExistsError:
            n += 1
    where = os.path.join(backups, name if n == 1 else f"{name}-{n}", *path.split("/"))
    os.makedirs(os.path.dirname(where), exist_ok=True)
    with open(where, "xb") as f:
        f.write(data)
    return where


def prune(backups: str) -> None:
    """Drop the oldest copies past the last KEEP_BACKUPS. Only folders this program made: nothing else in there is touched."""
    try:
        old = sorted(d for d in os.listdir(backups) if BACKUP_NAME.match(d) and os.path.isdir(os.path.join(backups, d)))
        for d in old[: max(0, len(old) - KEEP_BACKUPS)]:
            shutil.rmtree(os.path.join(backups, d), ignore_errors=True)
    except OSError:
        pass


def read_steady(f: str) -> bytes | None:
    """A file's bytes, or None while it is being written (it changed while it was read, or a moment ago) or is too large."""
    try:
        before = os.stat(f)
        if time.time() - before.st_mtime < STEADY or before.st_size > MAX_SAVE:
            return None
        with open(f, "rb") as fh:
            data = fh.read(MAX_SAVE + 1)
        after = os.stat(f)
    except OSError:
        return None
    if (before.st_mtime_ns, before.st_size) != (after.st_mtime_ns, after.st_size) or len(data) != after.st_size:
        return None
    return data


def sync(server: Server, save_dir: str, backups: str, sent: dict[str, str], running=game_running) -> dict[str, int]:
    """
    One pass. `sent` remembers the hash of each file as it was last sent, so only what changed is
    sent again. Returns how many files were sent, written back, and left waiting.
    """
    count = {"sent": 0, "written": 0, "waiting": 0, "failed": 0, "unsteady": 0}
    local = save_files(save_dir)
    refused = sent.setdefault("\0refused", {})  # type: ignore[arg-type]
    for path, f in local.items():
        try:
            if os.path.getsize(f) > MAX_SAVE:
                # never sent: said once, and counted as not synced
                if refused.get(path) != "too large":
                    log(f"{path} is larger than the server takes ({MAX_SAVE // (1024 * 1024)} MB): it is not synced")
                refused[path] = "too large"
                count["failed"] += 1
                continue
        except OSError:
            pass
        data = read_steady(f)
        if data is None:
            count["unsteady"] += 1
            continue  # being written just now: the next pass
        digest = sha(data)
        if sent.get(path) == digest or refused.get(path) == digest:
            continue
        try:
            r = server.send(path, data)
        except ServerError as e:
            # one save the server will not take does not hold up the others
            log(f"{path}: {e}")
            count["failed"] += 1
            if e.code in (400, 413):
                refused[path] = digest  # it is not a save the server can read: tried again when it changes
            continue
        sent[path] = digest
        count["sent"] += 1
        for note in r.get("notes", []):
            log(f"{path}: {note}")
        if r.get("state") == "taken":
            log(f"sent {path}")
    for entry in server.files():
        path = entry["path"]
        if not entry.get("pending") or path not in local:
            continue
        if running():
            count["waiting"] += 1
            continue
        target = local[path]
        old = read_steady(target)
        if old is not None and sha(old) == entry["hash"]:
            # it is in place already and the server was not told (the answer got lost): told again, nothing written
            if server.taken(path, entry["hash"]):
                sent[path] = entry["hash"]
                count["written"] += 1
            continue
        if old is None or sha(old) != sent.get(path) or entry.get("theirs") != sha(old):
            # it was written since it was sent, or the server's copy came from another machine: never written over
            count["waiting"] += 1
            continue
        new = server.fetch(path)
        if sha(new) != entry["hash"]:
            count["waiting"] += 1
            continue
        # the new file is made ready beside the old one first, so the last look at the old one is right before the swap
        fd, tmp = tempfile.mkstemp(prefix=".grimsim-", dir=os.path.dirname(target))
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(new)
                fh.flush()
                os.fsync(fh.fileno())
            try:
                shutil.copymode(target, tmp)
            except OSError:
                pass
            # everything slow is done before the last look: the copy of the old file, and asking whether the game runs
            kept = keep_copy(backups, path, old)
            started = running()
            still = read_steady(target)
            if started or still is None or sha(still) != sha(old):
                # the game was started, or the file written, in the meantime: nothing is written, and the copy is not needed
                shutil.rmtree(os.path.join(backups, os.path.relpath(kept, backups).split(os.sep)[0]), ignore_errors=True)
                count["waiting"] += 1
                continue
            os.replace(tmp, target)
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)
        prune(backups)
        sent[path] = entry["hash"]
        if server.taken(path, entry["hash"]):
            count["written"] += 1
            log(f"wrote the changed {path} ({', '.join(entry.get('changes', [])) or 'changed on the server'}); the old file is at {kept}")
        else:
            log(f"wrote {path}, but the server has changed it again; the next pass takes that")
    return count


def only_one(lock_file: str):
    """Only one of these runs at a time on a machine: two would write the same saves. Returns the open lock, to be kept."""
    os.makedirs(os.path.dirname(lock_file), exist_ok=True)
    fh = open(lock_file, "a+")
    try:
        if os.name == "nt":
            import msvcrt

            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl

            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        fh.close()
        raise SystemExit("Another grimsim sync is already running on this machine (stop it first: it would write the same saves).")
    return fh


def settings(args: argparse.Namespace) -> dict:
    cfg: dict = {}
    if os.path.isfile(CONFIG):
        try:
            with open(CONFIG) as fh:
                cfg = json.load(fh)
        except (OSError, ValueError) as e:
            raise SystemExit(f"{CONFIG} cannot be read: {e}")
    out = {
        "server": args.server or os.environ.get("GRIMSIM_SERVER") or cfg.get("server"),
        "key": args.key or os.environ.get("GRIMSIM_KEY") or cfg.get("key"),
        "save": args.save or os.environ.get("GRIMSIM_SAVE") or cfg.get("save"),
    }
    if not out["server"] or not out["key"]:
        raise SystemExit("The server address and a sync key are needed: --server and --key, or the settings file (see --help).")
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description="Keep a grimsim server's copy of your Grim Dawn saves current, and take changed saves back.")
    ap.add_argument("--server", help="address of the grimsim server, https://...")
    ap.add_argument("--key", help="a sync key made on the server's page (gs_...)")
    ap.add_argument("--save", help="the save folder (the one that holds main/ and transfer.gst); found by itself when there is one")
    ap.add_argument("--backups", default=os.path.expanduser("~/.local/share/grimsim-sync/backups"), help="where old save files are kept")
    ap.add_argument("--every", type=float, default=10.0, help="seconds between looks (default 10)")
    ap.add_argument("--once", action="store_true", help="one pass, then stop")
    ap.add_argument("--log", help="also write what happens to this file (for a start without a window)")
    ap.add_argument("--init", action="store_true", help=f"write the settings to {CONFIG} (readable by you only) and stop")
    args = ap.parse_args()
    global LOG
    LOG = args.log or ""
    s = settings(args)
    save_dir = os.path.abspath(os.path.expanduser(s["save"])) if s["save"] else find_save_dir()
    if not os.path.isdir(os.path.join(save_dir, "main")) and not os.path.isfile(os.path.join(save_dir, "transfer.gst")):
        raise SystemExit(f"{save_dir} does not look like a Grim Dawn save folder (no main/ in it).")
    if args.init:
        os.makedirs(os.path.dirname(CONFIG), exist_ok=True)
        fd = os.open(CONFIG, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as f:
            json.dump({"server": s["server"], "key": s["key"], "save": save_dir}, f, indent=2)
        os.chmod(CONFIG, 0o600)
        print(f"Wrote {CONFIG}")
        return
    server = Server(s["server"], s["key"])
    lock = only_one(LOCK)  # noqa: F841 (held while this runs)
    log(f"syncing {save_dir} with {server.url}")
    sent: dict[str, str] = {}
    waiting = -1
    while True:
        try:
            c = sync(server, save_dir, args.backups, sent)
            if args.once and c["unsteady"]:
                # a save written a moment ago is left alone until it is still: one pass waits for that
                time.sleep(STEADY + 0.5)
                again = sync(server, save_dir, args.backups, sent)
                c = {k: (again[k] if k in ("waiting", "unsteady") else c[k] + again[k]) for k in c}
                if c["unsteady"]:
                    log(f"{c['unsteady']} save(s) were being written and were not sent")
                    c["failed"] += c["unsteady"]
            if c["waiting"] != waiting and c["waiting"]:
                log(f"{c['waiting']} changed save(s) wait on the server: they are written once Grim Dawn is closed")
            waiting = c["waiting"]
        except (RuntimeError, urllib.error.URLError, http.client.HTTPException, OSError, ValueError) as e:
            log(f"could not sync: {e}")
            if args.once:
                sys.exit(1)
        if args.once:
            if c["failed"]:
                sys.exit(1)
            return
        time.sleep(max(2.0, args.every))


if __name__ == "__main__":
    main()
