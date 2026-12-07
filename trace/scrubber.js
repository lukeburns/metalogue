/**
 * The reader's instrument. Under the date line of a past entry: play or pause
 * at the left, and beside it a thin track, the played portion in the present's
 * colour with a mark at the head. Drag or click the track to seek; arrows step.
 * The writer never sees it on the page they write.
 */
export const STEP_MS = 5000

export function fracFromPointer (clientX, rect) {
  if (!rect.width) return 0
  const f = (clientX - rect.left) / rect.width
  return Math.min(1, Math.max(0, f))
}

export function stepWatch (watch, deltaMs, watchTotal) {
  return Math.min(watchTotal, Math.max(0, watch + deltaMs))
}

export function createScrubber (container, { onSeek, onToggle }) {
  const row = document.createElement('div')
  row.className = 'scrub-row'
  let play = null
  if (onToggle) {
    play = document.createElement('button')
    play.type = 'button'
    play.className = 'scrub-play'
    play.setAttribute('aria-label', 'play')
    const glyph = document.createElement('span')
    glyph.className = 'glyph'
    play.append(glyph)
    // The space bar keeps its meaning afterwards: focus does not stay on the button.
    play.addEventListener('click', (ev) => { ev.preventDefault(); play.blur(); onToggle() })
    row.append(play)
  }
  const el = document.createElement('div')
  el.className = 'scrub'
  el.setAttribute('role', 'slider')
  el.setAttribute('aria-label', 'replay position')
  const played = document.createElement('div')
  played.className = 'scrub-played'
  const head = document.createElement('div')
  head.className = 'scrub-head'
  el.append(played, head)
  row.append(el)
  container.append(row)

  let dragging = false
  const seekTo = (ev) => onSeek(fracFromPointer(ev.clientX, el.getBoundingClientRect()))
  el.addEventListener('pointerdown', (ev) => {
    dragging = true
    el.setPointerCapture(ev.pointerId)
    seekTo(ev)
  })
  el.addEventListener('pointermove', (ev) => { if (dragging) seekTo(ev) })
  const stop = (ev) => { if (dragging) { dragging = false; el.releasePointerCapture(ev.pointerId) } }
  el.addEventListener('pointerup', stop)
  el.addEventListener('pointercancel', stop)

  return {
    el,
    row,
    /** The control shows what pressing it would do: play while paused, pause while playing. */
    setPlaying (on) {
      if (!play) return
      play.classList.toggle('playing', !!on)
      play.setAttribute('aria-label', on ? 'pause' : 'play')
    },
    update (frac) {
      const pct = `${(Math.min(1, Math.max(0, frac)) * 100).toFixed(3)}%`
      played.style.width = pct
      head.style.left = pct
      el.setAttribute('aria-valuenow', String(Math.round(frac * 100)))
    },
    get dragging () { return dragging }
  }
}
