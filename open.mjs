// A text several people can write in at once, in which nothing typed is ever lost.
//
// Every letter has a name: [writer, count]. An edit never says "at position 14", which means
// different things on two pages; it names letters. There are two kinds:
//
//   { w, i: [after, count, text] }   w typed `text` after the letter named `after` (null: at the
//                                    start). Its letters are named [w, count], [w, count + 1], …
//   { w, x: [[writer, count, n], …] }  w cut these runs of letters. They stay, marked as cut.
//
// A writer's count is always higher than any count they had seen in this text, so of two things
// typed at the same place the later comes first, as it does in any editor; two typed there at the
// same moment, each unseen by the other, are ordered by count and then by writer, the same way on
// every page. Edits may arrive in any order and more than once.
//
// Positions are counted in the units a text box counts in (UTF-16), so they can be taken from one.
// Nothing here knows about time, signatures or the page: see docs/multiwriter-design.md.

const MOST_AT_ONCE = 100_000; // letters in one edit
const HIGHEST = 2 ** 40;      // a count beyond this is not believed
const MOST_WAITING = 10_000; // edits kept while the letters they name have not come

const key = id => id[0] + '\n' + id[1];
const isId = id => Array.isArray(id) && id.length === 2 && typeof id[0] === 'string' && !!id[0] && !id[0].includes('\n') && Number.isInteger(id[1]) && id[1] >= 1 && id[1] <= HIGHEST;
// Among letters typed after the same letter: the higher count first, then the later writer.
const before = (a, b) => (a.id[1] !== b.id[1] ? a.id[1] > b.id[1] : a.id[0] > b.id[0]);

