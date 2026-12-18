import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// the Steam Machine watcher is Python (the machine has no Node); its own tests run here when Python is around
test('steam watcher: record keeping', (t) => {
  if (spawnSync('python3', ['--version']).status !== 0) return t.skip('no python3');
  const r = spawnSync('python3', ['-m', 'unittest', 'tools/steam-watcher/test_watch.py'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
