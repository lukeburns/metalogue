// Run with: node --test together.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batchOf, looseBatch, readBatch, createSession, spliceOf, editsOf, holderOf, SEED, KIND_EDIT } from './together.mjs';
import { E } from './event.mjs';

const A = 'a'.repeat(64), B = 'b'.repeat(64), BASE = 'c'.repeat(64);
// A writer at a text box: holds a session, types by changing the box, and sends batches.
function writer(w, seed, loose = false) {
  const s = createSession(BASE, seed);
  let n = 0, t = 1000;
  return {
    s, w,
    type(now, caret) {
      const ops = editsOf(s.text, loose ? 'u:' + w : w, s.text.text(), now, caret).map((op, k) => ({ dt: k, ...op }));
      const opts = { t: (t += 100), c: s.text.anchor(caret ?? now.length) };
      const b = loose ? looseBatch(w, BASE, n++, ops, opts) : { ...batchOf(w, BASE, n++, ops, opts), sig: '0'.repeat(128) }; // (signing is tried on its own below)
      s.add(b); // (my own edits are already in my text; adding records the batch)
      return b;
    },
  };
}

test('what changed in a box is one stretch, placed by the caret', () => {
  assert.deepEqual(spliceOf('hello', 'help', 4), { at: 3, del: 2, ins: 'p' });
  assert.deepEqual(spliceOf('aa', 'aaa', 1), { at: 0, del: 0, ins: 'a' });
  assert.deepEqual(spliceOf('aa', 'aaa', 3), { at: 2, del: 0, ins: 'a' });
  assert.deepEqual(spliceOf('abc', 'abc', 1), { at: 1, del: 0, ins: '' });
  assert.deepEqual(spliceOf('abcabc', 'abc', 3), { at: 3, del: 3, ins: '' });
  assert.deepEqual(spliceOf('', 'x', 1), { at: 0, del: 0, ins: 'x' });
});

test('a text begins as the version it hangs on, and those words are nobody\'s edit', () => {
  const s = createSession(BASE, 'hello');
  assert.equal(s.text.text(), 'hello');
  assert.equal(s.text.all()[0].id[0], SEED);
  assert.equal(s.hands.size, 0);
});

test('two writers from the same words, each hearing the other late: one text, every letter with its hand', () => {
  const a = writer(A, 'the fox'), b = writer(B, 'the fox');
  const a1 = a.type('the quick fox', 10);
  const b1 = b.type('the fox jumps');
  const a2 = a.type('the quick red fox', 14);
  assert.equal(b.s.add(a2), true); assert.equal(b.s.add(a1), true); // out of order
  assert.equal(a.s.add(b1), true);
  assert.equal(a.s.text.text(), 'the quick red fox jumps');
  assert.equal(b.s.text.text(), 'the quick red fox jumps');
  assert.deepEqual([...a.s.hands].sort(), [A, B]);
  assert.equal(a.s.text.all().filter(c => c.id[0] === B).map(c => c.ch).join(''), ' jumps');
  assert.equal(a.s.add(b1), false); // heard twice
  assert.equal(a.s.batches().length, 3);
});

test('a batch is an event: it reads back, and a changed one does not verify', async () => {
  const a = writer(A, '');
  const ev = a.type('hi');
  assert.equal(ev.kind, KIND_EDIT);
  const b = readBatch(ev);
  assert.equal(b.w, A); assert.equal(b.base, BASE); assert.equal(b.n, 0); assert.equal(b.signed, true);
  assert.deepEqual(b.ops[0].i, [null, 1, 'hi']);
  const secret = E.newKey(), mine = batchOf(E.pubkeyOf(secret), BASE, 0, [{ dt: 0, i: [null, 1, 'x'] }]);
  await E.sign(mine, secret);
  assert.equal(await E.verify(mine), 'ok');
  assert.equal(await E.verify({ ...mine, content: mine.content.replace('"x"', '"y"') }), 'bad');
});

test('a page with no key writes loose, and is told apart', () => {
  const a = writer('visitor1', 'ab', true), b = writer(B, 'ab');
  const x = a.type('aXb', 2);
  assert.equal(readBatch(x).signed, false);
  assert.equal(b.s.add(x), true);
  assert.equal(b.s.text.text(), 'aXb');
  assert.equal(b.s.text.all()[1].id[0], 'u:visitor1');
});

