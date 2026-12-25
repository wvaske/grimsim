#!/usr/bin/env python3
"""Tests for grimsim_sync.py: python3 tools/sync/test_sync.py"""
import os
import sys
import tempfile
import unittest
import unittest.mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import grimsim_sync as gs  # noqa: E402

gs.STEADY = 0  # the tests write a file and sync it at once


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
        self.assertEqual(self.run_sync(), {"sent": 0, "written": 0, "waiting": 0, "failed": 0, "unsteady": 0})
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
                raise gs.ServerError(400, "that file cannot be read")
            return real(path, data)

        self.server.send = send
        self.assertEqual(self.run_sync()["sent"], 1)
        self.assertIn("transfer.gst", self.server.have)

    def test_of_several_save_folders_the_player_chooses(self):
        home = os.path.join(self.tmp.name, "home")
        old = os.path.join(home, "Documents", "My Games", "Grim Dawn", "save")
        new = os.path.join(home, ".local", "share", "Steam", "userdata", "7", "219990", "remote", "save")
        for d, t in ((old, 1000), (new, 2000)):
            os.makedirs(os.path.join(d, "main", "_A"))
            f = os.path.join(d, "main", "_A", "player.gdc")
            open(f, "wb").write(b"x")
            os.utime(f, (t, t))
        import io
        with unittest.mock.patch.dict(os.environ, {"HOME": home, "USERPROFILE": home}), unittest.mock.patch.object(gs, "steam_dirs_windows", lambda: []), unittest.mock.patch.object(sys, "stdin", io.StringIO("")):
            # with nobody to ask, it stops and lists them, the one written last first
            with self.assertRaises(SystemExit) as stop:
                gs.find_save_dir()
            self.assertLess(str(stop.exception).index(os.path.realpath(new)), str(stop.exception).index(os.path.realpath(old)))
        said = iter(["", "7", "2"])
        self.assertEqual(gs.choose(["/a", "/b"], lambda _q: next(said)), "/b")

    def test_a_save_the_server_could_not_take_for_now_is_sent_again(self):
        real = self.server.send
        down = [True]

        def send(path, data):
            if down[0]:
                raise gs.ServerError(500, "try later")
            return real(path, data)

        self.server.send = send
        self.assertEqual(self.run_sync()["sent"], 0)
        down[0] = False
        self.assertEqual(self.run_sync()["sent"], 2)

    def test_a_save_in_place_that_the_server_was_not_told_of_is_told_again(self):
        self.run_sync()
        self.server.change("transfer.gst", b"stash with an item taken out")
        real = self.server.taken
        self.server.taken = lambda path, digest: (_ for _ in ()).throw(gs.ServerError(502, "gone"))
        with self.assertRaises(gs.ServerError):
            self.run_sync()
        self.assertEqual(open(self.stash, "rb").read(), b"stash with an item taken out")
        self.server.taken = real
        self.assertEqual(self.run_sync()["written"], 1)
        self.assertEqual(self.server.theirs["transfer.gst"], gs.sha(b"stash with an item taken out"))

    def test_a_save_written_during_the_last_look_is_not_written_over(self):
        self.run_sync()
        self.server.change("transfer.gst", b"stash with an item taken out")

        def running():
            # the game writes its save while this is asked
            open(self.stash, "wb").write(b"newer stash from the game")
            return False

        c = gs.sync(self.server, self.save, self.backups, self.sent, running=lambda: False) if False else None
        calls = [0]

        def run():
            calls[0] += 1
            return running() if calls[0] == 2 else False

        c = gs.sync(self.server, self.save, self.backups, self.sent, running=run)
        self.assertEqual((c["written"], c["waiting"]), (0, 1))
        self.assertEqual(open(self.stash, "rb").read(), b"newer stash from the game")
        self.assertEqual(os.listdir(self.backups) if os.path.isdir(self.backups) else [], [])

    def test_only_its_own_backup_folders_are_cleared_out(self):
        os.makedirs(os.path.join(self.backups, "2024-tax"))
        for i in range(gs.KEEP_BACKUPS + 3):
            os.makedirs(os.path.join(self.backups, f"2020-01-01T00-00-00-{i:03d}"))
        gs.prune(self.backups)
        left = os.listdir(self.backups)
        self.assertIn("2024-tax", left)
        self.assertEqual(len(left), gs.KEEP_BACKUPS + 1)

    def test_a_save_still_being_written_is_left_alone(self):
        os.utime(self.char, None)
        with unittest.mock.patch.object(gs, "STEADY", 60):
            self.assertIsNone(gs.read_steady(self.char))

    def test_only_one_runs_at_a_time(self):
        lock = os.path.join(self.tmp.name, "lock")
        held = gs.only_one(lock)
        try:
            import subprocess
            r = subprocess.run([sys.executable, "-c", "import sys; sys.path.insert(0, sys.argv[1]); import grimsim_sync as g; g.only_one(sys.argv[2])", os.path.dirname(os.path.abspath(gs.__file__)), lock], capture_output=True, text=True)
            self.assertNotEqual(r.returncode, 0)
            self.assertIn("already running", r.stderr)
        finally:
            held.close()

    def test_the_key_is_not_sent_in_the_clear(self):
        with self.assertRaises(SystemExit):
            gs.Server("http://grimsim.example.org", "gs_x")
        gs.Server("https://grimsim.example.org", "gs_x")
        gs.Server("http://127.0.0.1:4777", "gs_x")


if __name__ == "__main__":
    unittest.main()
