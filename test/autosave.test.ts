import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AutoSaver, withSuffix } from '../web/src/autosave.ts';
import type { Build } from '../src/core/engine/types.ts';

const build = (level: number) => ({ name: 'x', level }) as unknown as Build;

test('autosave: forks a game save once, keeps a change whose write failed, last change wins', async () => {
  const posts: { name: string; id?: string; unique?: boolean; build: { level: number } }[] = [];
  let fail = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    if (fail) return { ok: false, statusText: 'down', json: async () => ({ error: 'down' }) };
    const b = JSON.parse(init.body);
    posts.push(b);
    return { ok: true, json: async () => ({ id: b.id ?? 'saved:abc', name: b.name }) };
  }) as unknown as typeof fetch;
  try {
    const forks: string[] = [];
    const errors: string[] = [];
    const s = new AutoSaver({ id: 'ssh:main/_Roon', name: 'Roon' }, { onFork: (t, was) => forks.push(`${was}->${t.id}`), onSaved: () => undefined, onError: (e) => errors.push(e.message) });
    // two quick changes: one write, of the later one, as a new build named after the save
    s.queue(build(1), 10_000);
    s.queue(build(2), 10_000);
    assert.equal(await s.flush(), true);
    assert.equal(posts.length, 1);
    assert.deepEqual([posts[0].name, posts[0].id, posts[0].unique, posts[0].build.level], ['Roon (edited)', undefined, true, 2]);
    assert.deepEqual(forks, ['ssh:main/_Roon->saved:abc']);
    // from then on it writes over that build
    s.queue(build(3), 10_000);
    await s.flush();
    assert.deepEqual([posts[1].name, posts[1].id, posts[1].build.level], ['Roon (edited)', 'saved:abc', 3]);
    assert.equal(forks.length, 1);
    // a failed write reports, says so, and is tried again by the next flush
    fail = true;
    s.queue(build(4), 10_000);
    assert.equal(await s.flush(), false);
    assert.deepEqual(errors, ['down']);
    assert.equal(posts.length, 2);
    fail = false;
    assert.equal(await s.flush(), true);
    assert.equal(posts[2].build.level, 4);
    // nothing waiting: nothing written
    assert.equal(await s.flush(), true);
    assert.equal(posts.length, 3);
    // a dropped change is not written
    s.queue(build(5), 10_000);
    s.cancel();
    await s.flush();
    assert.equal(posts.length, 3);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a suffix survives a long name', () => {
  assert.equal(withSuffix('Roon', ' copy'), 'Roon copy');
  const long = withSuffix('x'.repeat(80), ' (edited)');
  assert.equal(long.length, 80);
  assert.ok(long.endsWith(' (edited)'));
});
