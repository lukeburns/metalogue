// Writing together in one message: the edits several people make to it, kept as they were made.
//
// A text that is written together hangs on a version of a message (its `base`) and begins as
// that version's words. Each writer sends what they do in batches, a few a second while they
// type. A batch is a Nostr event of its own kind, signed by its writer:
//
//   kind 4750, tags [['e', base], ['n', number]], content { t, ops: [{ dt, i | x }, …], c?, s? }
//
// `t` is when the batch began (ms), `dt` each edit's time after that, `c` the letter the
// writer's caret stood after when it ended (0: the start). The edits are open.mjs's, without
// their `w`: the writer is whoever signed. `s` names the sitting: one person with the text open in
// two windows is two hands (key~sitting), each counting its own letters, or their names would collide.
// `f`, on a batch of a text that was forked from another, says which: [the version it left, when (ms)].
// The first one heard is kept as the text's `from`; playing the text can then begin with how the other came to be.
// The edits are open.mjs's still: A page with no key to sign with sends the same thing
// loose, { loose: who, base, n, t, ops, c? }, and it is taken as unsigned.
//
// The batches are the trace: nothing else is recorded. See docs/multiwriter-design.md.

import { createText } from './open.mjs';
import { idOf, isEvent } from './event.mjs';

export const KIND_EDIT = 4750;
export const SEED = '0'; // the writer of the words a text began with: the version it hangs on
const MOST_OPS = 2000, MOST_CHARS = 200_000;

const body = (t, ops, c, s, f) => ({ t, ops, ...(c === undefined ? {} : { c: c ?? 0 }), ...(s ? { s } : {}), ...(f ? { f } : {}) });
// Whose hand it is, without the sitting.
export const holderOf = w => w.replace(/~[a-z0-9]+$/, '');

// A batch of my edits, as an event with its id, ready to be signed.
export function batchOf(pubkey, base, n, ops, { c, s, f, t = Date.now() } = {}) {
  const ev = { pubkey, created_at: Math.floor(t / 1000), kind: KIND_EDIT, tags: [['e', base], ['n', String(n)]], content: JSON.stringify(body(t, ops, c, s, f)) };
  ev.id = idOf(ev);
  return ev;
}
// The same from a page that cannot sign.
export const looseBatch = (who, base, n, ops, { c, s, f, t = Date.now() } = {}) => ({ loose: who, base, n, ...body(t, ops, c, s, f) });

// What a batch says, whoever it came from; null if it is not one. (The signature is checked by whoever took it in.)
export function readBatch(x) {
  try {
    let w, base, n, said, signed = false;
    if (x && x.loose !== undefined) {
      if (typeof x.loose !== 'string' || !x.loose || x.loose.length > 80 || /\s/.test(x.loose)) return null;
      w = 'u:' + x.loose; base = x.base; n = x.n; said = x;
    } else if (isEvent(x) && x.kind === KIND_EDIT) {
      if (x.content.length > MOST_CHARS) return null;
      w = x.pubkey; base = x.tags.find(t => t[0] === 'e')?.[1]; n = Number(x.tags.find(t => t[0] === 'n')?.[1]); said = JSON.parse(x.content); signed = true;
    } else return null;
    if (typeof base !== 'string' || !base || base.length > 64 || !Number.isInteger(n) || n < 0) return null;
    if (!said || !Number.isFinite(said.t) || !Array.isArray(said.ops) || said.ops.length > MOST_OPS) return null;
    if (said.s !== undefined) { if (typeof said.s !== 'string' || !/^[a-z0-9]{1,12}$/.test(said.s)) return null; w += '~' + said.s; }
    const ops = [];
    for (const o of said.ops) {
      if (!o || typeof o !== 'object' || !Number.isFinite(o.dt) || o.dt < 0 || (o.i === undefined) === (o.x === undefined)) return null;
      ops.push(o.i !== undefined ? { w, dt: o.dt, i: o.i } : { w, dt: o.dt, x: o.x });
    }
    const c = said.c === undefined ? undefined : said.c === 0 ? null : said.c;
    if (c && !(Array.isArray(c) && c.length === 2 && typeof c[0] === 'string' && Number.isInteger(c[1]))) return null;
    const f = said.f;
    if (f !== undefined && !(Array.isArray(f) && f.length === 2 && typeof f[0] === 'string' && f[0] && f[0].length <= 64 && f[0] !== base && Number.isFinite(f[1]))) return null;
    return { key: signed ? x.id : w + ' ' + base + ' ' + n, w, base, n, t: said.t, ops, c, signed, ...(f ? { f: [f[0], f[1]] } : {}) };
  } catch { return null; }
}

// One text being written together: the words it began with, and every batch heard since.
export function createSession(base, content) {
  const text = createText();
  if (content) text.apply({ w: SEED, i: [null, 1, content] });
  const had = new Map();    // key -> the batch as it came (to keep, and to hand on)
  const carets = new Map(); // writer -> { c, t }: where each was when last heard
  const hands = new Set();  // writers who have changed something
  let from = null, fromT = Infinity; // what this text was forked from, by the earliest batch that says
  return {
    base, text, carets, hands,
    get from() { return from; },
    // Take a batch. True if it was new and in order.
    add(x) {
      const b = readBatch(x);
      if (!b || b.base !== base || had.has(b.key)) return false;
      for (const op of b.ops) if (!text.apply(op)) return false; // (an edit that is refused spoils its batch; what came before it in the batch stands)
      had.set(b.key, x);
      if (b.f && b.t < fromT) { from = b.f; fromT = b.t; }
      if (b.ops.length) hands.add(b.w);
      const was = carets.get(b.w);
      if (b.c !== undefined && (!was || was.t <= b.t)) carets.set(b.w, { c: b.c, t: b.t });
      return true;
    },
    batches: () => [...had.values()],
    // Every edit heard, in the order it was made: what a replay plays. [{ w, at, i | x }]
    timeline: () => [...had.values()].map(readBatch).flatMap(b => b.ops.map(o => ({ ...o, at: b.t + o.dt }))).sort((a, b) => a.at - b.at),
  };
}

// What changed in a text box: the one stretch that was replaced, given where the caret now is.
// (Typing "a" into "aa" changes it the same way wherever it went in; the caret says where.)
export function spliceOf(was, now, caret = now.length) {
  let s = 0;
  const most = Math.min(was.length, now.length);
  while (s < most && was[was.length - 1 - s] === now[now.length - 1 - s]) s++;
  const after = Math.max(0, now.length - caret);
  if (after < s) s = after;
  let p = 0;
  while (p < most - s && was[p] === now[p]) p++;
  return { at: p, del: was.length - p - s, ins: now.slice(p, now.length - s) };
}

// Make that change in the text as writer w. Returns the edits to send (none if nothing changed).
export function editsOf(text, w, was, now, caret) {
  const { at, del, ins } = spliceOf(was, now, caret);
  const out = [];
  if (del) out.push(text.remove(w, at, del));
  if (ins) out.push(text.insert(w, at, ins));
  return out.map(({ w: _, ...op }) => op);
}
