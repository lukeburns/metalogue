// The reading. One function from the set of messages a room holds to the tree that is read:
// places and their versions, threads and where each leaves from, what is moved, retired, set
// aside, and who may do what. It is the only place that decides what the stored messages mean,
// and it is shared by the page and the assistant's server so the two cannot disagree.
//
// It depends on nothing but the set (and, for marks whose authority rests on a signature, on
// whether that signature holds): never on the order messages arrived in.
//
//   nodes    Map of id -> message, as held
//   proofOf  id -> 'ok' | 'bad' | 'none' | undefined, the verdict on a message's signature
//   rooms    false reads the tree the old way (no threads), as the page does with rooms off

const AI_SUFFIX = '/ai';

// What a new message or mark records as `saw`: the latest things its writer holds, meaning
// those that nothing else they hold points back to. Following `saw`, `parent` and `revises`
// back from a message reaches everything its writer knew of when they wrote it.
export function headsOf(nodes) {
  const pointed = new Set();
  for (const n of nodes.values()) { if (n.parent) pointed.add(n.parent); if (n.revises) pointed.add(n.revises); for (const s of n.saw || []) pointed.add(s); }
  return [...nodes.values()].filter(n => !pointed.has(n.id)).sort((a, b) => b.t - a.t || (a.id < b.id ? -1 : 1)).slice(0, 256).map(n => n.id);
}

// What was known to the writers of some messages: everything those messages were made knowing
// of, themselves included. Returned as a test of one message. A message from before `saw` was
// recorded is taken to have known whatever carries an earlier clock, as elsewhere.
export function knowing(nodes, ids) {
  const seen = new Set(ids), todo = ids.map(id => nodes.get(id)).filter(Boolean);
  let clock = -Infinity;
  while (todo.length) {
    const m = todo.pop();
    if (m.saw === undefined) clock = Math.max(clock, m.t);
    for (const id of [m.parent, m.revises, ...(m.saw || [])]) if (id && !seen.has(id)) { seen.add(id); const k = nodes.get(id); if (k) todo.push(k); }
  }
  return b => seen.has(b.id) || b.t <= clock;
}

// A mark is a message that is not shown: it says something about the messages around it.
export const isMark = n => !!(n.retire || n.reopen || n.vouch || n.move || n.writers !== undefined);

