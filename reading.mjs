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

export function read(nodes, proofOf = () => undefined, { rooms = true } = {}) {
  const canonOf = new Map();
  for (const n of nodes.values()) {
    let cur = n;
    const seen = new Set();
    // (A retire or reopen is a mark, not a message: it is never shown, and anything that
    // points at it is taken to point at the message it was written after.)
    for (let back; (back = cur.retire || cur.reopen || cur.vouch || cur.move ? cur.parent : cur.revises) && nodes.has(back) && !seen.has(cur.id);) {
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
    if (n.retire || n.reopen || n.vouch || n.move) { marks.push(n); continue; }
    const c = at(n.id);
    if (!versions.has(c)) versions.set(c, []);
    versions.get(c).push(n);
    if (c !== n.id) continue;
    const p = n.parent === null ? null : at(n.parent);
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(n);
  }
  for (const list of [...versions.values(), ...kids.values()]) list.sort((a, b) => a.t - b.t);
  if (!rooms) return { canonOf, versions, kids };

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
    if (p === null || !nodes.has(p) || n.fork) return true;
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
  for (const n of marks.filter(m => m.move).sort((a, b) => a.t - b.t)) {
    const first = at(n.move), last = at(n.upto ?? n.move), to = at(n.to);
    const list = lines.get(lineOf.get(first));
    if (!list || !nodes.has(to) || lineOf.get(last) !== lineOf.get(first)) continue;
    const i = pos.get(first), j = pos.get(last);
    if (!(i <= j) || !may(n.author, list, stretch(list, i), i + 1)) continue;
    const run = list.slice(i, j + 1), inRun = new Set(run.map(m => m.id));
    // What was written into the run after it was moved belongs to it too: a later message that
    // answers one of the run's goes with the run, not with the thread it was taken from.
    for (const m of list.slice(j + 1)) if (m.t > n.t && inRun.has(par(m))) { run.push(m); inRun.add(m.id); }
    let cyc = false;
    for (let c = to, hops = 0; c && hops < 10000; c = up.get(c) ?? null, hops++) if (inRun.has(c)) { cyc = true; break; }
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
  const closed = new Map(); // line -> { from, note }: where its retired stretch begins
  for (const n of marks.sort((a, b) => a.t - b.t)) {
    const place = at(n.id), list = lines.get(lineOf.get(place));
    if (!list) continue;
    const j = list.findIndex(m => m.id === place), was = closed.get(list);
    if (n.vouch || n.move) continue;
    if (n.retire) {
      const named = n.since === undefined ? -1 : list.findIndex(m => m.id === at(n.since));
      const i = named >= 0 && named <= j ? named : stretch(list, j);
      if (may(n.author, list, i, j + 1)) closed.set(list, { from: i, note: n });
    } else if (was && may(n.author, list, was.from, list.length)) closed.delete(list);
  }
  const notes = new Map(); // first message of a retired stretch -> the mark that closed it
  for (const [list, { from, note }] of closed) { retired.add(list[from].id); notes.set(list[from].id, note); for (const n of list.slice(from)) shutAt.add(n.id); }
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
  const shut = id => { const list = lines.get(lineOf.get(id)), was = list && closed.get(list); return was && shutAt.has(id) ? { mine: who => may(who, list, was.from, list.length), by: list[was.from].author } : null; };
  return { canonOf, versions, kids: vkids, up, cont, lineOf, lines, before, retired, shutAt, startOf, may, notes, gone, aside, vouched, cuts, movedFrom, shut };
}
