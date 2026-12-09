// Holding. A room kept on Nostr relays, so that it is there when none of its people are.
//
// A relay is given nothing it can read. From the room's address comes a key pair: the room's
// own. Each event of the room (a message, a mark, a binding: see event.mjs) is put on a relay
// as a gift wrap addressed to the room (NIP-59, kind 1059): encrypted between the room's key
// and a key made for that one wrap alone (NIP-44), signed by that one-time key, and dated at
// some moment in the two days before. So a relay holding a room sees a key it cannot turn
// back into an address, how many events there are and roughly how large; not the words, not
// who wrote them, not when, not that two events have the same writer. Whoever has the
// address holds the room's key and can read it, exactly as now.
//
// (What is wrapped is the signed event itself. The standard also describes a "seal" between
// the two, which is how an unsigned message is shown to be its writer's; ours are signed.)
//
// Relays are asked to keep gift wraps for the one they are addressed to, and may ask who is
// reading: the room's key answers (NIP-42).
//
// Shared by the page and anything else that keeps a room. How a message was typed (its
// trace) is not sent to relays: it is large, and stays between peers.

import { sha256, isEvent, idOf, bare, E } from './event.mjs';
import { conversationKey, encrypt, decrypt } from './nip44.mjs';

export const KIND_WRAP = 1059, KIND_AUTH = 22242, KIND_DELETE = 5;
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const te = new TextEncoder();
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

// What a room's address gives: its key (the public half is what relays know it by), and the means to seal and open.
// (A private room's key is not in its address: `own` is the secret its people hold.)
export async function roomKeys(appId, room, own = null) {
  const secret = hex(sha256(te.encode(own ? `metalogue/hold-private:${appId}:${room}:${own}` : `metalogue/hold:${appId}:${room}`))), pubkey = E.pubkeyOf(secret);

  // An event of the room, as the gift wrap a relay is given.
  // The key a wrap is signed with is for that wrap alone, and to anyone without the address
  // it is a random key. With the address it can be worked out again, from the random number
  // the wrap's encryption shows: so whoever can read the room can also, later, ask a relay in
  // the wrap's own name to delete it.
  const onceFor = nonce => hex(sha256(cat(te.encode('metalogue/wrap:' + secret), nonce)));
  const seal = async inner => {
    const nonce = crypto.getRandomValues(new Uint8Array(32)), once = onceFor(nonce);
    const outer = { pubkey: E.pubkeyOf(once), created_at: Math.floor(Date.now() / 1000 - Math.random() * 172800), kind: KIND_WRAP, tags: [['p', pubkey]],
      content: encrypt(JSON.stringify(bare(inner)), conversationKey(once, pubkey), nonce) };
    outer.id = idOf(outer);
    return E.sign(outer, once);
  };
  // ...and back: the event inside, or null if this is not of the room. (That it opens at all
  // shows it was sealed by someone with the address; who wrote it is for the event inside to show.)
  const open = async outer => {
    try {
      if (!isEvent(outer) || outer.kind !== KIND_WRAP || !outer.tags.some(t => t[0] === 'p' && t[1] === pubkey) || await E.verify(outer) !== 'ok') return null;
      const inner = JSON.parse(decrypt(outer.content, conversationKey(secret, outer.pubkey)));
      return isEvent(inner) ? bare(inner) : null;
    } catch { return null; }
  };
  // A request to a relay to delete a wrap (NIP-09), made by the wrap's own key. Null if the wrap is not one this address made.
  const unsay = async outer => {
    try {
      const once = onceFor(Uint8Array.from(atob(outer.content.slice(0, 44)), c => c.charCodeAt(0)).slice(1, 33));
      if (E.pubkeyOf(once) !== outer.pubkey) return null;
      const ev = { pubkey: outer.pubkey, created_at: Math.floor(Date.now() / 1000), kind: KIND_DELETE, tags: [['e', outer.id], ['k', String(KIND_WRAP)]], content: '' };
      ev.id = idOf(ev);
      return E.sign(ev, once);
    } catch { return null; }
  };
  // The room's answer to a relay that asks who is reading.
  const auth = async (url, challenge) => {
    const ev = { pubkey, created_at: Math.floor(Date.now() / 1000), kind: KIND_AUTH, tags: [['relay', url], ['challenge', challenge]], content: '' };
    ev.id = idOf(ev);
    return E.sign(ev, secret);
  };
  return { pubkey, seal, open, auth, unsay };
}

