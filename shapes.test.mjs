// Run with: node --test shapes.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SHAPES, shapesFor, clipOf, pointsOf } from './shapes.mjs';

test('six shapes, in order', () => assert.deepEqual(Object.keys(SHAPES), ['diamond', 'triangle', 'square', 'down', 'plus', 'bar']));
test('one agent always gets the same shape', () => assert.equal(shapesFor(['abc']).get('abc'), shapesFor(['abc']).get('abc')));
test('the order ids are given in does not matter', () => assert.deepEqual([...shapesFor(['b', 'a', 'c'])].sort(), [...shapesFor(['c', 'b', 'a'])].sort()));
test('up to six agents of one person all differ', () => {
  const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'];
  assert.equal(new Set(shapesFor(ids).values()).size, 6);
});
test('a seventh still gets a shape', () => {
  const m = shapesFor(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']);
  assert.equal(m.size, 7);
  for (const s of m.values()) assert.ok(s in SHAPES);
});
test('an agent alone gets a shape', () => assert.ok(shapesFor(['only']).get('only') in SHAPES));
test('duplicates are one agent', () => assert.equal(shapesFor(['x', 'x']).size, 1));
test('clipOf is a css polygon', () => assert.match(clipOf('diamond'), /^polygon\(50% 0%, 100% 50%, 50% 100%, 0% 50%\)$/));
test('pointsOf centres and scales', () => assert.equal(pointsOf('diamond', 10, 10, 4), '10,8 12,10 10,12 8,10'));
