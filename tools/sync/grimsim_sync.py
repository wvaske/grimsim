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
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

CONFIG = os.path.expanduser("~/.config/grimsim-sync.json")
KEEP_BACKUPS = 100
MAX_SAVE = 16 * 1024 * 1024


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
    if len(found) > 1:
        # with cloud saves on, the game writes under Steam's userdata and an older folder may be left in Documents
        found.sort(key=newest, reverse=True)
        print("More than one save folder found. Using the one written last:\n  " + found[0] + "\nnot:\n  " + "\n  ".join(found[1:]) + "\nChoose another with --save.")
    return found[0]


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
            out = subprocess.run(["tasklist", "/fo", "csv", "/nh"], capture_output=True, text=True, timeout=20).stdout
            return "grim dawn.exe" in out.lower()
        r = subprocess.run(["pgrep", "-fi", "[G]rim [D]awn.exe"], capture_output=True, text=True, timeout=20)
        if r.returncode not in (0, 1):
            return True
        return r.stdout.strip() != ""
    except Exception:  # noqa: BLE001
        return True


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
            raise RuntimeError(f"the server said {e.code}: {msg or e.reason}") from None

    def files(self) -> list[dict]:
        return json.loads(self.call("GET", "/api/sync/files"))["files"]

    def send(self, path: str, data: bytes) -> dict:
        return json.loads(self.call("PUT", "/api/sync/file?path=" + urllib.parse.quote(path, safe=""), data, "application/octet-stream"))

    def fetch(self, path: str) -> bytes:
        return self.call("GET", "/api/sync/file?path=" + urllib.parse.quote(path, safe=""))

    def taken(self, path: str, digest: str) -> bool:
        return bool(json.loads(self.call("POST", "/api/sync/taken", json.dumps({"path": path, "hash": digest}).encode())).get("ok"))


def keep_copy(backups: str, path: str, data: bytes) -> str:
    """Keep the old file, and drop the oldest copies past the last KEEP_BACKUPS."""
    where = os.path.join(backups, time.strftime("%Y-%m-%dT%H-%M-%S") + f"-{int(time.time() * 1000) % 1000:03d}", *path.split("/"))
    os.makedirs(os.path.dirname(where), exist_ok=True)
    with open(where, "wb") as f:
        f.write(data)
    try:
        old = sorted(os.listdir(backups))
        for d in old[: max(0, len(old) - KEEP_BACKUPS)]:
            shutil.rmtree(os.path.join(backups, d), ignore_errors=True)
    except OSError:
        pass
    return where


def replace(target: str, data: bytes) -> None:
    """Put the new file in place in one step, with the old file's permissions."""
    tmp = target + ".grimsim-new"
    try:
        with open(tmp, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        try:
            shutil.copymode(target, tmp)
        except OSError:
            pass
        os.replace(tmp, target)
    finally:
        if os.path.exists(tmp):
            os.remove(tmp)


def sync(server: Server, save_dir: str, backups: str, sent: dict[str, str], running=game_running) -> dict[str, int]:
    """
    One pass. `sent` remembers the hash of each file as it was last sent, so only what changed is
    sent again. Returns how many files were sent, written back, and left waiting.
    """
    count = {"sent": 0, "written": 0, "waiting": 0}
    local = save_files(save_dir)
    for path, f in local.items():
        try:
            with open(f, "rb") as fh:
                data = fh.read()
        except OSError:
            continue  # being written just now: the next pass
        digest = sha(data)
        if sent.get(path) == digest or len(data) > MAX_SAVE:
            continue
        try:
            r = server.send(path, data)
        except RuntimeError as e:
            # one save the server will not take does not hold up the others; it is tried again when it changes
            log(f"{path}: {e}")
            sent[path] = digest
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
        with open(target, "rb") as fh:
            old = fh.read()
        if sha(old) != sent.get(path) or entry.get("theirs") != sha(old):
            # it was written since it was sent, or the server's copy came from another machine: never written over
            count["waiting"] += 1
            continue
        new = server.fetch(path)
        if sha(new) != entry["hash"]:
            count["waiting"] += 1
            continue
        kept = keep_copy(backups, path, old)
        # the game may have been started in the meantime
        with open(target, "rb") as fh:
            still = fh.read()
        if running() or sha(still) != sha(old):
            count["waiting"] += 1
            continue
        replace(target, new)
        sent[path] = entry["hash"]
        if server.taken(path, entry["hash"]):
            count["written"] += 1
            log(f"wrote the changed {path} ({', '.join(entry.get('changes', [])) or 'changed on the server'}); the old file is at {kept}")
        else:
            log(f"wrote {path}, but the server has changed it again; the next pass takes that")
    return count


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
    save_dir = s["save"] or find_save_dir()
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
    log(f"syncing {save_dir} with {server.url}")
    sent: dict[str, str] = {}
    waiting = -1
    while True:
        try:
            c = sync(server, save_dir, args.backups, sent)
            if c["waiting"] != waiting and c["waiting"]:
                log(f"{c['waiting']} changed save(s) wait on the server: they are written once Grim Dawn is closed")
            waiting = c["waiting"]
        except (RuntimeError, urllib.error.URLError, OSError, ValueError) as e:
            log(f"could not sync: {e}")
            if args.once:
                sys.exit(1)
        if args.once:
            return
        time.sleep(max(2.0, args.every))


if __name__ == "__main__":
    main()
