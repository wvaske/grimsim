import { test } from 'node:test';
import assert from 'node:assert/strict';
import { privateAddress, sourcesChangeProblem } from '../src/server/access.ts';

test('who may change the Sources', () => {
  const ok = (c: Parameters<typeof sourcesChangeProblem>[0], cfg = {}) => sourcesChangeProblem(c, cfg) === undefined;
  // this machine: always, also through IPv6 and mapped addresses
  assert.ok(ok({ from: '127.0.0.1', host: 'localhost:4777' }));
  assert.ok(ok({ from: '::ffff:127.0.0.1', host: '127.0.0.1:4777', origin: 'http://127.0.0.1:4777' }));
  assert.ok(ok({ from: '::1', host: '[::1]:4777' }));
  // another machine: refused unless the config allows it, and the message says how
  assert.match(sourcesChangeProblem({ from: '192.168.1.20', host: '192.168.1.5:4777' }, {})!, /remoteSources/);
  const remote = { remoteSources: true };
  assert.ok(ok({ from: '192.168.1.20', host: '192.168.1.5:4777', origin: 'http://192.168.1.5:4777' }, remote));
  assert.ok(ok({ from: '::ffff:10.0.0.9', host: '10.0.0.1:4777' }, remote));
  // never from a public address
  assert.ok(!ok({ from: '8.8.8.8', host: '192.168.1.5:4777' }, remote));
  // a name has to be listed: a stranger's name pointed at this machine is refused, also from this machine itself
  assert.match(sourcesChangeProblem({ from: '192.168.1.20', host: 'evil.example:4777', origin: 'http://evil.example:4777' }, remote)!, /trustedHosts/);
  assert.ok(!ok({ from: '127.0.0.1', host: 'evil.example:4777' }));
  assert.ok(ok({ from: '192.168.1.20', host: 'Sim.Lan:4777', origin: 'http://sim.lan:4777' }, { remoteSources: true, trustedHosts: ['sim.lan'] }));
  // a name that only looks like an address is a name
  assert.ok(!ok({ from: '127.0.0.1', host: '127.attacker.example:4777', origin: 'http://127.attacker.example:4777' }));
  assert.ok(!ok({ from: '192.168.1.20', host: '10.attacker.example:4777' }, remote));
  // a hand-edited config with the wrong types allows nothing extra and does not throw
  assert.ok(!ok({ from: '192.168.1.20', host: '192.168.1.5:4777' }, { remoteSources: 'false' as unknown as boolean }));
  assert.ok(!ok({ from: '192.168.1.20', host: 'sim.lan:4777' }, { remoteSources: true, trustedHosts: 'sim.lan' as unknown as string[] }));
  assert.ok(!ok({ from: '192.168.1.20', host: 'sim.lan:4777' }, { remoteSources: true, trustedHosts: [123] as unknown as string[] }));
  // a listed name does nothing without remoteSources
  assert.ok(!ok({ from: '192.168.1.20', host: 'sim.lan:4777' }, { trustedHosts: ['sim.lan'] }));
  // a page on another site asking a browser to post here is refused, local or remote
  assert.ok(!ok({ from: '127.0.0.1', host: '127.0.0.1:4777', origin: 'http://evil.example' }));
  assert.ok(!ok({ from: '192.168.1.20', host: '192.168.1.5:4777', origin: 'http://evil.example' }, remote));
  assert.ok(!ok({ from: '192.168.1.20', host: '192.168.1.5:4777', origin: 'null' }, remote));
  assert.ok(!ok({ from: '192.168.1.20', host: '192.168.1.5:4777', origin: 'http://192.168.1.5:9999' }, remote));
});

test('private addresses', () => {
  for (const a of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '169.254.1.1', '127.0.0.1', '::1', 'fd12:3456::1', 'fe80::1', '::ffff:192.168.1.1', '[fd00::1]', '[::ffff:192.168.1.1]', '[::1]']) assert.ok(privateAddress(a), a);
  for (const a of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '2001:db8::1', 'example.com', '10.example.com', '127.attacker.example', '10.999.999.999', '192.168.1.999', '127.0.0.1.evil', '']) assert.ok(!privateAddress(a), a);
});
