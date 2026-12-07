/**
 * The on-disk shape of an entry: one JSON object per line.
 *
 *   header   {"v":1,"id","device","started","tz"}
 *   frames   {"t",  "d"?, "s"?, "e"?, "dir"?, "top"?, "left"?}   (the lab's events, t = ms since started)
 *   presence {"t", "p": {"open": id} | {"close": id}}
 *   end      {"end":true,"t"}
 *
 * Nothing here knows about files or the DOM; it turns text into events and back.
 */
import { blankState, step } from './state.js'

export function encodeHeader ({ id, device, started, tz, origin }) {
  const header = { v: 1, id, device, started, tz }
  if (origin) header.origin = origin // where the entry was written, when not in this diary (e.g. 'bee.rest')
  return JSON.stringify(header)
}

export function encodeEvent (ev) {
  return JSON.stringify(ev)
}

export function encodeEnd (t) {
  return JSON.stringify({ end: true, t })
}

/**
 * Parse a whole entry. A final line that does not parse is a write that was cut
 * short by a crash: it is dropped and reported as `truncated`, and the entry
 * stands at its last complete event.
 */
export function parseEntry (text) {
  const lines = text.split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()

  let header = null
  let ended = false
  let endT = null
  let truncated = false
  const events = []

  for (let i = 0; i < lines.length; i++) {
    let obj
    try {
      obj = JSON.parse(lines[i])
    } catch (err) {
      if (i === lines.length - 1) {
        truncated = true
        continue
      }
      throw new Error(`entry line ${i + 1} is not JSON`)
    }
    if (i === 0 && obj.v !== undefined && obj.t === undefined) {
      header = obj
      continue
    }
    if (obj.end === true) {
      ended = true
      endT = typeof obj.t === 'number' ? obj.t : null
      continue
    }
    events.push(obj)
  }

  return { header, events, ended, endT, truncated }
}

/** A frame is anything the lab player can step: a splice, a selection, or a scroll. */
export function isFrame (ev) {
  return ev.d !== undefined || ev.s !== undefined || ev.top !== undefined
}

export function frames (events) {
  return events.filter(isFrame)
}

export function finalText (events) {
  const state = blankState()
  for (const ev of events) if (isFrame(ev)) step(state, ev)
  return state.v
}

export function stats (events) {
  let keystrokes = 0
  let typed = 0
  let deleted = 0
  let first = Infinity
  let last = -Infinity
  for (const ev of events) {
    if (typeof ev.t === 'number') {
      if (ev.t < first) first = ev.t
      if (ev.t > last) last = ev.t
    }
    if (ev.d) {
      keystrokes++
      deleted += ev.d[1]
      typed += ev.d[2].length
    }
  }
  const durationMs = first === Infinity ? 0 : last - first
  return { durationMs, keystrokes, typed, deleted }
}

export function firstWords (text, n = 6) {
  return text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean).slice(0, n).join(' ')
}
