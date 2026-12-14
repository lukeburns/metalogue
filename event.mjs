// Events. What a room stores, in the shape Nostr gives an event (NIP-01):
//
//   { id, pubkey, created_at, kind, tags, content, sig }
//
// `id` is the SHA-256 of [0, pubkey, created_at, kind, tags, content], so an event's name is
// its content: to name an id is to name exact words and exact pointers, and through them
// everything the event was made knowing of. `sig` is a Schnorr signature over the id by the
// secp256k1 key `pubkey`.
//
// The rest of the code does not read events. It reads the record an event stands for (a
// "node": id, parent, content, author, t, and the fields the reading knows), and this file
// is the one place that turns each into the other. Messages from before events existed are
// nodes with no event behind them; an event points at one of those by its old id, written
// out as 32 bytes (see `ref`).
//
// Shared by the page and the assistant's server. The curve is not in the browser's own
// crypto; it comes from a copy of noble-secp256k1 kept beside this file (vendor/), the same
// library the connection layer uses for its own events.

import { schnorr } from './vendor/noble-secp256k1.js';

export const KIND = { message: 4747, mark: 4748, bind: 4749 };
const AI_SUFFIX = '/ai';
const te = new TextEncoder();
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
const unhex = str => Uint8Array.from(str.match(/../g) || [], h => parseInt(h, 16));
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const unb64 = str => Uint8Array.from(atob(str.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));

