// The shapes agents are drawn in. A person is a circle; each agent of a person has a shape of
// its own, so two of them can be told apart, and it is the same shape wherever that agent is drawn.
// Each shape is a polygon in a box from 0 to 1.
const T = 1 / 3, U = 2 / 3;
export const SHAPES = {
  diamond: [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
  triangle: [[0.5, 0], [1, 1], [0, 1]],
  square: [[0, 0], [1, 0], [1, 1], [0, 1]],
  down: [[0, 0], [1, 0], [0.5, 1]],
  plus: [[T, 0], [U, 0], [U, T], [1, T], [1, U], [U, U], [U, 1], [T, 1], [T, U], [0, U], [0, T], [T, T]],
  bar: [[0, T], [1, T], [1, U], [0, U]],
};
const NAMES = Object.keys(SHAPES);
// (the same hash the page gives colours by)
const hash = id => { let h = 0; for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

// A shape for each agent of one person. Taken in id order, each has the shape its id hashes
// to, or the next one round that none before it took; once all are taken, a later one repeats.
export function shapesFor(ids) {
  const out = new Map(), taken = new Set();
  for (const id of [...new Set(ids)].sort()) {
    let i = hash(id) % NAMES.length;
    if (taken.size < NAMES.length) while (taken.has(NAMES[i])) i = (i + 1) % NAMES.length;
    taken.add(NAMES[i]);
    out.set(id, NAMES[i]);
  }
  return out;
}

const round = n => Math.round(n * 1000) / 1000;
// For CSS: the shape as a clip-path.
export const clipOf = name => 'polygon(' + (SHAPES[name] || SHAPES.diamond).map(([x, y]) => `${round(x * 100)}% ${round(y * 100)}%`).join(', ') + ')';
// For SVG: the points of the shape, `size` across, centred on (cx, cy).
export const pointsOf = (name, cx, cy, size) => (SHAPES[name] || SHAPES.diamond).map(([x, y]) => `${round(cx + (x - 0.5) * size)},${round(cy + (y - 0.5) * size)}`).join(' ');