// Who writes. Nothing here can stop a message being sent, but every message is signed, so who
// may write is a rule of reading: a place says whose hands count, and every reader leaves out
// what other hands wrote there. The rule is itself a signed mark (`writers`: the people who may
// write from here; an empty list opens it again), set at a message by whoever began the branch
// that message is in, where a branch begins at a first message or at a fork. It holds for what
// is written at that message and under it, until another such mark further down says otherwise.
//   - A reply, or a version of a message, from a hand the rule does not name is left out, and so
//     is one whose signature does not hold, since then whose hand it is cannot be known.
//   - A fork is always let in. Begun by someone the rule does not name, it is a place of their
//     own: the rule above does not reach into it, and they may set one there.
// An assistant writes where the person it speaks for may: one under a named person's own key, or
// one a named person vouches for.
// Returns the messages that are read, and for any place the rule in force there.
function admit(all, proofOf) {
  const place = new Map(); // message -> the place it is a version of, or (a mark) was set at
  for (const n of all.values()) {
    let cur = n;
    const seen = new Set();
    for (let back; (back = isMark(cur) ? cur.parent : cur.revises) && all.has(back) && !seen.has(cur.id);) { seen.add(cur.id); cur = all.get(back); }
    place.set(n.id, cur.id);
  }
  const rules = new Map(), vouched = new Map();
  for (const n of all.values()) {
    if (n.vouch && proofOf(n.id) === 'ok') { if (!vouched.has(n.vouch)) vouched.set(n.vouch, new Set()); vouched.get(n.vouch).add(n.author); }
    if (n.writers === undefined || proofOf(n.id) !== 'ok') continue;
    const c = place.get(n.id);
    if (c === n.id) continue; // (set at nothing I hold)
    if (!rules.has(c)) rules.set(c, []);
    rules.get(c).push(n);
  }
  const allows = (st, who) => {
    if (!st.writers) return true;
    const ai = who.endsWith(AI_SUFFIX), base = ai ? who.slice(0, -AI_SUFFIX.length) : who;
    return st.writers.has(base) || (ai && [...(vouched.get(base) || [])].some(w => st.writers.has(w)));
  };
  const OPEN = { owner: null, writers: null };
  const states = new Map();
  // the rule for what is written at a place and under it
  const stateOf = c => {
    if (states.has(c)) return states.get(c);
    const n = all.get(c);
    if (!n) return OPEN;
    // (walked from the top down, without recursion: a thread may be very long)
    const chain = [];
    for (let cur = n; cur && !states.has(cur.id) && !chain.includes(cur); cur = cur.parent === null ? null : all.get(place.get(cur.parent) ?? cur.parent)) chain.push(cur);
    for (let i = chain.length - 1; i >= 0; i--) {
      const m = chain[i], p = m.parent === null ? null : place.get(m.parent) ?? m.parent;
      const above = p === null ? null : states.get(p) ?? OPEN;
      let st = !above || !all.has(p) ? { owner: m.author, writers: null }
        : m.fork ? { owner: m.author, writers: allows(above, m.author) ? above.writers : null }
        : above;
      for (const mark of (rules.get(m.id) || []).sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : 1)))
        if (mark.author === st.owner) st = { owner: st.owner, writers: mark.writers.length ? new Set(mark.writers) : null };
      states.set(m.id, st);
    }
    return states.get(c);
  };
  if (!rules.size) return { nodes: all, ruleAt: id => stateOf(place.get(id) ?? id), allows, out: new Set() }; // (no rule anywhere: all is read, and a place still has someone who began it)
  const out = new Set();
  const sure = n => { const v = proofOf(n.id); return v !== 'bad' && v !== 'none'; };
  const places = [...all.values()].filter(n => place.get(n.id) === n.id && !isMark(n));
  // (a place is judged before what was written under it: by its distance from the top)
  const depthOf = new Map();
  const depth = n => { let d = 0; const path = []; for (let cur = n; cur && !depthOf.has(cur.id) && d < 100000; cur = cur.parent === null ? null : all.get(place.get(cur.parent) ?? cur.parent)) { path.push(cur); d++; } let base = 0; const top = path[path.length - 1], up = top && top.parent !== null ? all.get(place.get(top.parent) ?? top.parent) : null; if (up && depthOf.has(up.id)) base = depthOf.get(up.id) + 1; path.reverse().forEach((m, i) => depthOf.set(m.id, base + i)); return depthOf.get(n.id); };
  places.forEach(depth);
  for (const n of places.sort((a, b) => depthOf.get(a.id) - depthOf.get(b.id))) {
    if (n.parent === null) continue;
    const p = place.get(n.parent) ?? n.parent;
    if (out.has(p)) { if (!n.fork) out.add(n.id); continue; } // (what answers a message left out goes with it; a fork from it stands by itself)
    const st = stateOf(p);
    if (st.writers && !n.fork && !(allows(st, n.author) && sure(n))) out.add(n.id);
  }
  for (const n of all.values()) {
    if (isMark(n) || !n.revises) continue;
    const c = place.get(n.id);
    if (c === n.id) continue;
    const st = stateOf(c);
    if (out.has(c) || (st.writers && !(allows(st, n.author) && sure(n)))) out.add(n.id);
  }
  // (a version made from one that is left out has nothing to stand on)
  for (let again = true; again;) { again = false; for (const n of all.values()) if (n.revises && !out.has(n.id) && out.has(n.revises)) { out.add(n.id); again = true; } }
  if (!out.size) return { nodes: all, ruleAt: id => stateOf(place.get(id) ?? id), allows, out };
  const kept = new Map();
  for (const [id, n] of all) if (!out.has(id)) kept.set(id, n);
  return { nodes: kept, ruleAt: id => stateOf(place.get(id) ?? id), allows, out };
}

