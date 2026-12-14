// Run with: node --test open.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createText } from './open.mjs';

// Every order the ops can arrive in.
const orders = list => (list.length < 2 ? [list] : list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map(rest => [x, ...rest])));
const made = ops => { const d = createText(); for (const op of ops) d.apply(op); return d; };

test('one writer types and it reads back', () => {
  const d = createText();
  d.insert('A', 0, 'helo');
  d.insert('A', 3, 'l');
  assert.equal(d.text(), 'hello');
});

test('typing again at the same place goes in front of what was typed there before', () => {
  const d = createText();
  d.insert('A', 0, 'X');
  d.insert('A', 1, 'a');
  d.insert('A', 1, 'b');
  assert.equal(d.text(), 'Xba');
});

test('what is cut leaves the text and stays in the record', () => {
  const d = createText();
  d.insert('A', 0, 'hello world');
  d.remove('A', 5, 6);
  assert.equal(d.text(), 'hello');
  assert.equal(d.all().map(c => c.ch).join(''), 'hello world');
  assert.deepEqual(d.all().filter(c => c.cut).map(c => c.ch).join(''), ' world');
  assert.deepEqual(d.all().find(c => c.cut).cut, ['A']);
});

test('every letter remembers whose hand it came from', () => {
  const a = createText(), b = createText();
  const o1 = a.insert('A', 0, 'ac');
  b.apply(o1);
  const o2 = b.insert('B', 1, 'b');
  a.apply(o2);
  assert.equal(a.text(), 'abc');
  assert.deepEqual(a.all().map(c => c.id[0]), ['A', 'B', 'A']);
});

test('two people typing at the same place at once: the same text on every page, neither run broken', () => {
  const base = createText(), a = createText(), b = createText();
  const o0 = base.insert('A', 0, '[]');
  a.apply(o0); b.apply(o0);
  const oa = a.insert('A', 1, 'one');
  const ob = b.insert('B', 1, 'two');
  const texts = new Set(orders([o0, oa, ob]).map(o => made(o).text()));
  assert.equal(texts.size, 1);
  assert.ok(['[onetwo]', '[twoone]'].includes([...texts][0]), [...texts][0]);
});

test('any order of arrival, and arriving twice, ends in the same text', () => {
  const a = createText(), b = createText(), c = createText();
  const ops = [];
  const all = op => { for (const d of [a, b, c]) d.apply(op); ops.push(op); };
  all(a.insert('A', 0, 'the quick fox'));
  // three people edit at once, each from the same text
  const x = a.insert('A', 4, 'very ');
  const y = b.insert('B', 13, ' jumps');
  const z = c.remove('C', 4, 6);
  const w = c.insert('C', 0, '> ');
  ops.push(x, y, z, w);
  const want = made(ops).text();
  assert.equal(want, '> the very fox jumps');
  for (const o of orders(ops)) assert.equal(made(o).text(), want);
  assert.equal(made([...ops, ...ops]).text(), want);
});

test('an edit that names a letter not yet heard of waits for it', () => {
  const a = createText();
  const o1 = a.insert('A', 0, 'ab');
  const o2 = a.insert('A', 2, 'c');
  const o3 = a.remove('A', 0, 1);
  const d = createText();
  d.apply(o3); d.apply(o2);
  assert.equal(d.text(), '');
  assert.equal(d.waiting(), 2);
  d.apply(o1);
  assert.equal(d.text(), 'bc');
  assert.equal(d.waiting(), 0);
});

test('two people cutting the same words is one cut', () => {
  const a = createText(), b = createText();
  const o = a.insert('A', 0, 'abc');
  b.apply(o);
  const xa = a.remove('A', 1, 1), xb = b.remove('B', 1, 1);
  a.apply(xb); b.apply(xa);
  assert.equal(a.text(), 'ac');
  assert.equal(b.text(), 'ac');
});

test('a cut across letters from several hands names each hand\'s run', () => {
  const a = createText();
  a.insert('A', 0, 'ad');
  a.insert('B', 1, 'bc');
  const cuts = a.remove('A', 0, 4);
  assert.equal(a.text(), '');
  assert.equal(cuts.x.length, 3);
});

test('an edit that is not well formed, or reuses a letter\'s name for another letter, is refused', () => {
  const d = createText();
  const o = d.insert('A', 0, 'a');
  assert.equal(d.apply({ w: 'B', i: [null, o.i[1], 'z'] }), true); // another writer, same count: a different letter
  assert.equal(d.apply({ w: 'A', i: [null, o.i[1], 'z'] }), false);
  assert.equal(d.apply({ w: 'A', i: [null, -1, 'z'] }), false);
  assert.equal(d.apply({ w: 'A', i: [null, 5, ''] }), false);
  assert.equal(d.apply({ w: '', i: [null, 9, 'z'] }), false);
  assert.equal(d.apply({ w: 'A' }), false);
  assert.equal(d.apply(null), false);
  assert.equal(d.apply(o), true); // heard twice: nothing changes
  assert.equal(d.text().length, 2);
});

test('where a caret is can be kept as a letter and found again after others write', () => {
  const a = createText();
  a.insert('A', 0, 'hello');
  const at = a.anchor(3); // after "hel"
  a.insert('B', 0, '>> ');
  a.remove('B', 4, 1);
  assert.equal(a.text(), '>> hllo');
  assert.equal(a.indexOf(at), 5);
});

test('many rounds of three people writing and cutting, heard late and out of order, always agree', () => {
  let seed = 7;
  const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 60; round++) {
    const docs = ['A', 'B', 'C'].map(w => ({ w, d: createText(), unheard: [] }));
    const ops = [];
    for (let step = 0; step < 40; step++) {
      const p = docs[rnd(3)], len = p.d.text().length;
      const op = len && rnd(3) === 0 ? p.d.remove(p.w, rnd(len), 1) : p.d.insert(p.w, rnd(len + 1), 'abcdefgh'.slice(rnd(8)));
      ops.push(op);
      for (const q of docs) if (q !== p) q.unheard.push(op);
      // now and then someone catches up on some of what they missed, in no particular order
      const q = docs[rnd(3)];
      for (let k = rnd(q.unheard.length + 1); k > 0; k--) q.d.apply(q.unheard.splice(rnd(q.unheard.length), 1)[0]);
    }
    for (const q of docs) while (q.unheard.length) q.d.apply(q.unheard.splice(rnd(q.unheard.length), 1)[0]);
    const want = docs[0].d.text();
    for (const q of docs) { assert.equal(q.d.text(), want); assert.equal(q.d.waiting(), 0); }
    const late = createText();
    for (const op of [...ops].reverse()) late.apply(op);
    assert.equal(late.text(), want);
    assert.equal(late.all().length, docs[0].d.all().length);
  }
});
