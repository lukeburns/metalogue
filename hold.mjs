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

export const KIND_WRAP = 1059, KIND_AUTH = 22242;
const te = new TextEncoder();
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

// What a room's address gives: its key (the public half is what relays know it by), and the means to seal and open.
export async function roomKeys(appId, room) {
  const secret = hex(sha256(te.encode(`metalogue/hold:${appId}:${room}`))), pubkey = E.pubkeyOf(secret);

  // An event of the room, as the gift wrap a relay is given.
  const seal = async inner => {
    const once = E.newKey();
    const outer = { pubkey: E.pubkeyOf(once), created_at: Math.floor(Date.now() / 1000 - Math.random() * 172800), kind: KIND_WRAP, tags: [['p', pubkey]],
      content: encrypt(JSON.stringify(bare(inner)), conversationKey(once, pubkey)) };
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
  // The room's answer to a relay that asks who is reading.
  const auth = async (url, challenge) => {
    const ev = { pubkey, created_at: Math.floor(Date.now() / 1000), kind: KIND_AUTH, tags: [['relay', url], ['challenge', challenge]], content: '' };
    ev.id = idOf(ev);
    return E.sign(ev, secret);
  };
  return { pubkey, seal, open, auth };
}

// Keep a room on these relays. `onEvents(list)` is given the room's events as they come
// (first what a relay already held, then what others put there). Returns
// { put(events), close() }: `put` gives the relays whatever of these they are not known to have.
export function hold(urls, keys, onEvents, { Socket = globalThis.WebSocket, onState = () => {} } = {}) {
  let closed = false;
  const relays = urls.map(url => {
    const r = { url, ws: null, ready: false, has: new Set(), queue: new Map(), wait: 1000, refused: '', took: 0 };
    const flush = async () => {
      if (!r.ready || !r.ws || r.ws.readyState !== 1) return;
      for (const [id, inner] of [...r.queue]) {
        r.queue.delete(id);
        if (r.has.has(id)) continue;
        r.has.add(id);
        const outer = await keys.seal(inner);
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
        if (m[0] === 'EVENT' && m[1] === 'room') {
          const inner = await keys.open(m[2]);
          if (!inner || closed) return;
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
    connect();
    return r;
  });
  return {
    put: events => { for (const ev of events) if (isEvent(ev)) for (const r of relays) r.put(ev); },
    ready: () => relays.filter(r => r.ready).length,
    state: () => relays.map(r => ({ url: r.url, ready: r.ready, refused: r.refused, took: r.took, has: r.has.size })),
    close: () => { closed = true; for (const r of relays) { try { r.ws && r.ws.close(); } catch {} } },
  };
}
