import { blankState, buildKeyframes, stateAt, step } from './state.js';
import { buildTimeline, createPace } from './timeline.js';

/**
 * Plays a session into a surface.
 *
 * Driven by a clock, not a chain of timers: each frame reads the clock, asks
 * the timeline what watch-time that is, and catches the state up. Pausing is
 * stopping the clock; seeking is moving it. Nothing outside holds a timer, and
 * pause can't lose a race with a pending timeout.
 *
 * Forward playback advances the live state one event at a time. Only backward
 * seeks rebuild, and those start from the nearest keyframe rather than from
 * the beginning.
 */
export function createPlayer({ session, surface, pace, speed = 1, onFrame = () => {} }) {
  const events = session.events;
  const keyframes = buildKeyframes(events);

  let timeline = buildTimeline(events, { pace: pace || createPace() });
  let state = blankState();
  let index = -1;
  let head = 0;
  let playing = false;
  let raf = 0;
  let tick = 0;
  let rate = speed;

  function emit() {
    onFrame({
      playing,
      watch: head,
      watchTotal: timeline.watchTotal,
      writing: timeline.writingAtWatch(head),
      writingTotal: timeline.writingTotal,
      index,
      length: events.length,
      speed: rate
    });
  }

  function paint() {
    surface.write(state);
  }

  function jump(n) {
    index = n;
    state = stateAt(events, keyframes, n);
    paint();
  }

  function advance(to) {
    let moved = false;
    while (index < to) step(state, events[++index]), (moved = true);
    if (moved) paint();
  }

  function loop(now) {
    if (!playing) return;
    head += (now - tick) * rate;
    tick = now;

    if (head >= timeline.watchTotal) {
      head = timeline.watchTotal;
      advance(events.length - 1);
      playing = false;
      emit();
      return;
    }
    advance(timeline.indexAtWatch(head));
    emit();
    raf = requestAnimationFrame(loop);
  }

  const api = {
    play() {
      if (playing || !events.length) return;
      if (head >= timeline.watchTotal) api.seek(0);
      playing = true;
      tick = performance.now();
      raf = requestAnimationFrame(loop);
      emit();
    },

    pause() {
      cancelAnimationFrame(raf);
      playing = false;
      emit();
    },

    toggle() {
      playing ? api.pause() : api.play();
    },

    seek(ms) {
      head = Math.min(Math.max(0, ms), timeline.watchTotal);
      const target = timeline.indexAtWatch(head);
      if (target < index) jump(target);
      else advance(target);
      emit();
    },

    setSpeed(next) {
      rate = next;
      emit();
    },

    /** Re-pace without losing where the reader is in the writing. */
    setPace(nextPace) {
      const writingNow = timeline.writingAtWatch(head);
      timeline = buildTimeline(events, { pace: nextPace });
      let i = 0;
      while (i < events.length - 1 && timeline.writingAt(i) < writingNow) i++;
      head = timeline.watchAt(i);
      emit();
    },

    get timeline() {
      return timeline;
    },
    get state() {
      return state;
    },

    destroy() {
      cancelAnimationFrame(raf);
      playing = false;
    }
  };

  jump(-1);
  emit();
  return api;
}
