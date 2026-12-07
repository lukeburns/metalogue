/**
 * A writing session is a list of timed events, each recording whatever moved
 * on screen since the last frame: a text splice, a selection, a scroll.
 *
 * State is what the writer was looking at — not just the document. Where they
 * had scrolled to is part of what writing was like.
 */

export function blankState() {
  return { v: '', s: 0, e: 0, dir: 'none', top: 0, left: 0 };
}

export function copyState(x) {
  return { v: x.v, s: x.s, e: x.e, dir: x.dir, top: x.top, left: x.left };
}

/**
 * Minimal splice between two strings, as [pos, deleted, inserted].
 *
 * Any single edit to a text surface — typing, deleting, replacing a selection,
 * pasting — touches one contiguous range, so a common-prefix/common-suffix scan
 * reconstructs the new string exactly. Returns null when nothing changed.
 */
export function diff(o, n) {
  if (o === n) return null;
  const min = Math.min(o.length, n.length);
  let p = 0;
  while (p < min && o.charCodeAt(p) === n.charCodeAt(p)) p++;
  let s = 0;
  while (s < min - p && o.charCodeAt(o.length - 1 - s) === n.charCodeAt(n.length - 1 - s)) s++;
  return [p, o.length - p - s, n.slice(p, n.length - s)];
}

export function applySplice(v, d) {
  return v.slice(0, d[0]) + d[2] + v.slice(d[0] + d[1]);
}

/** Advance `state` in place by one event. */
export function step(state, ev) {
  if (ev.d) state.v = applySplice(state.v, ev.d);
  if (ev.s !== undefined) {
    state.s = ev.s;
    state.e = ev.e;
    state.dir = ev.dir;
  }
  if (ev.top !== undefined) {
    state.top = ev.top;
    state.left = ev.left;
  }
  return state;
}

export const KEYFRAME_EVERY = 200;

/**
 * Periodic full states so seeking doesn't replay from the beginning.
 * `{ i, state }` means: this is the state *before* event i.
 */
export function buildKeyframes(events, every = KEYFRAME_EVERY) {
  const frames = [{ i: 0, state: blankState() }];
  const running = blankState();
  for (let i = 0; i < events.length; i++) {
    step(running, events[i]);
    if ((i + 1) % every === 0) frames.push({ i: i + 1, state: copyState(running) });
  }
  return frames;
}

/** State after events[0..n]. n = -1 is the blank start. O(every), not O(n). */
export function stateAt(events, keyframes, n) {
  let frame = keyframes[0];
  for (let j = keyframes.length - 1; j >= 0; j--) {
    if (keyframes[j].i <= n + 1) {
      frame = keyframes[j];
      break;
    }
  }
  const state = copyState(frame.state);
  for (let j = frame.i; j <= n; j++) step(state, events[j]);
  return state;
}

/** Wall-clock span of the writing itself, in ms. */
export function writingDuration(session) {
  const e = session.events;
  return e.length ? e[e.length - 1].t - e[0].t : 0;
}