// Keep a room on these relays. `onEvents(list)` is given the room's events as they come
// (first what a relay already held, then what others put there). Returns
// { put(events), close() }: `put` gives the relays whatever of these they are not known to have.
export function hold(urls, keys, onEvents, { Socket = globalThis.WebSocket, onState = () => {} } = {}) {
  let closed = false;
  const relays = urls.map(url => {
    const r = { url, ws: null, ready: false, has: new Set(), queue: new Map(), wait: 1000, refused: '', took: 0, wraps: new Map(), counting: null };
    const flush = async () => {
      if (!r.ready || !r.ws || r.ws.readyState !== 1) return;
      for (const [id, inner] of [...r.queue]) {
        r.queue.delete(id);
        if (r.has.has(id)) continue;
        r.has.add(id);
        const outer = await keys.seal(inner);
        r.wraps.set(outer.id, outer);
        try { r.ws.send(JSON.stringify(['EVENT', outer])); } catch { r.has.delete(id); r.queue.set(id, inner); return; }
      }
    };
    r.put = inner => { if (!r.has.has(inner.id)) { r.queue.set(inner.id, inner); flush(); } };
    const connect = () => {
      if (closed) return;
      let ws;
      try { ws = new Socket(url); } catch { return; }
      r.ws = ws;
      r.ready = false;
      let batch = [], timer = null, stored = true;
      const give = () => { timer = null; const list = batch; batch = []; if (list.length && !closed) onEvents(list); };
      const ask = () => ws.send(JSON.stringify(['REQ', 'room', { kinds: [KIND_WRAP], '#p': [keys.pubkey] }]));
      ws.onopen = () => { r.wait = 1000; ask(); };
      ws.onmessage = async msg => {
        let m;
        try { m = JSON.parse(msg.data); } catch { return; }
        if (!Array.isArray(m)) return;
        if (m[0] === 'EVENT' && m[1] === 'count') { if (r.counting && m[2] && typeof m[2].id === 'string') r.counting.ids.add(m[2].id); return; }
        if (m[0] === 'EOSE' && m[1] === 'count') { try { ws.send(JSON.stringify(['CLOSE', 'count'])); } catch {} if (r.counting) { r.counting.done(r.counting.ids.size); r.counting = null; } return; }
        if (m[0] === 'EVENT' && m[1] === 'room') {
          const inner = await keys.open(m[2]);
          if (!inner || closed) return;
          r.wraps.set(m[2].id, { id: m[2].id, pubkey: m[2].pubkey, content: m[2].content.slice(0, 44) });
          r.has.add(inner.id);
          batch.push(inner);
          if (!stored && !timer) timer = setTimeout(give, 40);
        } else if (m[0] === 'AUTH' && typeof m[1] === 'string') {
          // (the relay asks who is reading: the room answers, and asks again for what is held)
          try { ws.send(JSON.stringify(['AUTH', await keys.auth(url, m[1])])); stored = true; ask(); } catch {}
        } else if (m[0] === 'OK' && m[2] === false && typeof m[3] === 'string' && m[3].startsWith('auth-required')) {
          r.has.clear(); // (what I put before answering was not taken: it is put again)
          onState();
        } else if (m[0] === 'OK' && m[2] === true) {
          r.took++;
          r.refused = '';
        } else if ((m[0] === 'OK' && m[2] === false && !String(m[3] || '').startsWith('duplicate')) || m[0] === 'CLOSED') {
          r.refused = String((m[0] === 'OK' ? m[3] : m[2]) || 'refused'); // (the relay will not take, or will not give: said to whoever asks how it is doing)
        } else if (m[0] === 'EOSE' && m[1] === 'room') {
          // (what was being opened when this came is given a moment to finish)
          setTimeout(() => { stored = false; give(); r.ready = true; r.refused = ''; onState(); flush(); }, 60);
        }
      };
      ws.onclose = () => { r.ready = false; onState(); if (!closed) { setTimeout(connect, r.wait); r.wait = Math.min(r.wait * 2, 60_000); } };
      ws.onerror = () => { try { ws.close(); } catch {} };
    };
    // How many of the room's wraps the relay gives out, asked afresh. (null if it does not answer)
    r.count = () => new Promise(done => {
      if (!r.ws || r.ws.readyState !== 1) return done(null);
      r.counting = { ids: new Set(), done };
      setTimeout(() => { if (r.counting && r.counting.done === done) { r.counting = null; done(null); } }, 8000);
      try { r.ws.send(JSON.stringify(['REQ', 'count', { kinds: [KIND_WRAP], '#p': [keys.pubkey] }])); } catch { r.counting = null; done(null); }
    });
    // Ask the relay to delete every wrap of the room it is known to hold, each in its own name; then ask what it still gives out.
    r.forget = async () => {
      if (!r.ws || r.ws.readyState !== 1) return { asked: 0, left: null };
      r.queue.clear();
      let asked = 0;
      for (const outer of [...r.wraps.values()]) {
        const del = await keys.unsay(outer);
        if (!del) continue;
        try { r.ws.send(JSON.stringify(['EVENT', del])); asked++; } catch { break; }
      }
      await new Promise(res => setTimeout(res, 1200));
      const left = await r.count();
      if (left === 0) { r.wraps.clear(); r.has.clear(); }
      return { asked, left };
    };
    connect();
    return r;
  });
  return {
    put: events => { for (const ev of events) if (isEvent(ev)) for (const r of relays) r.put(ev); },
    ready: () => relays.filter(r => r.ready).length,
    count: url => relays.find(r => r.url === url)?.count() ?? Promise.resolve(null),
    forget: url => relays.find(r => r.url === url)?.forget() ?? Promise.resolve({ asked: 0, left: null }),
    state: () => relays.map(r => ({ url: r.url, ready: r.ready, refused: r.refused, took: r.took, has: r.has.size })),
    close: () => { closed = true; for (const r of relays) { try { r.ws && r.ws.close(); } catch {} } },
  };
}