// SHA-256, here so that an id can be had at once (the browser's own is only had by waiting,
// and a message is given its id at the moment it is written).
const K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
export function sha256(bytes) {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const len = bytes.length, total = ((len + 9 + 63) >> 6) << 6, data = new Uint8Array(total), view = new DataView(data.buffer), w = new Uint32Array(64);
  data.set(bytes);
  data[len] = 0x80;
  view.setUint32(total - 8, Math.floor(len / 0x20000000));
  view.setUint32(total - 4, (len << 3) >>> 0);
  const rot = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < total; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rot(w[i - 15], 7) ^ rot(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rot(w[i - 2], 17) ^ rot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (k + (rot(e, 6) ^ rot(e, 11) ^ rot(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((rot(a, 2) ^ rot(a, 13) ^ rot(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      k = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += k;
  }
  const out = new Uint8Array(32), ov = new DataView(out.buffer);
  h.forEach((x, i) => ov.setUint32(i * 4, x));
  return out;
}

// How an event names another message: an event by its id; a message from before events by
// its old id (a UUID, 16 bytes) written after 16 zero bytes, which is a valid 32-byte name
// and can be read back.
const OLD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, HEX64 = /^[0-9a-f]{64}$/;
export const ref = id => (HEX64.test(id) ? id : OLD.test(id) ? '0'.repeat(32) + id.replaceAll('-', '') : null);
export const unref = r => (typeof r === 'string' && HEX64.test(r)
  ? (r.startsWith('0'.repeat(32)) ? r.slice(32).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5') : r) : null);

export const serialize = ev => JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content]);
export const idOf = ev => hex(sha256(te.encode(serialize(ev))));
export const isEvent = x => !!x && typeof x === 'object' && typeof x.id === 'string' && HEX64.test(x.id) && typeof x.pubkey === 'string' && HEX64.test(x.pubkey)
  && Number.isInteger(x.created_at) && Number.isInteger(x.kind) && typeof x.content === 'string' && x.content.length <= 100_000 && typeof x.sig === 'string' && /^[0-9a-f]{128}$/.test(x.sig)
  && Array.isArray(x.tags) && x.tags.length <= 600 && x.tags.every(t => Array.isArray(t) && t.length >= 1 && t.length <= 300 && t.every(v => typeof v === 'string' && v.length <= 1000));
// (a copy with exactly the seven fields, whatever else came with it)
export const bare = ev => ({ id: ev.id, pubkey: ev.pubkey, created_at: ev.created_at, kind: ev.kind, tags: ev.tags.map(t => [...t]), content: ev.content, sig: ev.sig });

// A node as an event not yet signed. `pubkey` is its writer's; the id is had at once.
// Returns null if the node points at something that cannot be named.
export function eventOf(node, pubkey) {
  const tags = [], refs = list => list.map(ref);
  let ok = true;
  const add = (...t) => { if (t.includes(null)) ok = false; else tags.push(t); };
  if (node.parent !== null) add('e', ref(node.parent), '', 'reply');
  if (node.revises) add('revises', ref(node.revises));
  if (node.saw !== undefined) add('saw', ...refs(node.saw));
  if (node.seen !== undefined) add('seen', ...refs(node.seen));
  if (node.fork) add('fork');
  for (const q of node.quotes || []) add('quote', ref(q.id), q.text);
  if (node.folds) add('folds', ...refs(node.folds));
  if (node.joins && node.joins.length) add('joins', ...refs(node.joins));
  if (node.author.endsWith(AI_SUFFIX)) add('ai');
  if (node.of !== undefined) add('of', node.of);
  if (node.retire) node.since === undefined ? add('retire') : add('retire', ref(node.since));
  if (node.reopen) add('reopen');
  if (node.move !== undefined) add('move', ref(node.move), ref(node.upto ?? node.move), ref(node.to));
  if (node.vouch !== undefined) add('vouch', node.vouch);
  if (node.writers !== undefined) add('writers', ...node.writers);
  add('ms', String(node.t % 1000)); // (the time to the millisecond; `created_at` is in seconds)
  if (!ok) return null;
  const ev = { pubkey, created_at: Math.floor(node.t / 1000), kind: node.retire || node.reopen || node.move !== undefined || node.vouch !== undefined || node.writers !== undefined ? KIND.mark : KIND.message, tags, content: node.content };
  ev.id = idOf(ev);
  return ev;
}

// The node an event stands for, given who its key belongs to (`author`: the id its writer is
// known by, from a binding). Returns null for an event that is not one of ours or is malformed.
export function nodeOf(ev, author) {
  if (ev.kind !== KIND.message && ev.kind !== KIND.mark) return null;
  const tag = name => ev.tags.find(t => t[0] === name), all = name => ev.tags.filter(t => t[0] === name);
  const ids = t => t.slice(1).map(unref);
  const reply = ev.tags.find(t => t[0] === 'e' && t[3] === 'reply'), ms = Number(tag('ms')?.[1] ?? 0);
  const n = { id: ev.id, parent: reply ? unref(reply[1]) : null, content: ev.content, author: author + (tag('ai') ? AI_SUFFIX : ''), t: ev.created_at * 1000 + (Number.isInteger(ms) && ms >= 0 && ms < 1000 ? ms : 0) };
  const one = (name, key) => { const t = tag(name); if (t) n[key] = unref(t[1]); };
  one('revises', 'revises');
  if (tag('saw')) n.saw = ids(tag('saw'));
  if (tag('seen')) n.seen = ids(tag('seen')).slice(0, 8);
  if (tag('fork')) n.fork = true;
  if (all('quote').length) n.quotes = all('quote').slice(0, 12).map(t => ({ id: unref(t[1]), text: t[2] ?? '' }));
  if (tag('folds')) n.folds = ids(tag('folds')).slice(0, 32);
  if (tag('joins')) n.joins = ids(tag('joins')).slice(0, 8);
  if (tag('of')) n.of = tag('of')[1];
  if (ev.kind === KIND.mark) {
    const r = tag('retire'), m = tag('move'), v = tag('vouch');
    if (r) { n.retire = true; if (r[1] !== undefined) n.since = unref(r[1]); }
    if (tag('reopen')) n.reopen = true;
    if (m) { n.move = unref(m[1]); n.upto = unref(m[2]); n.to = unref(m[3]); }
    if (v) n.vouch = v[1];
    const w = tag('writers');
    if (w) { n.writers = w.slice(1); if (n.writers.length > 32 || n.writers.some(x => typeof x !== 'string' || !x || x.length > 64)) return null; }
    if (!r && !tag('reopen') && !m && !v && !w) return null;
  }
  // (anything that should name a message and does not: the event is not well formed)
  const named = [n.revises, n.since, n.move, n.upto, n.to, ...(n.saw || []), ...(n.seen || []), ...(n.folds || []), ...(n.quotes || []).map(q => q.id), reply ? n.parent : 'x'];
  if (named.some(x => x === null) || (n.saw || []).length > 256) return null;
  for (const k of ['revises', 'since', 'move', 'upto', 'to']) if (n[k] === undefined) delete n[k];
  n.ev = bare(ev);
  return n;
}

// The parts that need the curve. `schnorr` is { getPublicKey, signAsync, verifyAsync } from @noble/secp256k1.
export function withCurve(schnorr) {
  const newKey = () => hex(crypto.getRandomValues(new Uint8Array(32)));
  const pubkeyOf = secret => hex(schnorr.getPublicKey(unhex(secret)));
  const sign = async (ev, secret) => { ev.sig = hex(await schnorr.signAsync(unhex(ev.id), unhex(secret))); return ev; };
  // 'ok' if the id is the hash of the event and the signature over it holds; otherwise 'bad'
  const verify = async ev => {
    try { return isEvent(ev) && idOf(ev) === ev.id && await schnorr.verifyAsync(unhex(ev.sig), unhex(ev.id), unhex(ev.pubkey)) ? 'ok' : 'bad'; } catch { return 'bad'; }
  };

  // A binding: the holder of a connection key (P-256, the key a person is known by in a room)
  // says, under that key, that this Nostr key is theirs; and the Nostr key signs the saying.
  // `connKey` is the public key as "x.y"; `connSign` signs bytes with it.
  const BIND = 'metalogue/bind:';
  const bind = async (secret, connKey, connSign) => {
    const pubkey = pubkeyOf(secret);
    const proof = b64(new Uint8Array(await connSign(te.encode(BIND + pubkey))));
    const ev = { pubkey, created_at: Math.floor(Date.now() / 1000), kind: KIND.bind, tags: [['p256', connKey], ['proof', proof]], content: '' };
    ev.id = idOf(ev);
    return sign(ev, secret);
  };
  // The id (as `userIdOf` gives it) of the person a binding's key belongs to, or null if it does not hold.
  const bound = async (ev, userIdOf) => {
    try {
      if (!isEvent(ev) || ev.kind !== KIND.bind || await verify(ev) !== 'ok') return null;
      const key = ev.tags.find(t => t[0] === 'p256')?.[1], proof = ev.tags.find(t => t[0] === 'proof')?.[1];
      if (typeof key !== 'string' || key.length !== 87 || key[43] !== '.' || typeof proof !== 'string') return null;
      const raw = new Uint8Array(65);
      raw[0] = 4;
      raw.set(unb64(key.slice(0, 43)), 1);
      raw.set(unb64(key.slice(44)), 33);
      const k = await crypto.subtle.importKey('raw', raw, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      if (!await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, unb64(proof), te.encode(BIND + ev.pubkey))) return null;
      return await userIdOf(key);
    } catch { return null; }
  };
  return { newKey, pubkeyOf, sign, verify, bind, bound };
}

export const E = withCurve(schnorr);
