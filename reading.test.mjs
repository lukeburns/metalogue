// Laws the reading is held to. Run with: node --test reading.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { read } from './reading.mjs';

const A = 'AAAAAAAAAAAAAAAAAAAAAA', B = 'BBBBBBBBBBBBBBBBBBBBBB';
let clock = 1000;
const msg = (id, parent, author, extra = {}) => ({ id, parent, content: id, author, t: clock++, ...extra });
// one thread of four, a fork of two leaving from its second message, a rewrite, a retire, a move
const sample = () => {
  clock = 1000;
  return [
    msg('a1', null, A), msg('a2', 'a1', B, { seen: [] }), msg('a3', 'a2', A, { seen: [] }), msg('a4', 'a3', B, { seen: [] }),
    msg('f1', 'a2', B, { fork: true, seen: [] }), msg('f2', 'f1', A, { seen: [] }),
    msg('a3v2', 'a2', B, { revises: 'a3' }),
    msg('r1', 'f2', B, { retire: true, since: 'f1' }),
    msg('m1', 'a4', A, { move: 'a3', upto: 'a4', to: 'f1' }),
  ];
};
const shape = nodes => {
  const x = read(new Map(nodes.map(n => [n.id, n])), () => 'ok');
  return JSON.stringify({
    up: [...x.up].sort(), lines: [...x.lines].map(([k, l]) => [k, l.map(n => n.id)]).sort(),
    versions: [...x.versions].map(([k, l]) => [k, l.map(n => n.id)]).sort(), shut: [...x.shutAt].sort(), gone: [...x.gone].sort(),
  });
};
const shuffled = (list, seed) => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { seed = (seed * 1103515245 + 12345) >>> 0; const j = seed % (i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };

test('the reading depends only on the set, not on the order messages arrived in', () => {
  const want = shape(sample());
  for (let seed = 1; seed <= 50; seed++) assert.equal(shape(shuffled(sample(), seed)), want);
});

test('a rewrite is another version of the same place, and marks are not places', () => {
  const x = read(new Map(sample().map(n => [n.id, n])), () => 'ok');
  assert.deepEqual(x.versions.get('a3').map(n => n.id), ['a3', 'a3v2']);
  assert.equal(x.canonOf.get('a3v2'), 'a3');
  for (const id of ['r1', 'm1']) assert.equal(x.versions.has(id), false);
});

test('a branch is closed only by someone who may, and then takes nothing more', () => {
  const x = read(new Map(sample().map(n => [n.id, n])), () => 'ok');
  assert.ok(x.shutAt.has('f1') && x.shutAt.has('f2'));
  assert.equal(x.shut('f2').mine(B), true); // B began it
  assert.equal(x.shut('f2').mine(A), false);
  // the same mark from someone who did not begin the branch does nothing
  const other = sample().map(n => (n.id === 'r1' ? { ...n, author: A } : n));
  assert.equal(read(new Map(other.map(n => [n.id, n])), () => 'ok').shutAt.size, 0);
});

test('adding a message never removes one: every message held is still read somewhere', () => {
  const all = sample();
  for (let k = 1; k <= all.length; k++) {
    const x = read(new Map(all.slice(0, k).map(n => [n.id, n])), () => 'ok');
    for (const n of all.slice(0, k)) assert.ok(x.canonOf.has(n.id));
  }
});
