// Holding. A room kept on Nostr relays, so that it is there when none of its people are.
//
// A relay is given nothing it can read. From the room's address comes a secret; from the
// secret, a key the room's events are encrypted under and a topic a relay can index. Each
// event of the room (a message, a mark, a binding: see event.mjs) is encrypted and put
// inside an outer event that is signed by a key made for that one event alone. So a relay
// holding a room sees a topic it cannot turn back into an address, how many events there
// are, how large, and roughly when; not the words, not who wrote them, not that two events
// have the same writer. Whoever has the address can read the room, exactly as now.
//
// The wrapping is fixed by what is wrapped: the same event always makes the same outer
// event, so two people putting the same message on a relay put one thing there.
//
// (The encryption is AES-256-GCM from the platform's own crypto. Nostr's own scheme for
// this, NIP-44, wants a cipher the browser does not have; it would be a library more.)
//
// Shared by the page and anything else that keeps a room. How a message was typed (its
// trace) is not sent to relays: it is large, and stays between peers.

import { sha256, isEvent, idOf, bare, E } from './event.mjs';

export const KIND_HELD = 4750;
const te = new TextEncoder(), td = new TextDecoder();
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));

// What a room's address gives: the topic relays know it by, and the means to seal and open.
export async function roomKeys(appId, room) {
  const base = sha256(te.encode(`metalogue/hold:${appId}:${room}`));
  const part = (label, ...more) => sha256(cat(base, te.encode(label), ...more));
  const key = await crypto.subtle.importKey('raw', part('key'), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const topic = hex(part('topic'));

  // An event of the room, as the outer event a relay is given.
  const seal = async inner => {
    const plain = te.encode(JSON.stringify(bare(inner))), mark = te.encode(inner.id + inner.sig);
    const iv = part('iv', mark).slice(0, 12), secret = hex(part('wrap', mark));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
    const outer = { pubkey: E.pubkeyOf(secret), created_at: inner.created_at, kind: KIND_HELD, tags: [['x', topic]], content: b64(cat(iv, sealed)) };
    outer.id = idOf(outer);
    return E.sign(outer, secret);
  };
  // ...and back: the event inside, or null if this is not of the room. (That it opens at all
  // shows it was sealed by someone with the address; who wrote it is for the event inside to show.)
  const open = async outer => {
    try {
      if (!isEvent(outer) || outer.kind !== KIND_HELD || !outer.tags.some(t => t[0] === 'x' && t[1] === topic)) return null;
      const raw = unb64(outer.content);
      const inner = JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, key, raw.slice(12))));
      return isEvent(inner) ? bare(inner) : null;
    } catch { return null; }
  };
  return { topic, seal, open };
}

// Keep a room on these relays. `onEvents(list)` is given the room's events as they come
// (first what a relay already held, then what others put there). Returns
// { put(events), close() }: `put` gives the relays whatever of these they are not known to have.
export function hold(urls, keys, onEvents, { Socket = globalThis.WebSocket, onState = () => {} } = {}) {
  let closed = false;
  const relays = urls.map(url => {
    const r = { url, ws: null, ready: false, has: new Set(), queue: new Map(), wait: 1000 };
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
      ws.onopen = () => { r.wait = 1000; ws.send(JSON.stringify(['REQ', 'room', { kinds: [KIND_HELD], '#x': [keys.topic] }])); };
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
        } else if (m[0] === 'EOSE' && m[1] === 'room') {
          // (what was being opened when this came is given a moment to finish)
          setTimeout(() => { stored = false; give(); r.ready = true; onState(); flush(); }, 60);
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
    close: () => { closed = true; for (const r of relays) { try { r.ws && r.ws.close(); } catch {} } },
  };
}
