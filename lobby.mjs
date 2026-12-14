// The listening half of "follow", run as its own process by peer.mjs.
// It sits in the private room a person's pages announce themselves in, and reports which
// dialogue they opened most recently. It is kept apart from the peer because Trystero does
// not reliably leave and rejoin rooms while the same process holds another room open.
import { joinRoom, importUserIdentity } from 'trystero';
import { RTCPeerConnection } from 'werift';

console.log = (...args) => console.error(...args); // stdout is not ours to write to

const [appId, secret] = process.argv.slice(2);
if (!appId || !secret || !process.send) process.exit(1);
process.on('disconnect', () => process.exit(0)); // the peer has gone; so do I

const key = process.env.METALOGUE_IDENTITY;
const identity = key ? await importUserIdentity(key) : 'none';
const room = joinRoom({ appId, rtcPolyfill: RTCPeerConnection, identity }, `follow:${secret}`);
await room.getSelf();
const open = room.makeUserState('open', null);
// I say that I am here, under my own key: the person's page then knows which key holds their
// follow link, and can vouch for it.
// With it goes the binding of my key of the Nostr kind, if I have one: a private dialogue's key is
// sealed to that key, and the page could otherwise only learn it by meeting me in an open dialogue.
let bind = null;
try { bind = process.env.METALOGUE_BIND ? JSON.parse(process.env.METALOGUE_BIND) : null; } catch {}
open.set({ follower: true, t: Date.now(), ...(bind ? { bind } : {}) });
let last = '', lastNames = '', leftAt = Date.now();
const heed = () => {
  // Each of their open pages says which dialogue it shows; the most recently opened wins.
  const newest = Object.values(open.getAll())
    .filter(v => v && typeof v.link === 'string' && typeof v.t === 'number')
    .sort((a, b) => b.t - a.t)[0];
  if (!newest) return;
  // (what they call their dialogues: names of their own, told to their assistant so the two can speak of them)
  const names = newest.names && typeof newest.names === 'object' ? Object.fromEntries(Object.entries(newest.names).filter(([k, v]) => typeof v === 'string' && k.length <= 64 && v.length <= 80).slice(0, 300)) : null;
  if (names && JSON.stringify(names) !== lastNames) { lastNames = JSON.stringify(names); process.send({ names }); }
  // (a dialogue they have just said is to be without their assistant)
  for (const v of Object.values(open.getAll())) if (v && typeof v.leave === 'string' && typeof v.lt === 'number' && v.lt > leftAt) { leftAt = v.lt; if (last.includes('/' + v.leave)) last = ''; process.send({ leave: v.leave }); }
  if (!newest.link) return;
  if (newest.link === last) {
    // (the same dialogue, said again: if keys come with it they may be new ones, sealed to me since I was first told of it)
    if (Array.isArray(newest.knocks) && newest.knocks.length) process.send({ knocks: newest.knocks.slice(0, 8), again: newest.link });
    return;
  }
  last = newest.link;
  process.send({ link: newest.link, knocks: Array.isArray(newest.knocks) ? newest.knocks.slice(0, 8) : [] }); // (with the keys of a private dialogue, sealed, if it is one)
};
open.onChange(heed);
room.onError(err => console.error('lobby error:', err.code, err.message));
heed();
