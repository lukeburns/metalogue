import { blankState, copyState, diff } from './state.js';

/**
 * Records a writing session by sampling a surface once per repaint.
 *
 * Sampling rather than listening, because the record is of what the writing
 * looked like, not of what the editor decided to call a change. A frame is also
 * the finest grain anyone can perceive, so anything faster is detail no reader
 * can see.
 *
 * Knows nothing about the DOM. It's handed something with a read() and asks it
 * what changed.
 */
export function createRecorder({ surface, now = () => performance.now() } = {}) {
  let events = [];
  let last = blankState();
  let t0 = 0;
  let raf = 0;
  let recording = false;

  function sample() {
    const cur = surface.read();
    const ev = { t: now() - t0 };
    let moved = false;

    const d = diff(last.v, cur.v);
    if (d) {
      ev.d = d;
      last.v = cur.v;
      moved = true;
    }
    if (cur.s !== last.s || cur.e !== last.e || cur.dir !== last.dir) {
      ev.s = cur.s;
      ev.e = cur.e;
      ev.dir = cur.dir;
      last.s = cur.s;
      last.e = cur.e;
      last.dir = cur.dir;
      moved = true;
    }
    if (cur.top !== last.top || cur.left !== last.left) {
      ev.top = cur.top;
      ev.left = cur.left;
      last.top = cur.top;
      last.left = cur.left;
      moved = true;
    }

    if (moved) events.push(ev);
    return moved;
  }

  function loop() {
    if (!recording) return;
    sample();
    raf = requestAnimationFrame(loop);
  }

  return {
    /**
     * `since`: the clock reading time counts from. Left out, it is now; given,
     * the session is being taken up again and time runs on from the entry's start.
     */
    start({ since } = {}) {
      cancelAnimationFrame(raf);
      events = [];
      // Whatever is on screen when recording starts is frame zero, not an edit
      // that happened at t=0.
      last = copyState(surface.read());
      t0 = since === undefined ? now() : since;
      recording = true;
      raf = requestAnimationFrame(loop);
    },

    /**
     * Take up a session that was put down: `earlier` is what had been recorded,
     * and what is on the surface now is where it had got to. Time runs on from
     * the last thing recorded; the time away is not part of the writing.
     */
    resume(earlier) {
      cancelAnimationFrame(raf);
      events = Array.isArray(earlier) ? earlier.slice() : [];
      last = copyState(surface.read());
      t0 = now() - (events.length ? events[events.length - 1].t : 0);
      recording = true;
      raf = requestAnimationFrame(loop);
    },

    stop() {
      if (!recording) return;
      cancelAnimationFrame(raf);
      recording = false;
      // One last look, then the session ends at the last thing that actually
      // moved. Time spent after the final change isn't deliberation — there's
      // nothing after it to deliberate towards, so replaying it is dead air.
      sample();
    },

    get recording() {
      return recording;
    },
    get length() {
      return events.length;
    },
    get elapsed() {
      return events.length ? events[events.length - 1].t : 0;
    },
    session() {
      return { events: events.slice() };
    },
    reset() {
      cancelAnimationFrame(raf);
      recording = false;
      events = [];
      last = blankState();
    }
  };
}
