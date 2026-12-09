// Run with: node --test hold.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { roomKeys, KIND_WRAP } from './hold.mjs';
import { eventOf, E } from './event.mjs';

const make = async (text, secret = E.newKey()) => E.sign(eventOf({ id: 'x', parent: null, content: text, author: 'AAAAAAAAAAAAAAAAAAAAAA', t: 1796780000123, saw: [] }, E.pubkeyOf(secret)), secret);

test('an event sealed for a room opens to itself, and is a valid event a relay will take', async () => {
  const k = await roomKeys('app', 'room-one'), inner = await make('the words');
  const outer = await k.seal(inner);
  assert.equal(await E.verify(outer), 'ok');
  assert.equal(outer.kind, KIND_WRAP);
  assert.deepEqual(outer.tags, [['p', k.pubkey]]);
  assert.deepEqual(await k.open(outer), inner);
});

test('what a relay is given shows neither the words, the writer, nor the address', async () => {
  const k = await roomKeys('app', 'room-one'), secret = E.newKey();
  const a = await k.seal(await make('first words', secret)), b = await k.seal(await make('second words', secret));
  const seen = JSON.stringify([a, b]);
  assert.ok(!seen.includes('words') && !seen.includes('room-one') && !seen.includes(E.pubkeyOf(secret)));
  assert.notEqual(a.pubkey, b.pubkey); // (two events of one writer are not linked)
});

test('each wrap is under a key and a time of its own, in the two days before', async () => {
  const k = await roomKeys('app', 'room-one'), inner = await make('once'), a = await k.seal(inner), b = await k.seal(inner), now = Date.now() / 1000;
  assert.notEqual(a.pubkey, b.pubkey);
  assert.notEqual(a.content, b.content);
  for (const w of [a, b]) assert.ok(w.created_at <= now && w.created_at >= now - 172801);
  assert.deepEqual(await k.open(a), await k.open(b));
});

test('the room can answer a relay that asks who is reading', async () => {
  const k = await roomKeys('app', 'room-one'), ev = await k.auth('wss://relay.example', 'abc');
  assert.equal(await E.verify(ev), 'ok');
  assert.equal(ev.pubkey, k.pubkey);
  assert.deepEqual(ev.tags, [['relay', 'wss://relay.example'], ['challenge', 'abc']]);
});

test('another room cannot open it, and a changed one does not open', async () => {
  const k = await roomKeys('app', 'room-one'), other = await roomKeys('app', 'room-two'), outer = await k.seal(await make('private'));
  assert.equal(await other.open(outer), null);
  assert.equal(await other.open({ ...outer, tags: [['p', other.pubkey]] }), null);
  assert.equal(await k.open({ ...outer, content: outer.content.slice(0, 60) + (outer.content[60] === 'A' ? 'B' : 'A') + outer.content.slice(61) }), null);
});

test('whoever has the address can ask, in the name of a wrap itself, for it to be deleted; no one else can', async () => {
  const k = await roomKeys('app', 'room-one'), other = await roomKeys('app', 'room-two'), outer = await k.seal(await make('to be taken back'));
  const del = await k.unsay(outer);
  assert.equal(await E.verify(del), 'ok');
  assert.equal(del.kind, 5);
  assert.equal(del.pubkey, outer.pubkey);
  assert.deepEqual(del.tags[0], ['e', outer.id]);
  assert.equal(await other.unsay(outer), null);
  assert.equal((await k.unsay({ id: outer.id, pubkey: outer.pubkey, content: outer.content.slice(0, 44) })).pubkey, outer.pubkey); // (the start of the content is enough)
});