test('what is not a batch is not taken', () => {
  const s = createSession(BASE, 'x');
  assert.equal(readBatch(null), null);
  assert.equal(readBatch({ loose: 'a b', base: BASE, n: 0, t: 1, ops: [] }), null);
  assert.equal(readBatch({ loose: 'a', base: BASE, n: 0, t: 1, ops: [{ dt: 0 }] }), null);
  assert.equal(readBatch({ loose: 'a', base: BASE, n: -1, t: 1, ops: [] }), null);
  assert.equal(s.add(looseBatch('a', 'other', 0, [])), false); // another text's
  assert.equal(s.add(looseBatch('a', BASE, 0, [{ dt: 0, i: [null, 1, 'z'] }])), true);
  assert.equal(s.add(looseBatch('a', BASE, 1, [{ dt: 0, i: [null, 1, 'q'] }])), false); // reuses a letter's name
  assert.equal(s.text.text().length, 2);
});

test('carets are kept as letters, the latest heard from each writer', () => {
  const a = writer(A, 'hello'), b = writer(B, 'hello');
  const a1 = a.type('hello!');
  b.s.add(a1);
  b.type('>> hello!', 3);
  assert.equal(b.s.text.indexOf(b.s.carets.get(A).c), 9);
  assert.equal(b.s.text.indexOf(b.s.carets.get(B).c), 3);
});

test('the edits play back in the order they were made', () => {
  const a = writer(A, ''), b = writer(B, '');
  const a1 = a.type('one'); b.type(''); const b1 = b.type('two'); a.s.add(b1); b.s.add(a1); // (b's clock is a beat ahead)
  const line = b.s.timeline();
  assert.deepEqual(line.map(o => o.w), [A, B]);
  assert.ok(line[0].at < line[1].at);
});

test('one person with the text open in two windows is two hands, and both are theirs', () => {
  const s1 = createSession(BASE, 'ab'), s2 = createSession(BASE, 'ab');
  const sig = '0'.repeat(128);
  // each window types at the same moment, counting its own letters from the same number
  const o1 = editsOf(s1.text, A + '~one', 'ab', 'aXb', 2), o2 = editsOf(s2.text, A + '~two', 'ab', 'abY', 3);
  const b1 = { ...batchOf(A, BASE, 0, o1.map(op => ({ dt: 0, ...op })), { s: 'one', t: 5 }), sig }, b2 = { ...batchOf(A, BASE, 0, o2.map(op => ({ dt: 0, ...op })), { s: 'two', t: 5 }), sig };
  assert.equal(readBatch(b1).w, A + '~one');
  for (const s of [s1, s2]) { assert.equal(s.add(b1), true); assert.equal(s.add(b2), true); }
  assert.equal(s1.text.text(), 'aXbY');
  assert.equal(s2.text.text(), 'aXbY');
  assert.deepEqual([...s1.hands].map(holderOf), [A, A]);
  assert.equal(holderOf('u:visitor'), 'u:visitor');
  assert.equal(readBatch({ ...looseBatch('v', BASE, 0, [], { s: 'Bad One' }) }), null);
});

test('a text forked from another says so, and keeps the earliest word on it', () => {
  const s = createSession('b'.repeat(64), 'hello');
  assert.equal(s.from, null);
  assert.ok(s.add(looseBatch('ann', 'b'.repeat(64), 0, [], { t: 2000, f: ['a'.repeat(64), 1500] })));
  assert.deepEqual(s.from, ['a'.repeat(64), 1500]);
  assert.equal(s.hands.size, 0); // (saying where it came from is not writing in it)
  assert.ok(s.add(looseBatch('bob', 'b'.repeat(64), 0, [], { t: 1000, f: ['c'.repeat(64), 900] })));
  assert.deepEqual(s.from, ['c'.repeat(64), 900]);
  assert.equal(readBatch(looseBatch('ann', 'b'.repeat(64), 1, [], { t: 1, f: ['b'.repeat(64), 1] })), null); // (not from itself)
  assert.equal(readBatch(looseBatch('ann', 'b'.repeat(64), 1, [], { t: 1, f: ['a', 'x'] })), null);
});
