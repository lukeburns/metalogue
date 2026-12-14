// Signed messages. Shared by the page and the assistant's server.
//
// Everyone in a room already has a key: the connection layer (Trystero) gives each browser an
// ECDSA P-256 keypair, and the id a person is known by there is a hash of the public half.
// The same key signs what that person writes. A message carries the public key (`key`) and a
// signature (`sig`) over everything it says, so anyone holding it can check, with no one to
// ask, that it was written by the holder of the key its author mark names.
//
// A message without these is "unsigned": it may be from before signing, or from a page
// without it, or from someone writing under another's mark. It is still shown, and marked.

const AI_SUFFIX = '/ai';
const te = new TextEncoder();
const b64 = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const unb64 = str => Uint8Array.from(atob(str.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));

// What is signed: every field that says something, in a fixed order. (How a message was
// written, its trace, is not: it can arrive later than the message, or not at all.)
export function payloadOf(n) {
  const said = ['metalogue/v0', n.id, n.parent, n.content, n.author, n.t, n.revises ?? null,
    n.seen ?? null, n.fork ? 1 : 0, n.quotes ? n.quotes.map(q => [q.id, q.text]) : null,
    n.quote ? [n.quote.id, n.quote.text] : null, n.also ?? null];
  // A revision signs over the signature of the version it revises, so what it was made from,
  // and by whom, is part of what its own signature holds to.
  if (n.over !== undefined) said.push(n.over);
  if (n.retire) said.push(n.since === undefined ? 'retire' : 'retire:' + n.since);
  if (n.reopen) said.push('reopen');
  if (n.of !== undefined) said.push('of:' + n.of);
  if (n.vouch !== undefined) said.push('vouch:' + n.vouch);
  if (n.writers !== undefined) said.push('writers:' + n.writers.join(','));
  if (n.move !== undefined) said.push('move:' + n.move + ':' + (n.upto ?? '') + ':' + n.to);
  if (n.folds !== undefined) said.push('folds:' + n.folds.join(','));
  if (n.joins !== undefined) said.push('joins:' + n.joins.join(','));
  if (n.saw !== undefined) said.push('saw:' + n.saw.join(','));
  return te.encode(JSON.stringify(said));
}

// The id Trystero gives the holder of a public key ("x.y", each coordinate base64url).
const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const ids = new Map();
export async function userIdOf(key) {
  if (ids.has(key)) return ids.get(key);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode('trystero:uid:v1:' + key)));
  let val = 0n;
  for (const b of digest) val = (val << 8n) | BigInt(b);
  val %= 62n ** 22n;
  let out = '';
  for (let i = 0; i < 22; i++) { out = ALPHABET[Number(val % 62n)] + out; val /= 62n; }
  ids.set(key, out);
  return out;
}

export const keyOf = jwk => `${jwk.x}.${jwk.y}`;

// Sign a message in place. `sign` takes bytes and gives the 64-byte signature.
export async function signNode(n, key, sign) {
  n.key = key;
  n.sig = b64(new Uint8Array(await sign(payloadOf(n))));
  return n;
}

// 'ok': signed by the key its author mark names. 'bad': it carries a signature that does not
// hold, or a key that is not its author's. 'none': unsigned.
const keys = new Map();
export async function check(n) {
  if (n.sig === undefined && n.key === undefined) return 'none';
  try {
    if (typeof n.key !== 'string' || n.key.length !== 87 || n.key[43] !== '.' || typeof n.sig !== 'string') return 'bad';
    const who = n.author.endsWith(AI_SUFFIX) ? n.author.slice(0, -AI_SUFFIX.length) : n.author;
    if (await userIdOf(n.key) !== who) return 'bad';
    if (!keys.has(n.key)) {
      const raw = new Uint8Array(65);
      raw[0] = 4;
      raw.set(unb64(n.key.slice(0, 43)), 1);
      raw.set(unb64(n.key.slice(44)), 33);
      keys.set(n.key, await crypto.subtle.importKey('raw', raw, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']));
    }
    return await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, keys.get(n.key), unb64(n.sig), payloadOf(n)) ? 'ok' : 'bad';
  } catch {
    return 'bad';
  }
}

// Whether the two fields, if present, have the right shape to be kept at all.
export const wellOver = n => n.over === undefined || (typeof n.over === 'string' && n.over.length > 0 && n.over.length <= 100);
export const wellSigned = n => wellOver(n) && ((n.key === undefined && n.sig === undefined)
  || (typeof n.key === 'string' && n.key.length === 87 && typeof n.sig === 'string' && n.sig.length > 0 && n.sig.length <= 100));
