#!/usr/bin/env python3
"""Tests for grimsim_sync.py: python3 tools/sync/test_sync.py"""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import grimsim_sync as gs  # noqa: E402


class FakeServer:
    """What the server does, as far as the sync program sees it."""

    def __init__(self):
        self.have: dict[str, bytes] = {}
        self.theirs: dict[str, str] = {}
        self.sends = 0

    def send(self, path, data):
        self.sends += 1
        if self.have.get(path) == data:
            self.theirs[path] = gs.sha(data)
            return {"state": "same", "notes": []}
        if path in self.have and self.theirs.get(path) == gs.sha(data):
            return {"state": "waiting", "notes": []}
        self.have[path] = data
        self.theirs[path] = gs.sha(data)
        return {"state": "taken", "notes": []}

    def change(self, path, data):
        self.have[path] = data

    def files(self):
        return [{"path": p, "hash": gs.sha(d), "theirs": self.theirs.get(p), "pending": self.theirs.get(p) != gs.sha(d), "changes": ["added: x"]} for p, d in self.have.items()]

    def fetch(self, path):
        return self.have[path]

    def taken(self, path, digest):
        if gs.sha(self.have[path]) != digest:
            return False
        self.theirs[path] = digest
        return True


class SyncTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.save = os.path.join(self.tmp.name, "save")
        self.backups = os.path.join(self.tmp.name, "backups")
        os.makedirs(os.path.join(self.save, "main", "_Roon"))
        os.makedirs(os.path.join(self.save, "main", "empty"))
        self.char = os.path.join(self.save, "main", "_Roon", "player.gdc")
        self.stash = os.path.join(self.save, "transfer.gst")
        open(self.char, "wb").write(b"character one")
        open(self.stash, "wb").write(b"stash one")
        self.server = FakeServer()
        self.sent: dict[str, str] = {}

    def tearDown(self):
        self.tmp.cleanup()

    def run_sync(self, running=False):
        return gs.sync(self.server, self.save, self.backups, self.sent, running=lambda: running)

    def test_only_saves_are_found(self):
        open(os.path.join(self.save, "notes.txt"), "w").write("x")
        self.assertEqual(sorted(gs.save_files(self.save)), ["main/_Roon/player.gdc", "transfer.gst"])

    def test_sends_what_changed_and_only_that(self):
        self.assertEqual(self.run_sync()["sent"], 2)
        self.assertEqual(self.run_sync()["sent"], 0)
        open(self.char, "wb").write(b"character two")
        self.assertEqual(self.run_sync()["sent"], 1)
        self.assertEqual(self.server.have["main/_Roon/player.gdc"], b"character two")

    def test_a_changed_save_is_written_back_with_the_old_one_kept(self):
        self.run_sync()
        self.server.change("transfer.gst", b"stash with a new item")
        c = self.run_sync()
        self.assertEqual(c["written"], 1)
        self.assertEqual(open(self.stash, "rb").read(), b"stash with a new item")
        kept = [os.path.join(d, f) for d, _, fs in os.walk(self.backups) for f in fs]
        self.assertEqual([open(k, "rb").read() for k in kept], [b"stash one"])
        self.assertFalse(os.path.exists(self.stash + ".grimsim-new"))
        # and it is settled: nothing more is sent or written
        self.assertEqual(self.run_sync(), {"sent": 0, "written": 0, "waiting": 0})
        self.assertFalse(self.server.files()[1]["pending"])

    def test_nothing_is_written_while_the_game_runs(self):
        self.run_sync()
        self.server.change("transfer.gst", b"stash with a new item")
        c = self.run_sync(running=True)
        self.assertEqual((c["written"], c["waiting"]), (0, 1))
        self.assertEqual(open(self.stash, "rb").read(), b"stash one")
        self.assertEqual(self.run_sync()["written"], 1)

    def test_a_save_written_since_it_was_sent_goes_first(self):
        self.run_sync()
        self.server.change("transfer.gst", b"stash with a new item")
        # the game wrote the file after the last pass; this pass sends it, and the server (here) takes it as the newer one
        open(self.stash, "wb").write(b"stash two, played on")
        c = self.run_sync()
        self.assertEqual(c["written"], 0)
        self.assertEqual(open(self.stash, "rb").read(), b"stash two, played on")

    def test_a_file_that_is_not_what_the_server_said_is_not_written(self):
        self.run_sync()
        self.server.change("transfer.gst", b"stash with a new item")
        self.server.fetch = lambda path: b"something else"
        c = self.run_sync()
        self.assertEqual((c["written"], c["waiting"]), (0, 1))
        self.assertEqual(open(self.stash, "rb").read(), b"stash one")

    def test_a_save_from_another_machine_is_not_written_over_this_one(self):
        self.run_sync()
        # another machine sent a different save of the same character, and the server changed that one
        self.server.theirs["transfer.gst"] = gs.sha(b"the other machine's stash")
        self.server.change("transfer.gst", b"the other machine's stash with a new item")
        c = self.run_sync()
        self.assertEqual((c["written"], c["waiting"]), (0, 1))
        self.assertEqual(open(self.stash, "rb").read(), b"stash one")

    def test_one_refused_save_does_not_stop_the_rest(self):
        real = self.server.send

        def send(path, data):
            if path.startswith("main/"):
                raise RuntimeError("the server said 400: that file cannot be read")
            return real(path, data)

        self.server.send = send
        self.assertEqual(self.run_sync()["sent"], 1)
        self.assertIn("transfer.gst", self.server.have)

    def test_of_several_save_folders_the_one_written_last_is_used(self):
        home = os.path.join(self.tmp.name, "home")
        old = os.path.join(home, "Documents", "My Games", "Grim Dawn", "save")
        new = os.path.join(home, ".local", "share", "Steam", "userdata", "7", "219990", "remote", "save")
        for d, t in ((old, 1000), (new, 2000)):
            os.makedirs(os.path.join(d, "main", "_A"))
            f = os.path.join(d, "main", "_A", "player.gdc")
            open(f, "wb").write(b"x")
            os.utime(f, (t, t))
        before = os.environ.get("HOME")
        os.environ["HOME"] = home
        try:
            self.assertEqual(gs.find_save_dir(), os.path.realpath(new))
        finally:
            os.environ["HOME"] = before or ""

    def test_the_key_is_not_sent_in_the_clear(self):
        with self.assertRaises(SystemExit):
            gs.Server("http://grimsim.example.org", "gs_x")
        gs.Server("https://grimsim.example.org", "gs_x")
        gs.Server("http://127.0.0.1:4777", "gs_x")


if __name__ == "__main__":
    unittest.main()
