// Run with: node --test event.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { sha256, ref, unref, eventOf, nodeOf, idOf, isEvent, E, KIND } from './event.mjs';
import { userIdOf, keyOf } from './sign.mjs';

const hex = b => Buffer.from(b).toString('hex');

test('sha256 agrees with the platform, at every length around a block', () => {
  for (const n of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 1000, 70000]) {
    const data = new Uint8Array(n).map((_, i) => (i * 31 + 7) & 255);
    assert.equal(hex(sha256(data)), createHash('sha256').update(data).digest('hex'), `length ${n}`);
  }
});

test('an old id and an event id both make a 32-byte name, and come back', () => {
  const old = '84229aa8-c78b-4e68-8821-cac58a1a97b0', id = 'ab'.repeat(32);
  assert.equal(ref(old).length, 64);
  assert.equal(unref(ref(old)), old);
  assert.equal(unref(ref(id)), id);
  assert.equal(ref('nonsense'), null);
});

const U = 'AAAAAAAAAAAAAAAAAAAAAA';
const full = { id: 'x', parent: '84229aa8-c78b-4e68-8821-cac58a1a97b0', content: 'words\nand "more"', author: U + '/ai', t: 1796780000123,
  revises: 'cd'.repeat(32), saw: ['ab'.repeat(32), '84229aa8-c78b-4e68-8821-cac58a1a97b1'], seen: [], fork: true, quotes: [{ id: 'ab'.repeat(32), text: 'said so' }], folds: ['ef'.repeat(32)], of: 'BBBBBBBBBBBBBBBBBBBBBB' };

test('a node goes to an event and back unchanged, and the id is the hash', async () => {
  const secret = E.newKey(), ev = await E.sign(eventOf(full, E.pubkeyOf(secret)), secret);
  assert.ok(isEvent(ev));
  assert.equal(ev.id, idOf(ev));
  assert.equal(ev.kind, KIND.message);
  assert.equal(await E.verify(ev), 'ok');
  const back = nodeOf(ev, U);
  const { ev: kept, ...rest } = back;
  assert.deepEqual(rest, { ...full, id: ev.id });
  assert.deepEqual(kept, ev);
});

test('marks go and come back too', async () => {
  const secret = E.newKey(), pk = E.pubkeyOf(secret);
  for (const extra of [{ retire: true, since: 'ab'.repeat(32) }, { retire: true }, { reopen: true }, { move: 'ab'.repeat(32), upto: 'cd'.repeat(32), to: 'ef'.repeat(32) }, { vouch: 'CCCCCCCCCCCCCCCCCCCCCC' }]) {
    const node = { id: 'x', parent: 'ab'.repeat(32), content: 'Retired.', author: U, t: 1796780000000, saw: [], ...extra };
    const ev = await E.sign(eventOf(node, pk), secret);
    assert.equal(ev.kind, KIND.mark);
    const { ev: _, ...rest } = nodeOf(ev, U);
    assert.deepEqual(rest, { ...node, id: ev.id });
  }
});

test('a changed word, a changed pointer or another key breaks the event', async () => {
  const secret = E.newKey(), ev = await E.sign(eventOf(full, E.pubkeyOf(secret)), secret);
  assert.equal(await E.verify({ ...ev, content: ev.content + '!' }), 'bad');
  assert.equal(await E.verify({ ...ev, tags: ev.tags.filter(t => t[0] !== 'fork') }), 'bad');
  assert.equal(await E.verify({ ...ev, pubkey: E.pubkeyOf(E.newKey()) }), 'bad');
});

test('a binding ties a Nostr key to the holder of a connection key, and to no one else', async () => {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey), connKey = keyOf(jwk);
  const connSign = bytes => webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, bytes);
  const secret = E.newKey(), ev = await E.bind(secret, connKey, connSign);
  assert.equal(await E.bound(ev, userIdOf), await userIdOf(connKey));
  // someone else's Nostr key cannot borrow the proof
  const thief = E.newKey(), stolen = { ...ev, pubkey: E.pubkeyOf(thief) };
  stolen.id = idOf(stolen);
  await E.sign(stolen, thief);
  assert.equal(await E.bound(stolen, userIdOf), null);
});
