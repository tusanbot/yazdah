import assert from "node:assert/strict";
import test from "node:test";
import { decodeGroupCardId, encodeGroupCardId } from "./group-game-callbacks.js";

test("preserves text ids used by the legend card catalog", () => {
  for (const id of ["att-pele", "gk-yashin", "mid-messi", "def-maldini"]) {
    assert.equal(encodeGroupCardId(id), id);
    assert.equal(decodeGroupCardId(id), id);
  }
});

test("card callback payload remains within Telegram's 64-byte limit", () => {
  const gameToken = "1y2p0ij32e8e7";
  const callbackData = "gd:" + gameToken + ":" + encodeGroupCardId("att-pele");
  assert.ok(new TextEncoder().encode(callbackData).length <= 64);
});

test("rejects unsafe or oversized card ids", () => {
  for (const id of ["", "card:1", "player with spaces", "x".repeat(33), "بازیکن"]) {
    assert.throws(() => encodeGroupCardId(id), /group_card_id_invalid/);
    assert.equal(decodeGroupCardId(id), null);
  }
});
