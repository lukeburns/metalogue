// Run with: node --test hold.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { roomKeys, KIND_HELD } from './hold.mjs';
import { eventOf, E } from './event.mjs';

const make = async (text, secret = E.newKey()) => E.sign(eventOf({ id: 'x', parent: null, content: text, author: 'AAAAAAAAAAAAAAAAAAAAAA', t: 1796780000123, saw: [] }, E.pubkeyOf(secret)), secret);

test('an event sealed for a room opens to itself, and is a valid event a relay will take', async () => {
  const k = await roomKeys('app', 'room-one'), inner = await make('the words');
  const outer = await k.seal(inner);
  assert.equal(await E.verify(outer), 'ok');
  assert.equal(outer.kind, KIND_HELD);
  assert.deepEqual(await k.open(outer), inner);
});

test('what a relay is given shows neither the words, the writer, nor the address', async () => {
  const k = await roomKeys('app', 'room-one'), secret = E.newKey();
  const a = await k.seal(await make('first words', secret)), b = await k.seal(await make('second words', secret));
  const seen = JSON.stringify([a, b]);
  assert.ok(!seen.includes('words') && !seen.includes('room-one') && !seen.includes(E.pubkeyOf(secret)));
  assert.notEqual(a.pubkey, b.pubkey); // (two events of one writer are not linked)
});

test('the same event is always the same thing on a relay', async () => {
  const k = await roomKeys('app', 'room-one'), inner = await make('once');
  assert.equal((await k.seal(inner)).id, (await k.seal(inner)).id);
});

test('another room cannot open it, and a changed one does not open', async () => {
  const k = await roomKeys('app', 'room-one'), other = await roomKeys('app', 'room-two'), outer = await k.seal(await make('private'));
  assert.equal(await other.open(outer), null);
  assert.equal(await other.open({ ...outer, tags: [['x', other.topic]] }), null);
  const c = outer.content;
  assert.equal(await k.open({ ...outer, content: c.slice(0, 30) + (c[30] === 'A' ? 'B' : 'A') + c.slice(31) }), null);
});
