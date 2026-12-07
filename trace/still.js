/**
 * The still: a finished entry's shape, with everything that was ever typed kept
 * in place and what was cut marked dead.
 *
 * A tombstone sequence: every inserted character sits in document order with an
 * alive flag. A splice's position counts alive characters only. Deleting marks
 * the next `del` alive characters dead. Inserting lands after any dead characters
 * at the boundary, so placement is chronological: what was cut first, then what
 * replaced it. In a single replace-splice the cut text therefore precedes its
 * replacement.
 */
import { isFrame } from './record.js'

export function buildStill (events) {
  const chars = [] // { ch, alive }

  for (const ev of events) {
    if (!isFrame(ev) || !ev.d) continue
    const [pos, del, ins] = ev.d

    // Index of the boundary with `pos` alive characters before it.
    let i = 0
    let alive = 0
    while (i < chars.length && alive < pos) {
      if (chars[i].alive) alive++
      i++
    }

    // Mark the next `del` alive characters dead, stepping over dead ones.
    let remaining = del
    let j = i
    while (j < chars.length && remaining > 0) {
      if (chars[j].alive) {
        chars[j].alive = false
        remaining--
      }
      j++
    }

    // Skip dead characters sitting at the boundary, then insert.
    while (j < chars.length && !chars[j].alive) j++
    if (ins.length) {
      // One tombstone per UTF-16 unit, matching the textarea's positions.
      const fresh = Array.from({ length: ins.length }, (_, k) => ({ ch: ins[k], alive: true }))
      chars.splice(j, 0, ...fresh)
    }
  }

  const runs = []
  for (const { ch, alive } of chars) {
    const last = runs[runs.length - 1]
    if (last && last.alive === alive) last.text += ch
    else runs.push({ text: ch, alive })
  }
  return runs
}
