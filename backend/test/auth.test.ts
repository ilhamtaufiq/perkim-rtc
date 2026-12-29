import assert from "node:assert/strict";
import test from "node:test";
import { createSessionToken, safeEqual, verifySessionToken } from "../src/auth.ts";

test("token sesi valid diterima, yang kedaluwarsa/dirusak ditolak", () => {
  const token = createSessionToken("admin", "secret-uji", 3600, 1_000_000);
  assert.equal(verifySessionToken(token, "secret-uji", 1_000_100)?.sub, "admin");
  assert.equal(verifySessionToken(token, "secret-uji", 1_000_000 + 3601), null);
  assert.equal(verifySessionToken(token, "secret-lain", 1_000_100), null);
  assert.equal(verifySessionToken(`${token}x`, "secret-uji", 1_000_100), null);
  assert.equal(verifySessionToken(undefined, "secret-uji"), null);
  assert.equal(verifySessionToken("bukan-token", "secret-uji"), null);
});

test("safeEqual membedakan nilai berbeda", () => {
  assert.ok(safeEqual("sama", "sama"));
  assert.ok(!safeEqual("sama", "beda"));
  assert.ok(!safeEqual("sama", "sama-sekali"));
});
