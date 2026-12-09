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

// "Before" means "was seen by", not "has an earlier clock".
const reading = list => read(new Map(list.map(n => [n.id, n])), () => 'ok');
const thread = () => { clock = 1000; return [msg('a1', null, A), msg('a2', 'a1', B, { seen: [] }), msg('f1', 'a1', B, { fork: true, seen: [] }), msg('f2', 'f1', B, { seen: [] })]; };

test('an opening undoes the closings its writer had seen, whatever the clocks say', () => {
  const close = { ...msg('r1', 'f2', B, { retire: true, since: 'f1', saw: ['f2', 'a2'] }), t: 9000 };
  const open = { ...msg('o1', 'f2', B, { reopen: true, saw: ['r1'] }), t: 10 }; // a clock far behind
  assert.equal(reading([...thread(), close, open]).shutAt.size, 0);
});

test('a closing its writer had not seen is not undone by an opening, whatever the clocks say', () => {
  const close1 = msg('r1', 'f2', B, { retire: true, since: 'f1', saw: ['f2', 'a2'] });
  const open = { ...msg('o1', 'f2', B, { reopen: true, saw: ['r1'] }), t: 99999 }; // a clock far ahead
  const close2 = msg('r2', 'f2', B, { retire: true, since: 'f1', saw: ['f2', 'a2'] }); // made without sight of the opening
  assert.ok(reading([...thread(), close1, open, close2]).shutAt.has('f2'));
});

test('a version made from another comes after it, whatever the clocks say', () => {
  const v2 = { ...msg('a2v2', 'a1', A, { revises: 'a2' }), t: 5 }, v3 = { ...msg('a2v3', 'a1', B, { revises: 'a2v2' }), t: 1 };
  assert.deepEqual(reading([...thread(), v3, v2]).versions.get('a2').map(n => n.id), ['a2', 'a2v2', 'a2v3']);
});

test('headsOf names what nothing else points back to, and a message that saw them leaves only itself', async () => {
  const { headsOf } = await import('./reading.mjs');
  const nodes = new Map(thread().map(n => [n.id, n]));
  assert.deepEqual(headsOf(nodes).sort(), ['a2', 'f2']);
  nodes.set('n1', msg('n1', 'f2', A, { seen: [], saw: headsOf(nodes) }));
  assert.deepEqual(headsOf(nodes), ['n1']);
});

test('a join names every line that arrives at it, whichever it was written under', () => {
  clock = 1000;
  const base = [msg('a1', null, A), msg('a2', 'a1', B, { seen: [] }), msg('f1', 'a1', B, { fork: true, seen: [] }), msg('f2', 'f1', A, { seen: [] })];
  const under = (p, other) => read(new Map([...base, { ...msg('j', p, A, { joins: [other] }), t: 5000 }, { ...msg('k', 'j', B, { seen: [] }), t: 6000 }].map(n => [n.id, n])), () => 'ok');
  const one = under('a2', 'f2'), two = under('f2', 'a2');
  assert.deepEqual([...one.joins.get('j')].sort(), ['a2', 'f2']);
  assert.deepEqual([...two.joins.get('j')].sort(), ['a2', 'f2']);
  assert.deepEqual(one.joined.get('f2'), ['j']);
  assert.deepEqual(one.joined.get('a2'), ['j']);
  assert.equal(one.lineOf.get('j'), 'j'); // a line of its own
  assert.equal(one.lineOf.get('k'), 'j');
  assert.equal(one.cont.get('a2'), undefined); // the lines that meet end where they ended
});

test('a join that names only its own line, or something below itself, is an ordinary message', () => {
  clock = 1000;
  const x = read(new Map([msg('a1', null, A), msg('j', 'a1', A, { joins: ['a1'] }), msg('j2', 'j', A, { joins: ['k'] }), msg('k', 'j2', B, { seen: [] })].map(n => [n.id, n])), () => 'ok');
  assert.equal(x.joins.size, 0);
});

test('what a message knew of is what it saw, not what carries an earlier clock', async () => {
  const { knowing } = await import('./reading.mjs');
  const n = [
    { id: 'a', parent: null, content: 'a', author: A, t: 100, saw: [] },
    { id: 'a2', parent: null, content: 'a2', author: B, t: 50, revises: 'a', saw: ['a'] }, // a rewrite whose clock is behind
    { id: 'b', parent: 'a', content: 'b', author: A, t: 200, saw: ['a'] }, // written without sight of the rewrite
    { id: 'c', parent: 'a', content: 'c', author: A, t: 300, saw: ['a2', 'b'] },
  ];
  const nodes = new Map(n.map(x => [x.id, x]));
  assert.equal(knowing(nodes, ['b'])(nodes.get('a2')), false);
  assert.equal(knowing(nodes, ['c'])(nodes.get('a2')), true);
  assert.equal(knowing(nodes, ['b', 'a2'])(nodes.get('a2')), true);
});
