import assert from "node:assert/strict";
import test from "node:test";
import { KeyTools } from "../js/key-tools.js";

/** Make a P-256 key pair and a compact ES256 JWS over payload. */
async function signed(payload, kid = "provider-test-2026-11") {
  const pair = await crypto.subtle.generateKey({name: "ECDSA", namedCurve: "P-256"}, true, ["sign", "verify"]);
  const {kty, crv, x, y} = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const input = `${part({alg: "ES256", kid})}.${part(payload)}`;
  const signature = await crypto.subtle.sign({name: "ECDSA", hash: "SHA-256"}, pair.privateKey, new TextEncoder().encode(input));
  return {jwk: {kty, crv, x, y, kid}, token: `${input}.${Buffer.from(signature).toString("base64url")}`};
}

test("a JWS signed by the provider's key verifies and shows the payload", async () => {
  const {jwk, token} = await signed({sub: "CR-1001", msg: "hello"});
  const result = await KeyTools.verifyJws(token, jwk);
  assert.equal(result.ok, true);
  assert.equal(result.valid, true);
  assert.equal(result.kidMatches, true);
  assert.deepEqual(result.payload, {sub: "CR-1001", msg: "hello"});
});

test("a changed payload, another key or a wrong algorithm does not verify", async () => {
  const {jwk, token} = await signed({amount: 10});
  const other = await signed({amount: 10}, "provider-other");
  const [h, , sig] = token.split(".");
  const tampered = `${h}.${Buffer.from(JSON.stringify({amount: 99})).toString("base64url")}.${sig}`;
  assert.equal((await KeyTools.verifyJws(tampered, jwk)).valid, false);
  const wrongKey = await KeyTools.verifyJws(token, other.jwk);
  assert.equal(wrongKey.valid, false);
  assert.equal(wrongKey.kidMatches, false);
  const hs = `${Buffer.from(JSON.stringify({alg: "HS256"})).toString("base64url")}.e30.c2ln`;
  assert.equal((await KeyTools.verifyJws(hs, jwk)).ok, false);
  assert.equal((await KeyTools.verifyJws("not a jws", jwk)).ok, false);
  assert.equal((await KeyTools.verifyJws("", jwk)).ok, false);
});

test("the key fingerprint is a stable 16-byte SHA-256 thumbprint prefix", async () => {
  const {jwk} = await signed({});
  const print = await KeyTools.fingerprint(jwk);
  assert.match(print, /^([0-9a-f]{4}:){7}[0-9a-f]{4}$/);
  assert.equal(await KeyTools.fingerprint({...jwk, kid: "other", use: "sig"}), print);
  assert.equal(await KeyTools.fingerprint(null), null);
});
