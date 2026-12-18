"""Tests of the record keeping, with made-up saves. Run: python3 -m unittest tools/steam-watcher/test_watch.py"""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import grimsim_watch as w  # noqa: E402


def item(base, seed=1):
    return {'base': base, 'prefix': '', 'suffix': '', 'modifier': '', 'transmute': '', 'seed': seed, 'component': '', 'relicBonus': '', 'componentSeed': 0, 'augment': '', 'unknown': 0, 'augmentSeed': 0, 'stack': 1, 'extra': [0, 0, 0, 0, 0]}


class Record(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.dir, 'main', '_Ann'))
        self.char = os.path.join(self.dir, 'main', '_Ann', 'player.gdc')
        self.stash = os.path.join(self.dir, 'transfer.gst')
        self.held = {}
        self.broken = set()
        self.n = 0
        real = w.read_source

        def fake(name, path):
            if name in self.broken:
                raise ValueError('half written')
            placed, money = self.held[name]
            items, catalog = {}, {}
            for place, it in placed:
                k = w.item_key(it)
                items.setdefault(k, {})
                items[k][place] = items[k].get(place, 0) + 1
                catalog[k] = it
            return {'items': items, 'catalog': catalog, 'money': money, 'who': 'Ann' if name.startswith('char:') else None}

        w.read_source = fake
        self.addCleanup(lambda: setattr(w, 'read_source', real))
        self.state = w.new_state()

    def write(self, name, placed, money=None):
        """A save with these items, written a second after the last one."""
        self.held[name] = (placed, money)
        self.touch(name)

    def touch(self, name):
        self.n += 1
        path = self.char if name.startswith('char:') else self.stash
        with open(path, 'w') as fh:
            fh.write(str(self.n))
        os.utime(path, (1000 + self.n, 1000 + self.n))

    def look(self):
        lines, failed = w.look(self.state, self.dir)
        return [(line['what'], line.get('key', '').split('|')[0], line.get('from'), line.get('to')) for line in lines], failed, lines

    def test_changes(self):
        sword, ring = item('records/sword.dbr'), item('records/ring.dbr')
        self.write('char:_Ann', [('Ann: Bag 1', sword)], 100)
        self.write('shared', [])
        got, _, lines = self.look()
        self.assertEqual([g[0] for g in got], ['start', 'initial'])
        self.assertEqual(lines[1]['t'], 1002000)
        self.assertEqual(lines[1]['item']['base'], 'records/sword.dbr')
        self.assertEqual(self.look()[0], [])
        # picked up
        self.write('char:_Ann', [('Ann: Bag 1', sword), ('Ann: Bag 2', ring)], 100)
        self.assertEqual(self.look()[0], [('found', 'records/ring.dbr', {}, {'Ann: Bag 2': 1})])
        # moved, and a second copy of the sword
        self.write('char:_Ann', [('Ann: Bag 1', sword), ('Ann: Bag 1', sword), ('Ann: Worn', ring)], 100)
        self.assertEqual(self.look()[0], [('moved', 'records/ring.dbr', {'Ann: Bag 2': 1}, {'Ann: Worn': 1}), ('more', 'records/sword.dbr', {'Ann: Bag 1': 1}, {'Ann: Bag 1': 2})])
        # sold: gone, with the money that came in
        self.write('char:_Ann', [('Ann: Bag 1', sword), ('Ann: Bag 1', sword)], 350)
        got, _, lines = self.look()
        self.assertEqual(got, [('gone', 'records/ring.dbr', {'Ann: Worn': 1}, {})])
        self.assertEqual(lines[0]['money'], {'Ann': 250})
        self.assertEqual(lines[0]['item']['base'], 'records/ring.dbr')
        # into the shared stash: the character is written first, the stash a moment later
        self.write('char:_Ann', [('Ann: Bag 1', sword)], 350)
        self.write('shared', [('Shared stash, tab 1', sword), ('Shared stash, tab 1', ring)])
        self.assertEqual(self.look()[0], [('back', 'records/ring.dbr', {}, {'Shared stash, tab 1': 1}), ('moved', 'records/sword.dbr', {'Ann: Bag 1': 2}, {'Ann: Bag 1': 1, 'Shared stash, tab 1': 1})])

    def test_a_file_that_cannot_be_read_keeps_its_items(self):
        sword = item('records/sword.dbr')
        self.write('char:_Ann', [('Ann: Bag 1', sword)])
        self.look()
        self.broken.add('char:_Ann')
        self.touch('char:_Ann')
        got, failed, _ = self.look()
        self.assertEqual((got, failed), ([], True))
        # still unread on the next look: tried again, and read once it is whole
        self.assertTrue(self.look()[1])
        self.broken.clear()
        self.held['char:_Ann'] = ([], None)
        self.assertEqual(self.look()[0], [('gone', 'records/sword.dbr', {'Ann: Bag 1': 1}, {})])

    def test_state_and_record_files(self):
        self.write('char:_Ann', [('Ann: Bag 1', item('records/sword.dbr'))])
        lines, _ = w.look(self.state, self.dir)
        w.append(os.path.join(self.dir, 'items.jsonl'), lines)
        w.save_state(os.path.join(self.dir, 'state.json'), self.state)
        again = w.load_state(os.path.join(self.dir, 'state.json'))
        self.assertEqual(w.look(again, self.dir), ([], False))
        self.assertEqual(w.load_state(os.path.join(self.dir, 'none.json'))['started'], 0)

    def test_key_is_grimsims(self):
        it = item('records/a.dbr', 7)
        it['prefix'], it['extra'] = 'records/p.dbr', ['records/asc.dbr', 0, 0, 0, 0]
        self.assertEqual(w.item_key(it), 'records/a.dbr|records/p.dbr||||||records/asc.dbr|7')


if __name__ == '__main__':
    unittest.main()
