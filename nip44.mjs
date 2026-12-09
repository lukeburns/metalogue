// NIP-44 version 2: the encryption Nostr specifies between two keys. From my secret key and
// your public key comes a key only the two of us can work out; under it, each message is
// padded (so its length says little), encrypted with ChaCha20 and authenticated with HMAC-SHA256.
// Written from the specification and held to its published test vectors (nip44.test.mjs).

import { sha256 } from './event.mjs';
import { getSharedSecret } from './vendor/noble-secp256k1.js';

const te = new TextEncoder(), td = new TextDecoder('utf-8', { fatal: true });
const unhex = str => Uint8Array.from(str.match(/../g) || [], h => parseInt(h, 16));
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const b64 = bytes => { let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = str => Uint8Array.from(atob(str), c => c.charCodeAt(0));

export function hmac(key, data) {
  const k = new Uint8Array(64);
  k.set(key.length > 64 ? sha256(key) : key);
  return sha256(cat(k.map(b => b ^ 0x5c), sha256(cat(k.map(b => b ^ 0x36), data))));
}
const hkdfExpand = (prk, info, length) => {
  const out = [];
  let prev = new Uint8Array(0);
  for (let i = 1; out.length * 32 < length; i++) { prev = hmac(prk, cat(prev, info, Uint8Array.of(i))); out.push(prev); }
  return cat(...out).slice(0, length);
};

// ChaCha20 (RFC 8439), counter starting at 0.
export function chacha20(key, nonce, data) {
  const kv = new DataView(key.buffer, key.byteOffset, 32), nv = new DataView(nonce.buffer, nonce.byteOffset, 12);
  const init = new Uint32Array(16);
  init.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
  for (let i = 0; i < 8; i++) init[4 + i] = kv.getUint32(i * 4, true);
  for (let i = 0; i < 3; i++) init[13 + i] = nv.getUint32(i * 4, true);
  const out = new Uint8Array(data.length), x = new Uint32Array(16), block = new Uint8Array(64), bv = new DataView(block.buffer);
  const rotl = (v, n) => (v << n) | (v >>> (32 - n));
  const qr = (a, b, c, d) => {
    x[a] += x[b]; x[d] = rotl(x[d] ^ x[a], 16);
    x[c] += x[d]; x[b] = rotl(x[b] ^ x[c], 12);
    x[a] += x[b]; x[d] = rotl(x[d] ^ x[a], 8);
    x[c] += x[d]; x[b] = rotl(x[b] ^ x[c], 7);
  };
  for (let o = 0, counter = 0; o < data.length; o += 64, counter++) {
    init[12] = counter;
    x.set(init);
    for (let r = 0; r < 10; r++) { qr(0, 4, 8, 12); qr(1, 5, 9, 13); qr(2, 6, 10, 14); qr(3, 7, 11, 15); qr(0, 5, 10, 15); qr(1, 6, 11, 12); qr(2, 7, 8, 13); qr(3, 4, 9, 14); }
    for (let i = 0; i < 16; i++) bv.setUint32(i * 4, (x[i] + init[i]) >>> 0, true);
    for (let i = 0; i < 64 && o + i < data.length; i++) out[o + i] = data[o + i] ^ block[i];
  }
  return out;
}

export function paddedLength(len) {
  if (len <= 32) return 32;
  const next = 2 ** (Math.floor(Math.log2(len - 1)) + 1), chunk = next <= 256 ? 32 : next / 8;
  return chunk * (Math.floor((len - 1) / chunk) + 1);
}
const pad = text => {
  const plain = te.encode(text), n = plain.length;
  if (n < 1 || n > 0xffffffff) throw new Error('invalid plaintext length');
  const prefix = n >= 65536 ? Uint8Array.of(0, 0, n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255) : Uint8Array.of(n >>> 8, n & 255);
  const out = new Uint8Array(prefix.length + paddedLength(n));
  out.set(prefix);
  out.set(plain, prefix.length);
  return out;
};
const unpad = padded => {
  const v = new DataView(padded.buffer, padded.byteOffset, padded.length), first = v.getUint16(0);
  const n = first === 0 ? v.getUint32(2) : first, at = first === 0 ? 6 : 2;
  if ((first === 0 && n < 65536) || n === 0 || padded.length !== at + paddedLength(n)) throw new Error('invalid padding');
  return td.decode(padded.subarray(at, at + n));
};

// The key between a secret key and a public key (both hex, the public key x-only as Nostr writes it).
export function conversationKey(secret, pubkey) {
  const shared = getSharedSecret(unhex(secret), unhex('02' + pubkey)).slice(1, 33);
  return hmac(te.encode('nip44-v2'), shared); // (HKDF-extract)
}
export const messageKeys = (conv, nonce) => {
  if (conv.length !== 32 || nonce.length !== 32) throw new Error('invalid key or nonce length');
  const k = hkdfExpand(conv, nonce, 76);
  return [k.slice(0, 32), k.slice(32, 44), k.slice(44, 76)];
};
export function encrypt(text, conv, nonce = crypto.getRandomValues(new Uint8Array(32))) {
  const [ck, cn, hk] = messageKeys(conv, nonce), sealed = chacha20(ck, cn, pad(text));
  return b64(cat(Uint8Array.of(2), nonce, sealed, hmac(hk, cat(nonce, sealed))));
}
export function decrypt(payload, conv) {
  if (typeof payload !== 'string' || !payload.length || payload[0] === '#') throw new Error('unknown version');
  if (payload.length < 132) throw new Error('invalid payload size');
  const data = unb64(payload);
  if (data.length < 99) throw new Error('invalid data size');
  if (data[0] !== 2) throw new Error('unknown version');
  const nonce = data.slice(1, 33), sealed = data.slice(33, data.length - 32), mac = data.slice(data.length - 32);
  const [ck, cn, hk] = messageKeys(conv, nonce), want = hmac(hk, cat(nonce, sealed));
  let diff = 0;
  for (let i = 0; i < 32; i++) diff |= want[i] ^ mac[i];
  if (diff) throw new Error('invalid MAC');
  return unpad(chacha20(ck, cn, sealed));
}
