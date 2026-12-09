// Run with: node --test nip44.test.mjs
// The vectors are the specification's own (github.com/paulmillr/nip44, nip44.vectors.json), a selection kept in nip44.vectors.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { conversationKey, messageKeys, paddedLength, encrypt, decrypt } from './nip44.mjs';

const v = JSON.parse(readFileSync(new URL('./nip44.vectors.json', import.meta.url))).v2;
const hex = b => Buffer.from(b).toString('hex'), un = h => Uint8Array.from(Buffer.from(h, 'hex'));
const sha = s => createHash('sha256').update(s).digest('hex');

test('conversation keys', () => {
  for (const c of v.valid.get_conversation_key) assert.equal(hex(conversationKey(c.sec1, c.pub2)), c.conversation_key);
});
test('message keys', () => {
  const g = v.valid.get_message_keys;
  for (const k of g.keys) assert.deepEqual(messageKeys(un(g.conversation_key), un(k.nonce)).map(hex), [k.chacha_key, k.chacha_nonce, k.hmac_key]);
});
test('padded lengths', () => {
  for (const [len, want] of v.valid.calc_padded_len) assert.equal(paddedLength(len), want);
});
test('encrypting and decrypting', () => {
  for (const c of v.valid.encrypt_decrypt) {
    const conv = un(c.conversation_key);
    assert.equal(encrypt(c.plaintext, conv, un(c.nonce)), c.payload);
    assert.equal(decrypt(c.payload, conv), c.plaintext);
  }
});
test('long messages', () => {
  for (const c of v.valid.encrypt_decrypt_long_msg) {
    const conv = un(c.conversation_key), text = c.pattern.repeat(c.repeat), payload = encrypt(text, conv, un(c.nonce));
    assert.equal(sha(text), c.plaintext_sha256);
    assert.equal(sha(payload), c.payload_sha256);
    assert.equal(decrypt(payload, conv), text);
  }
});
test('what must be refused is refused', () => {
  for (const c of v.invalid.decrypt) assert.throws(() => decrypt(c.payload, un(c.conversation_key)), undefined, c.note);
  for (const c of v.invalid.get_conversation_key) assert.throws(() => conversationKey(c.sec1, c.pub2), undefined, c.note);
});
test('a message of ordinary size goes and comes back under a fresh nonce', () => {
  const conv = conversationKey('00'.repeat(31) + '01', v.valid.get_conversation_key[0].pub2), text = 'é'.repeat(70000);
  assert.equal(decrypt(encrypt(text, conv), conv), text);
});