export function read(all, proofOf = () => undefined, { rooms = true, hidden = null } = {}) {
  const ruled = admit(all, proofOf), nodes = ruled.nodes;
  // who writes at a message and under it, and whether someone may
  const writers = id => { const st = ruled.ruleAt(id); return { by: st.owner, who: st.writers ? [...st.writers] : null }; };
  const mayWrite = (who, id) => ruled.allows(ruled.ruleAt(id), who);
  const canonOf = new Map();
  for (const n of nodes.values()) {
    let cur = n;
    const seen = new Set();
    // (A retire or reopen is a mark, not a message: it is never shown, and anything that
    // points at it is taken to point at the message it was written after.)
    for (let back; (back = isMark(cur) ? cur.parent : cur.revises) && nodes.has(back) && !seen.has(cur.id);) {
      seen.add(cur.id);
      cur = nodes.get(back);
    }
    canonOf.set(n.id, cur.id);
  }
  const at = id => canonOf.get(id) ?? id;
  const versions = new Map();
  const kids = new Map();
  const marks = [];
  for (const n of nodes.values()) {
    if (isMark(n)) { marks.push(n); continue; }
    const c = at(n.id);
    if (!versions.has(c)) versions.set(c, []);
    versions.get(c).push(n);
    if (c !== n.id) continue;
    const p = n.parent === null ? null : at(n.parent);
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(n);
  }
  for (const list of kids.values()) list.sort((a, b) => a.t - b.t);
  // The versions of a place stand in the order they were made from one another: one made from
  // another comes after it. Only versions made from the same one, by people out of sight of
  // each other, are set in order of their clocks. The last is how the place reads by default.
  const made = new Map();
  const depth = n => { if (made.has(n.id)) return made.get(n.id); made.set(n.id, 0); const from = n.revises && nodes.get(n.revises); const d = from ? depth(from) + 1 : 0; made.set(n.id, d); return d; };
  for (const list of versions.values()) list.sort((a, b) => depth(a) - depth(b) || a.t - b.t || (a.id < b.id ? -1 : 1));
  // Whether the writer of `a` had seen `b`. A message that records what its writer saw is
  // taken at its word, and clocks are not consulted; one from before that was recorded falls
  // back on its clock.
  const pasts = new Map();
  const past = n => {
    if (pasts.has(n.id)) return pasts.get(n.id);
    const seen = new Set(), todo = [n];
    while (todo.length) { const m = todo.pop(); for (const id of [m.parent, m.revises, ...(m.saw || [])]) if (id && !seen.has(id)) { seen.add(id); const k = nodes.get(id); if (k) todo.push(k); } }
    pasts.set(n.id, seen);
    return seen;
  };
  const after = (a, b) => (a.saw !== undefined ? past(a).has(b.id) : a.t > b.t);
  // (marks, set so that one which saw another comes after it; the rest by clock, then by id)
  const inOrder = list => {
    const left = [...list].sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : 1)), out = [];
    while (left.length) { const i = left.findIndex(n => !left.some(m => m !== n && n.saw !== undefined && past(n).has(m.id))); out.push(...left.splice(i < 0 ? 0 : i, 1)); }
    return out;
  };
  if (!rooms) return { canonOf, versions, kids, writers, mayWrite, unread: ruled.out };

  // Rooms. A line is a room: a message written into it stays in it, whoever else wrote at
  // the same moment, and only a message marked `fork` starts another. Underneath, the
  // messages of a line are partially ordered: each names what its writer had last seen
  // (`parent`, and `seen` for the rest), so one written in sight of another comes after it,
  // and two written out of sight of each other are set in order of their clocks.
  // What the rest of the page walks is this reading of the tree: each message stands under
  // the one before it in its line, and a line's first message under the message it left from.
  const places = [...nodes.values()].filter(n => at(n.id) === n.id);
  const par = n => n.parent === null ? null : at(n.parent);
  const starts = n => {
    const p = par(n);
    if (p === null || !nodes.has(p) || n.fork || (n.joins && n.joins.length)) return true; // (a join is a line of its own, begun where others end)
    if (n.seen !== undefined) return false;
    // written before rooms, or by a page without them: the first reply goes on, the rest are lines of their own
    return (kids.get(p) || []).find(k => k.seen === undefined && !k.fork) !== n;
  };
  const lineOf = new Map(); // place -> the first message of its line
  for (const n of places) {
    const chain = [], open = new Set();
    let cur = n;
    while (!lineOf.has(cur.id) && !starts(cur) && !open.has(cur.id)) { open.add(cur.id); chain.push(cur); cur = nodes.get(par(cur)); }
    const first = lineOf.get(cur.id) ?? cur.id;
    lineOf.set(cur.id, first);
    for (const c of chain) lineOf.set(c.id, first);
  }
  const before = n => [par(n), ...(n.seen || []).map(at)].filter(p => p && p !== n.id && nodes.has(p) && lineOf.get(p) === lineOf.get(n.id));
  const lines = new Map(); // first message -> its messages
  for (const n of places) { const f = lineOf.get(n.id); if (!lines.has(f)) lines.set(f, []); lines.get(f).push(n); }
  const when = new Map(), open = new Set();
  const whenOf = n => {
    if (when.has(n.id)) return when.get(n.id);
    if (open.has(n.id)) return n.t;
    open.add(n.id);
    let w = n.t;
    for (const p of before(n)) w = Math.max(w, whenOf(nodes.get(p)) + 0.001);
    open.delete(n.id);
    when.set(n.id, w);
    return w;
  };
  const up = new Map(), cont = new Map(), pos = new Map(), vkids = new Map();
  const upFix = new Map(); // where a line leaves from, when a move has said so
  // (the lines are wired up once, and again after each move of messages from one to another)
  const wire = () => {
  when.clear(); up.clear(); cont.clear(); pos.clear(); vkids.clear();
  for (const [first, list] of lines) {
    list.sort((a, b) => a.t - b.t).forEach(whenOf);
    list.sort((a, b) => (a.id === first ? -1 : b.id === first ? 1 : 0) || when.get(a.id) - when.get(b.id) || a.t - b.t || (a.id < b.id ? -1 : 1));
    list.forEach((n, i) => { pos.set(n.id, i); if (i) { up.set(n.id, list[i - 1].id); cont.set(list[i - 1].id, n.id); } });
  }
  for (const first of lines.keys()) {
    const n = nodes.get(first), p = par(n);
    if (upFix.has(first)) { up.set(first, upFix.get(first)); continue; }
    if (p === null || !nodes.has(p)) { up.set(first, p); continue; }
    // it left from the last message its writer had before them in the line it came out of
    const from = [p, ...(n.seen || []).map(at)].filter(x => nodes.has(x) && lineOf.get(x) === lineOf.get(p));
    up.set(first, from.reduce((a, b) => pos.get(b) > pos.get(a) ? b : a, p));
  }
  for (const n of places) { const u = up.get(n.id) ?? null; if (!vkids.has(u)) vkids.set(u, []); vkids.get(u).push(n); }
  };
  wire();
  // Retiring. A branch, as people see it, is a stretch of a line: from the first message
  // after a fork down to the line's end. Whoever wrote the first message of a stretch may
  // close it with a message marked `retire` (which records, as `since`, where the stretch
  // begins, so a fork made inside it later does not change what was closed), and open it
  // again with one marked `reopen`. Nothing is removed: a retired stretch is set aside at
  // the far right of the map and is no longer written into.
  // (A stretch an assistant began may also be closed or opened by the person it names as
  // the one it is here for. An assistant's message from before it named anyone falls back on
  // anyone who has written in the stretch.)
  // Vouching: a person's signed word that an assistant speaks as theirs. Only a mark whose
  // signature has been checked and holds counts.
  const vouched = new Map(); // an assistant's mark (without the suffix) -> the people who vouch for it
  for (const n of marks) if (n.vouch && proofOf(n.id) === 'ok') { if (!vouched.has(n.vouch)) vouched.set(n.vouch, new Set()); vouched.get(n.vouch).add(n.author); }
  const may = (who, list, i, j) => {
    const by = list[i].author;
    if (by === who) return true;
    if (!by.endsWith(AI_SUFFIX)) return false;
    const base = by.slice(0, -AI_SUFFIX.length);
    if (vouched.has(base)) return vouched.get(base).has(who); // vouched for: its people, and no one else
    return list[i].of !== undefined ? list[i].of === who : list.slice(i, j).some(m => m.author === who);
  };
  const retired = new Set(); // the first message of each retired stretch
  const shutAt = new Set(); // every message in one
  const stretch = (list, j) => { for (let i = j; i > 0; i--) if ((vkids.get(up.get(list[i].id) ?? null) || []).length > 1) return i; return 0; };
  // Moves. A mark may say that a run of messages, from one to another in the same thread,
  // is to be read as a branch leaving from some other message. Nothing is rewritten: every
  // page that holds the mark reads those messages in their new place, and the thread they
  // were taken from closes up, with a dotted line left where they were.
  const cuts = new Map(); // the message a run was taken from after -> the first messages of the runs
  const movedFrom = new Map(); // first message of a moved run -> the message it used to follow
  for (const n of inOrder(marks.filter(m => m.move))) {
    const first = at(n.move), last = at(n.upto ?? n.move), to = at(n.to);
    const list = lines.get(lineOf.get(first));
    if (!list || !nodes.has(to) || lineOf.get(last) !== lineOf.get(first)) continue;
    const i = pos.get(first), j = pos.get(last);
    if (!(i <= j) || !may(n.author, list, stretch(list, i), i + 1)) continue;
    const run = list.slice(i, j + 1), inRun = new Set(run.map(m => m.id));
    // What was written into the run after it was moved belongs to it too: a later message that
    // answers one of the run's goes with the run, not with the thread it was taken from.
    for (const m of list.slice(j + 1)) if (after(m, n) && inRun.has(par(m))) { run.push(m); inRun.add(m.id); }
    let cyc = false;
    // (A place further along the same thread is not beneath the run once the run is lifted out: the thread
    // closes up behind it. So the climb stops at the first message of this thread that is staying.)
    const staying = new Set(list.filter(m => !inRun.has(m.id)).map(m => m.id));
    for (let c = to, hops = 0; c && hops < 10000; c = up.get(c) ?? null, hops++) { if (inRun.has(c)) { cyc = true; break; } if (staying.has(c)) break; }
    if (cyc) continue;
    const prev = i > 0 ? list[i - 1].id : up.get(list[0].id) ?? null, oldFirst = list[0].id;
    { const keep = list.filter(m => !inRun.has(m.id)); list.length = 0; list.push(...keep); }
    if (i === 0) { // the thread's own first message went: what is left is keyed by its new first
      lines.delete(oldFirst);
      if (list.length) { lines.set(list[0].id, list); for (const m of list) lineOf.set(m.id, list[0].id); upFix.set(list[0].id, prev); }
    }
    lines.set(run[0].id, run);
    for (const m of run) lineOf.set(m.id, run[0].id);
    upFix.set(run[0].id, to);
    if (!cuts.has(prev)) cuts.set(prev, []);
    cuts.get(prev).push(run[0].id);
    movedFrom.set(run[0].id, prev);
    wire();
  }
  // Joins. A message may say that several lines arrive at it: the one it was written under and
  // those it names in `joins`. The fact is symmetric: none of them is the main one. The tree the
  // rest is drawn from still hangs it under one of them (the one it was written under); `joins`
  // gives them all, and `joined` gives, for a message, the joins that others' lines and its own
  // arrive at from it. Which of them a reader came by is the reader's own affair.
  const joins = new Map(), joined = new Map();
  for (const n of places) {
    if (!n.joins || !n.joins.length) continue;
    const ends = [...new Set([par(n), ...n.joins.map(at)])].filter(e => e && e !== n.id && nodes.has(e));
    let loop = false; // (nothing may arrive at a join from below it)
    for (const e of ends) for (let c = e, hops = 0; c && hops < 10000; c = up.get(c) ?? null, hops++) if (c === n.id) { loop = true; break; }
    if (ends.length < 2 || loop) continue;
    joins.set(n.id, ends);
    for (const e of ends) { if (!joined.has(e)) joined.set(e, []); joined.get(e).push(n.id); }
  }
  const closed = new Map(); // line -> { from, note }: where its retired stretch begins
  // A thread is closed while some closing of it stands: one made by someone who may, and not
  // seen by an opening from someone who may. So an opening undoes exactly the closings its
  // writer knew of; a closing made elsewhere at the same moment still stands.
  const closings = new Map(), openings = new Map(); // thread -> its marks
  for (const n of inOrder(marks.filter(m => m.retire || m.reopen))) {
    const place = at(n.id), list = lines.get(lineOf.get(place));
    if (!list) continue;
    const j = list.findIndex(m => m.id === place);
    if (j < 0) continue;
    if (n.retire) {
      const named = n.since === undefined ? -1 : list.findIndex(m => m.id === at(n.since));
      const i = named >= 0 && named <= j ? named : stretch(list, j);
      if (may(n.author, list, i, j + 1)) { if (!closings.has(list)) closings.set(list, []); closings.get(list).push({ from: i, note: n }); }
    } else { if (!openings.has(list)) openings.set(list, []); openings.get(list).push(n); }
  }
  for (const [list, shuts] of closings) {
    const stand = shuts.filter(c => !(openings.get(list) || []).some(o => after(o, c.note) && may(o.author, list, c.from, list.length)));
    if (stand.length) closed.set(list, stand.reduce((a, b) => (b.from < a.from ? b : a), stand[stand.length - 1])); // (the widest, and of equals the latest)
  }
  // Hidden. A reader may put a branch aside for themselves alone (`hidden`: the first messages of
  // the stretches they hid). It reads to them as a retired one does, set aside on the map and not
  // written into, and to no one else as anything: nothing is said in the room. It is how a branch
  // whose beginner is gone, and so can never be retired, is still got out of the way.
  for (const id of hidden || []) {
    const place = nodes.has(id) ? at(id) : null, list = place && lines.get(lineOf.get(place));
    const from = list ? list.findIndex(m => m.id === place) : -1, was = list && closed.get(list);
    if (from >= 0 && (!was || from < was.from)) closed.set(list, { from, note: null, hidden: true });
  }
  const notes = new Map(); // first message of a retired stretch -> the mark that closed it
  for (const [list, { from, note }] of closed) { retired.add(list[from].id); if (note) notes.set(list[from].id, note); for (const n of list.slice(from)) shutAt.add(n.id); }
  // What is set aside on the map: every retired message, and with it any message that has
  // nothing left below it but retired branches, so a thread whose every continuation has
  // been retired goes with them and does not stay behind as a stub among the open ones.
  const gone = new Set(shutAt);
  { const order = [], todo = [...(vkids.get(null) || [])], met = new Set();
    while (todo.length) { const n = todo.pop(); if (met.has(n.id)) continue; met.add(n.id); order.push(n); todo.push(...(vkids.get(n.id) || [])); }
    for (let i = order.length - 1; i >= 0; i--) { const k = vkids.get(order[i].id) || []; if (k.length && k.every(c => gone.has(c.id))) gone.add(order[i].id); }
  }
  const aside = new Set(); // the topmost message of each part set aside
  for (const id of gone) if (!gone.has(up.get(id) ?? null)) aside.add(id);
  const startOf = id => { const list = lines.get(lineOf.get(id)); if (!list) return null; return list[stretch(list, list.findIndex(n => n.id === id))].id; };
  for (const [u, list] of vkids) list.sort((a, b) => (aside.has(a.id) ? 1 : 0) - (aside.has(b.id) ? 1 : 0)
    || (cont.get(u) === a.id ? -1 : cont.get(u) === b.id ? 1 : 0) || a.t - b.t);
  // whether a thread is closed at this message, and if so who may open it
  const shut = id => { const list = lines.get(lineOf.get(id)), was = list && closed.get(list); return was && shutAt.has(id) ? (was.hidden ? { mine: () => true, by: null, hidden: true } : { mine: who => may(who, list, was.from, list.length), by: list[was.from].author }) : null; };
  return { canonOf, versions, kids: vkids, up, cont, lineOf, lines, before, retired, shutAt, startOf, may, notes, gone, aside, vouched, cuts, movedFrom, shut, joins, joined, writers, mayWrite, unread: ruled.out };
}
