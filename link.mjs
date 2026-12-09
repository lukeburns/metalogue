// One connection to one room, run as its own process by peer.mjs and ended when the peer
// leaves that room. Trystero does not reliably leave one room and join another inside a
// single process, so each room gets a process that lives exactly as long as the visit.
// Everything crosses to the peer as plain messages:
//   to the peer:   { self } · { state: ns, all } · { action: ns, data, from } · { joined: peerId } · { error }
//   from the peer: { makeState: ns } · { set: ns, value } · { makeAction: ns } · { send: ns, data, target } · { leave }
import { joinRoom, importUserIdentity } from 'trystero';
import { RTCPeerConnection } from 'werift';

console.log = (...args) => console.error(...args); // stdout is not ours to write to

const [appId, roomId] = process.argv.slice(2);
if (!appId || !roomId || !process.send) process.exit(1);
process.on('disconnect', () => process.exit(0)); // the peer has gone; so do I
const tell = m => { try { process.send(m); } catch {} };

// The assistant's own lasting identity, if the peer gave one; otherwise a passing one.
const key = process.env.METALOGUE_IDENTITY;
const identity = key ? await importUserIdentity(key) : 'none';
// (a private room's key, if I hold it: without it the peers of that room cannot be joined)
const password = process.env.METALOGUE_PASSWORD || undefined;
const room = joinRoom({ appId, rtcPolyfill: RTCPeerConnection, identity, ...(password ? { password } : {}) }, roomId);
const states = new Map(), actions = new Map();
room.onPeerJoin(({ peerId }) => tell({ joined: peerId }), { replay: true });
room.onError(err => tell({ error: { code: err.code, message: err.message } }));

process.on('message', async m => {
  try {
    if (m.makeState && !states.has(m.makeState)) {
      const st = room.makeUserState(m.makeState, null);
      states.set(m.makeState, st);
      const all = () => tell({ state: m.makeState, all: st.getAll() });
      st.onChange(all);
      all();
    } else if (m.set) {
      states.get(m.set)?.set(m.value);
      tell({ state: m.set, all: states.get(m.set)?.getAll() ?? {} });
    } else if (m.makeAction && !actions.has(m.makeAction)) {
      const act = room.makeAction(m.makeAction);
      actions.set(m.makeAction, act);
      act.onMessage((data, from) => tell({ action: m.makeAction, data, from: { userId: from?.userId, peerId: from?.peerId } }));
    } else if (m.send) {
      await actions.get(m.send)?.send(m.data, m.target ? { target: m.target } : undefined).catch(() => {});
    } else if (m.leave) {
      await Promise.race([room.leave(), new Promise(r => setTimeout(r, 1500))]).catch(() => {});
      process.exit(0);
    }
  } catch (err) {
    console.error('link:', err.message);
  }
});

const self = await room.getSelf();
tell({ self: { userId: self.userId, peerId: self.peerId } });