export function createText() {
  const root = { id: null, kids: [] };
  const held = new Map(); // name -> letter: { id, ch, cut: null | [writers], kids }
  let waiting = [];       // edits naming letters not yet heard of
  let top = 0;            // the highest count seen
  let order = null;       // every letter in reading order, worked out when asked for

  // Reading order: a letter, then everything typed after it (and after those), then its next sibling.
  function all() {
    if (order) return order;
    order = [];
    const stack = [];
    for (let i = root.kids.length - 1; i >= 0; i--) stack.push(root.kids[i]);
    while (stack.length) {
      const c = stack.pop();
      order.push(c);
      for (let i = c.kids.length - 1; i >= 0; i--) stack.push(c.kids[i]);
    }
    return order;
  }
  const shown = () => all().filter(c => !c.cut);
  const text = () => shown().map(c => c.ch).join('');

  // What an edit is: 'bad' (refused), 'wait' (names a letter not here yet), 'had', or 'new'.
  function weigh(op) {
    if (!op || typeof op !== 'object' || typeof op.w !== 'string' || !op.w || op.w.includes('\n')) return 'bad';
    if (op.i !== undefined) {
      if (op.x !== undefined || !Array.isArray(op.i) || op.i.length !== 3) return 'bad';
      const [after, count, str] = op.i;
      if (after !== null && !isId(after)) return 'bad';
      if (typeof str !== 'string' || !str.length || str.length > MOST_AT_ONCE) return 'bad';
      if (!isId([op.w, count]) || count + str.length - 1 > HIGHEST) return 'bad';
      // Heard before? Then it must be the same letters in the same place, all of them.
      let had = 0;
      for (let k = 0; k < str.length; k++) {
        const c = held.get(key([op.w, count + k]));
        if (!c) continue;
        const under = k ? key([op.w, count + k - 1]) : after && key(after);
        if (c.ch !== str[k] || (c.under || null) !== (under || null)) return 'bad';
        had++;
      }
      if (had) return had === str.length ? 'had' : 'bad';
      if (after && !held.has(key(after))) return 'wait';
      return 'new';
    }
    if (op.x !== undefined) {
      if (!Array.isArray(op.x) || !op.x.length || op.x.length > MOST_AT_ONCE) return 'bad';
      let n = 0, missing = false;
      for (const run of op.x) {
        if (!Array.isArray(run) || run.length !== 3 || !isId([run[0], run[1]]) || !Number.isInteger(run[2]) || run[2] < 1) return 'bad';
        if ((n += run[2]) > MOST_AT_ONCE || run[1] + run[2] - 1 > HIGHEST) return 'bad';
        for (let k = 0; k < run[2] && !missing; k++) if (!held.has(key([run[0], run[1] + k]))) missing = true;
      }
      return missing ? 'wait' : 'new';
    }
    return 'bad';
  }

  function place(op) {
    if (op.i) {
      const [after, count, str] = op.i;
      let parent = after ? held.get(key(after)) : root;
      for (let k = 0; k < str.length; k++) {
        const c = { id: [op.w, count + k], ch: str[k], cut: null, kids: [], under: parent.id ? key(parent.id) : null };
        let at = 0;
        while (at < parent.kids.length && before(parent.kids[at], c)) at++;
        parent.kids.splice(at, 0, c);
        held.set(key(c.id), c);
        parent = c;
      }
      top = Math.max(top, count + str.length - 1);
    } else {
      for (const [w, count, n] of op.x) {
        for (let k = 0; k < n; k++) {
          const c = held.get(key([w, count + k]));
          if (!c.cut) c.cut = [op.w];
          else if (!c.cut.includes(op.w)) c.cut = [...c.cut, op.w].sort();
        }
      }
    }
    order = null;
  }

  // Take an edit from anyone. False only if it is refused; one that must wait is taken and kept.
  function apply(op) {
    const kind = weigh(op);
    if (kind === 'bad') return false;
    if (kind === 'had') return true;
    if (kind === 'wait') { if (waiting.length >= MOST_WAITING) return false; waiting.push(op); return true; }
    place(op);
    // Something new is here: whatever was waiting on it can now be placed, and so on.
    for (let moved = true; moved && waiting.length;) {
      moved = false;
      const still = [];
      for (const w of waiting) {
        const k = weigh(w);
        if (k === 'new') { place(w); moved = true; } else if (k === 'wait') still.push(w);
      }
      waiting = still;
    }
    return true;
  }

  // My own typing, as a text box reports it: at this position, these letters. Returns the edit to send.
  function insert(w, index, str) {
    const s = shown();
    if (!Number.isInteger(index) || index < 0 || index > s.length) throw new RangeError('no such position: ' + index);
    const op = { w, i: [index ? s[index - 1].id : null, top + 1, str] };
    if (!apply(op)) throw new Error('not a well formed edit');
    return op;
  }

  // My own cutting: from this position, this many letters. Returns the edit to send (null for none).
  function remove(w, index, n) {
    const s = shown();
    if (!Number.isInteger(index) || !Number.isInteger(n) || index < 0 || n < 0 || index + n > s.length) throw new RangeError('no such stretch: ' + index + ', ' + n);
    if (!n) return null;
    const runs = [];
    for (const c of s.slice(index, index + n)) {
      const last = runs[runs.length - 1];
      if (last && last[0] === c.id[0] && last[1] + last[2] === c.id[1]) last[2]++;
      else runs.push([c.id[0], c.id[1], 1]);
    }
    const op = { w, x: runs };
    if (!apply(op)) throw new Error('not a well formed edit');
    return op;
  }

  // A caret kept as the letter it stands after (null: the start), and found again later.
  const anchor = index => (index > 0 ? shown()[Math.min(index, shown().length) - 1].id : null);
  function indexOf(id) {
    if (!id || !held.has(key(id))) return 0;
    let n = 0;
    for (const c of all()) {
      if (!c.cut) n++;
      if (c.id[0] === id[0] && c.id[1] === id[1]) return n;
    }
    return n;
  }

  return {
    apply, insert, remove, text, anchor, indexOf,
    // Every letter ever typed, in reading order, cut ones included: { id, ch, cut }.
    all: () => all().map(c => ({ id: c.id, ch: c.ch, cut: c.cut })),
    waiting: () => waiting.length,
    get top() { return top; },
  };
}
