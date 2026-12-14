# Open messages: several writers in one text, trace kept

A design note, before any code. Status: proposal, nothing built.

## What is wanted

What a shared document gives (several people typing in the same text at the same moment) with what this project already keeps for one writer: the trace. Every keystroke, with its time and whose it was, including what was deleted, replayable as a performance.

The smallest place to put it is the message. A joinable reply box, a notebook page and a document-like artifact can each be made of open messages later.

## What exists now, and why it cannot simply be extended

- A node is `{ id, parent, content, author, t, revises?, trace? }`, immutable, signed by one key. Its id is the hash of what was signed.
- A trace is a list of `{ t, d: [position, deleteCount, inserted] }` splices (plus selections). `cleanTrace` keeps a trace only if replaying it ends at `content`.
- A draft in progress is shown to others on the line as plain text, a few times a second (`sendDraftTo`). It is not kept, and nobody else can write into it.
- Revising makes a new node that names the version it was made from. That is multi-writer in turns.

The splice format is the obstacle. A splice says "at position 14". If two people type at once, position 14 means different things on their two pages, so their splices cannot be merged and cannot each be signed separately.

## The proposal

### 1. Characters have names

Inside an open message, every character typed gets an id: `(writer, count)`, where `writer` is the typist's key and `count` is higher than any count that writer had seen in this message when they typed it. An edit never names a position. It names characters:

- insert: `{ w, i: [after, count, text] }` puts `text` after the character named `after` (or at the start). Its characters are named `(w, count)`, `(w, count + 1)`, and so on.
- delete: `{ w, x: [[writer, count, n], …] }` marks runs of characters as cut. They are never removed, which is what the trace wants anyway: cut text stays, at a fifth of the ink.

Two inserts after the same character are ordered by a fixed rule (higher count first, ties by key), so every page arrives at the same text whatever order the edits reach it. This is the standard sequence technique (RGA) that Automerge and Yjs use, without their compression. A message is small, so the plain form is enough, and it is a few hundred lines we can read, with no library.

### 2. Edits travel in signed batches

Each writer sends their own edits in small batches, a few times a second, while typing:

`{ open: <message id>, n: <batch number>, t: <start time>, ops: [{ dt, i | x }, …], sig }`

- A batch is signed by its writer's key and names its own number, so batches cannot be dropped from the middle or reordered without it showing.
- `dt` is milliseconds since the batch began. That is the timing the trace needs.
- Batches are appended to the room like anything else and are kept. The log of batches is the trace, and playing it back in time order is the performance. Whose hand each letter came from is never recorded separately, because it is in the character's name.
- A batch from a key the room does not know is kept or refused by the same rule as a node from that key.

### 3. The message itself

An open message begins as an ordinary node with one new field, `open: true`, and empty `content`. It stands at a place in the tree. Its text at any moment is what its batches produce.

