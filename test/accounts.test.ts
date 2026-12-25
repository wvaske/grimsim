import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AccountError, Accounts, Throttle } from '../src/server/accounts.ts';

const fails = async (p: Promise<unknown>, status: number) => {
  await assert.rejects(p, (e) => e instanceof AccountError && e.status === status);
};

test('an account needs an unused invite, and the first one is the admin', async () => {
  const a = new Accounts(':memory:');
  await fails(a.signup('wes', 'a long password', 'made up', '1.1.1.1'), 403);
  const code = a.invite(undefined);
  const wes = await a.signup('wes', 'a long password', code, '1.1.1.1');
  assert.equal(wes.admin, true);
  // the code works once
  await fails(a.signup('other', 'a long password', code, '1.1.1.1'), 403);
  const second = a.invite(wes, 'for ann');
  await fails(a.signup('WES', 'a long password', second, '1.1.1.1'), 409);
  // a name that was taken does not use the invite up
  await fails(a.signup('ann', 'short', second, '1.1.1.1'), 400);
  const ann = await a.signup('ann', 'another long one', second, '1.1.1.1');
  assert.equal(ann.admin, false);
  assert.deepEqual(a.invites().map((i) => i.usedBy).sort(), ['ann', 'wes']);
  // an invite that has run out
  const old = a.invite(wes, '', Date.now() - 15 * 24 * 60 * 60 * 1000);
  await fails(a.signup('late', 'a long password', old, '1.1.1.1'), 403);
});

test('signing in: the password, a session, and its end', async () => {
  const a = new Accounts(':memory:');
  const wes = await a.signup('wes', 'a long password', a.invite(undefined), '1.1.1.1');
  await fails(a.login('wes', 'wrong password', '1.1.1.1'), 401);
  await fails(a.login('nobody', 'a long password', '1.1.1.1'), 401);
  assert.equal((await a.login('Wes', 'a long password', '1.1.1.1')).id, wes.id);
  const s = a.startSession(wes);
  assert.equal(a.session(s.token)?.name, 'wes');
  assert.equal(a.session(s.token, s.expires + 1), undefined);
  assert.equal(a.session('not a token'), undefined);
  // the token itself is not what is kept
  assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE token = ?').get(s.token)!.n, 0);
  a.endSession(s.token);
  assert.equal(a.session(s.token), undefined);
  // a new password signs every browser out
  const t = a.startSession(wes);
  await fails(a.setPassword(wes, 'wrong', 'the next long one'), 403);
  await a.setPassword(wes, 'a long password', 'the next long one');
  assert.equal(a.session(t.token), undefined);
  await a.login('wes', 'the next long one', '1.1.1.1');
});

test('too many failed tries are held off for a while', async () => {
  const a = new Accounts(':memory:');
  await a.signup('wes', 'a long password', a.invite(undefined), '1.1.1.1');
  for (let i = 0; i < 30; i++) await fails(a.login('wes', `wrong ${i}`, `2.2.${i}.1`), 401);
  // the right password does not get through either, from anywhere
  await fails(a.login('wes', 'a long password', '3.3.3.3'), 429);
  // tries sent side by side are counted before any is checked: no more get through than one after another
  const b = new Accounts(':memory:');
  await b.signup('ann', 'a long password', b.invite(undefined), '1.1.1.1');
  const all = await Promise.allSettled(Array.from({ length: 24 }, (_, i) => b.login('ann', `guess ${i}`, '9.9.9.9')));
  assert.equal(all.filter((r) => r.status === 'rejected' && (r.reason as AccountError).status === 401).length, 20);
  assert.equal(all.filter((r) => r.status === 'rejected' && (r.reason as AccountError).status === 429).length, 4);
  // a good sign-in does not count against the address
  const c = new Accounts(':memory:');
  await c.signup('bob', 'a long password', c.invite(undefined), '1.1.1.1');
  for (let i = 0; i < 40; i++) await c.login('bob', 'a long password', '5.5.5.5');
  const t = new Throttle(2, 1000);
  t.fail('k', 0);
  t.fail('k', 10);
  assert.equal(t.blocked('k', 20), true);
  assert.equal(t.blocked('k', 1011), false);
});

test('a sync key finds its player and can be taken back', async () => {
  const a = new Accounts(':memory:');
  const wes = await a.signup('wes', 'a long password', a.invite(undefined), '1.1.1.1');
  const key = a.syncKey(wes, 'steam machine');
  assert.equal(a.byKey(key)?.id, wes.id);
  assert.equal(a.byKey('gs_wrong'), undefined);
  assert.equal(a.dropSyncKey(wes, a.syncKeys(wes)[0].id), true);
  assert.equal(a.byKey(key), undefined);
  // a new password takes the keys with it
  const other = a.syncKey(wes, 'deck');
  await a.setPassword(wes, 'a long password', 'the next long one');
  assert.equal(a.byKey(other), undefined);
});

test('a character is seen by those it is shared with and nobody else', async () => {
  const a = new Accounts(':memory:');
  const wes = await a.signup('wes', 'a long password', a.invite(undefined), '1.1.1.1');
  const ann = await a.signup('ann', 'a long password', a.invite(wes), '1.1.1.1');
  const bob = await a.signup('bob', 'a long password', a.invite(wes), '1.1.1.1');
  a.setSharing(wes, 'saved:aaaaaaaaaaaa', false, ['ann', 'wes', 'nobody']);
  assert.deepEqual(a.sharing(wes, 'saved:aaaaaaaaaaaa'), { everyone: false, users: ['ann'] });
  assert.equal(a.maySee(ann, wes.id, 'saved:aaaaaaaaaaaa'), true);
  assert.equal(a.maySee(bob, wes.id, 'saved:aaaaaaaaaaaa'), false);
  assert.equal(a.maySee(ann, wes.id, 'saved:bbbbbbbbbbbb'), false);
  assert.deepEqual(a.sharedWith(ann).map((s) => [s.ownerName, s.char]), [['wes', 'saved:aaaaaaaaaaaa']]);
  assert.deepEqual(a.sharedWith(bob), []);
  a.setSharing(wes, 'local:main/_Roon', true, []);
  assert.equal(a.maySee(bob, wes.id, 'local:main/_Roon'), true);
  // what one shares is not listed as shared with oneself
  assert.deepEqual(a.sharedWith(wes), []);
  a.setSharing(wes, 'saved:aaaaaaaaaaaa', false, []);
  assert.equal(a.maySee(ann, wes.id, 'saved:aaaaaaaaaaaa'), false);
});
