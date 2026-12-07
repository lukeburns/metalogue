/**
 * The timeline reconciles the three quantities playback needs and that are
 * otherwise unrelated: position (which event), writing-time (what it cost the
 * writer), and watch-time (how long the reader spends).
 *
 * Playback is a rendition, not a reproduction — idle is compressed. But pauses
 * stay ordered relative to each other, so a long deliberation still reads as
 * longer than a short one.
 */

export const DEFAULT_PACE = { knee: 400, alpha: 0.3 };

/**
 * Gap in writing-time -> gap in watch-time.
 *
 * Below the knee, gaps pass through untouched: the texture of typing is the
 * thing being shown, so it must not be distorted. Above the knee, a power curve
 * compresses hard while staying monotonic — 20s becomes ~1.3s, 5min ~2.9s,
 * 30min ~5.0s. Different from each other, and all watchable.
 *
 * alpha of 1 is no compression at all: real time.
 */
export function createPace({ knee, alpha } = DEFAULT_PACE) {
  const k = knee ?? DEFAULT_PACE.knee;
  const a = alpha ?? DEFAULT_PACE.alpha;
  return (gap) => {
    if (!(gap > 0)) return 0;
    if (a >= 1 || gap <= k) return gap;
    return k * Math.pow(gap / k, a);
  };
}

export function buildTimeline(events, { pace = createPace() } = {}) {
  const n = events.length;
  const watch = new Float64Array(n);
  const writing = new Float64Array(n);
  const rendered = new Float64Array(n);

  const t0 = n ? events[0].t : 0;
  for (let i = 0; i < n; i++) {
    const gap = i === 0 ? 0 : events[i].t - events[i - 1].t;
    rendered[i] = pace(gap);
    watch[i] = i === 0 ? 0 : watch[i - 1] + rendered[i];
    writing[i] = events[i].t - t0;
  }

  const watchTotal = n ? watch[n - 1] : 0;
  const writingTotal = n ? writing[n - 1] : 0;

  /** Last event index whose watch-time has arrived. -1 before the first. */
  function indexAtWatch(ms) {
    if (!n || ms < 0) return -1;
    let lo = 0;
    let hi = n - 1;
    if (ms >= watch[hi]) return hi;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (watch[mid] <= ms) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /**
   * Writing-time to report at a given watch-time, interpolated within the
   * segment. During a compressed pause the readout races ahead — which is the
   * point: it shows the reader that time passed here.
   */
  function writingAtWatch(ms) {
    if (!n) return 0;
    const i = indexAtWatch(ms);
    if (i < 0) return 0;
    if (i >= n - 1) return writingTotal;
    const span = watch[i + 1] - watch[i];
    if (span <= 0) return writing[i];
    const frac = Math.min(1, Math.max(0, (ms - watch[i]) / span));
    return writing[i] + (writing[i + 1] - writing[i]) * frac;
  }

  return {
    events,
    watchTotal,
    writingTotal,
    indexAtWatch,
    writingAtWatch,
    watchAt: (i) => (i >= 0 && i < n ? watch[i] : 0),
    writingAt: (i) => (i >= 0 && i < n ? writing[i] : 0),
    renderedAt: (i) => (i >= 0 && i < n ? rendered[i] : 0),
    rawGapAt: (i) => (i > 0 && i < n ? events[i].t - events[i - 1].t : 0),
    length: n
  };
}