- Opening: starting to type with "open" chosen makes the node at once, instead of on send. Others on the line see it and can step in.
- Writing in someone else's: click into it. No permission step to begin with: the room's existing rule (anyone may revise anything) already covers it, and every letter is signed.
- Replies: allowed beneath it from the start. A reply records the batch numbers its writer had seen from each writer, the way `saw` works for nodes, so "as it stood when this was written" can be rebuilt.
- Closing: any writer may append a closing node, `{ revises: <id>, content: <text then>, closes: [per-writer batch numbers] }`. That is an ordinary signed version, so everything that reads messages today (the map, quotes, links, an assistant's `look`) keeps working by reading the latest closing version, or the live text while it is open. A closed message can be revised like any other, or opened again.

So "when is a message finished" is answered as: never necessarily. Closing is a writer saying "this is a version", and it can happen more than once.

### 4. What a reader sees

- While open: the text with each writer's caret under their own mark, as drafts are drawn now.
- Afterwards: the scrubber plays the merged log. One timeline, several carets.
- The still view (cuts at a fifth of the ink) works unchanged, since cut characters are still in the sequence.
- Whose words: an optional view tinting each run by its writer's colour.

### 5. Limits

- The existing caps carry over in spirit: at most 400,000 characters typed per message and a bound on batches per writer per second, checked on receipt.
- An assistant taking part writes by batches too. A whole-text replacement by an assistant is expressed as delete-run plus insert, so it is visible as such.

## What this does not decide

1. **Does an open message replace the private draft, or sit beside it?** Proposal: beside it. Sending as now stays the default, and "open" is a choice per message.
2. **Rich structure.** Text only. A notebook page is a line of open messages read as one page. No tables, no nested blocks.
3. **Offline writers.** Batches merge whenever they arrive, so it works, but a long offline edit landing in a text others have since reworked may read oddly. Nothing special is done about it.
4. **Storage growth.** A much-edited message keeps every letter ever typed in it. No compaction is planned. That is the point of the trace, but it has a cost.
5. **Privacy of the trace.** "Share how I write" is per person today. In an open message the edits are the content, so turning it off cannot mean "send only the final text". Proposal: a person with it off can read open messages but is asked before writing in one.

## What is built (a first version to try)

It differs from the proposal above in one way, to avoid changing the format of messages: there is no `open: true` node. A text written together hangs on an existing version of a message and begins as that version's words. Any message can be opened this way, and keeping what was written is an ordinary revision of it.

- `open.mjs`: the merging. `together.mjs`: batches (Nostr events of kind 4750, signed by their writer, or loose from a page with no key), sessions, and turning a text box's changes into edits. 20 tests between them.
- In the page: "together" on a message opens it in a box. Others see the text change as it is typed, with a caret in the writer's colour, and "join". "leave" (or Esc) leaves it open. "keep as a version" makes a revision and closes it. "hands" shows whose hand each letter came from and what was cut.
- Batches go between pages over their own channel (`edits`), are handed to whoever arrives, and are kept in the browser beside the tree. They are not given to relays.

- Playback: an open text, or a version kept from one, has the scrubber. It plays the words it began with and then every edit from every hand in the order it was made, with the caret in the colour of whoever made each change. A kept version that was opened again plays both stretches in one run.

- Carets: while you type you see the others' carets over the box; playback shows one caret per hand, each where it last was, in the colour of that person's mark. A message's own trace, if it has one, plays first.
- One person with the text open in two windows is two hands (`key~sitting`), so their letters cannot collide.

- Open by default: "revise" is the shared box. What is typed is in the message at once, for everyone; Enter or Esc steps out, and "keep a version" (Cmd+Enter) marks the message as it stands as a version, a checkpoint that can be gone back to. Someone who has turned off "Share how I write" gets the old private revision instead.
- The assistant's peer (`peer.mjs`) reads a message as its text stands, is told when one near it has been written in, and has a `write` tool to change a stretch in place as one of the hands.

- Revising an earlier version forks: it opens the fork box, and what is written becomes a message of its own beside the original.
- A page: Cmd+Enter where a new dialogue is begun makes a room that is one message, opened straight into the shared box, with the reply box put away. In it Enter is a new line. That a room is a page is remembered by each browser, and its invitation link says so (`?doc`); nothing in the room's own record says it yet.

Not yet: a caret that moves without typing; replies remembering which edits they had seen; compaction or any bound on what is stored.

## Order of work

1. The sequence itself as a module with tests (`open.mjs`): apply edits in any order, same text. Runs in node, touches nothing in the page. **Built**: `open.mjs`, `open.test.mjs` (12 tests, including three writers heard late and out of order).
2. Batches: signing, checking, keeping, sending. Still no interface.
3. One open message in the page, two writers, carets. Close to a version.
4. Playback of the merged log in the scrubber.
5. Replies that remember what they saw. The peer (`peer.mjs`) reading and writing open messages.

Step 1 is safe to build and throw away. Steps 2 and 3 change what is stored and sent, so they are where to stop and look.

### A fork plays from what it left (pages)

A page forked from inside its edit box says where it came from: the first batch of the new text carries `f: [the version it left, when]`, and a session keeps the earliest such word as its `from`. No node field was added. Playing the fork lays the source's own history, up to that moment, before the fork's; the play line has a tick at the join, and playing begins at the tick. It follows the link through forks of forks (to a depth of 12).

In a page every way of forking is the one act (`forkFrom`): the fork button in the box, the fork button under the page as it is read, and edit on an earlier version. A fork from an earlier version leaves from that version as it stood (`f` with time 0): what was written after it is not part of its past. Playing also reaches back through every checkpoint, not only the last.

Not covered: forks made before this, and pages begun from typed words (the empty place beside a page, or an assistant's `beside`), which have no past to play. `f` is taken on trust from whoever sends it first; it only affects what is played. After a play-through to the end, pressing play again starts from the very beginning, not the tick.

## Who writes

Reading is a secret (the room's key); writing is a rule of reading. Nothing stops a message being
sent, but every message is signed, so a place can say whose hands count and every reader's page
leaves out the rest. The rule lives in `reading.mjs` (`admit`), shared by the page and the peer.

- The rule is a mark, `writers: [ids]` (empty opens the place again), signed, set at a message.
- It may be set by whoever began the branch the message is in. A branch begins at a first message
  or at a fork.
- It holds for what is written at that message and under it (replies, versions, and edits made in
  place), until a later mark further down says otherwise. "From here" is a place in the tree, not
  a time.
- A reply or version from another hand is not read, nor one whose signature does not hold. What
  answers a message that is left out goes with it.
- A fork is always let in. Begun by someone the rule does not name, it is their own place: the
  rule above does not reach into it, and they may set one of their own.
- An assistant writes where its person may: one under a named person's key, or one they vouch for.
- Edits in place (kind 4750 batches) from a hand the rule does not name are not applied.

In the page: "Written by" in the dialogue's panel (Anyone who can read / Only me). Chosen before
the first message it is said straight after it; chosen later it is set where I stand, so it holds
from there on. Where I am not among the writers, the reply box gives way to a line saying so, and
a message offers fork and not revise.

Known gaps: a reply that names an earlier message as its parent, with an early clock, can be read
as written before a rule set later in the same line (the rule at a first message has no such
gap). The peer does not yet refuse to write where it would not be read. Naming people other than
myself has no interface yet.
