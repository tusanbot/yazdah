import assert from "node:assert/strict";
import test from "node:test";
import { safeGroupDraftPools } from "./group-game-state.js";

test("normalizes null, missing and malformed pools to empty arrays", () => {
  assert.deepEqual(safeGroupDraftPools({
    pools: { goalkeeper: null, defender: undefined, midfielder: "invalid", attacker: [] },
  }), {
    goalkeeper: [], defender: [], midfielder: [], attacker: [],
  });
});

test("filters selected card ids while preserving valid cards", () => {
  assert.deepEqual(safeGroupDraftPools({
    used: ["def-maldini"],
    pools: {
      goalkeeper: [{ id: "gk-yashin", overall: 95 }],
      defender: [{ id: "def-maldini" }, { id: "def-beckenbauer" }],
      midfielder: [{ id: "mid-messi" }],
      attacker: [{ id: "att-pele" }],
    },
  }), {
    goalkeeper: [{ id: "gk-yashin", overall: 95 }],
    defender: [{ id: "def-beckenbauer" }],
    midfielder: [{ id: "mid-messi" }],
    attacker: [{ id: "att-pele" }],
  });
});

test("supports legacy top-level pool arrays and an empty initial state", () => {
  assert.deepEqual(safeGroupDraftPools({ goalkeeper: [{ id: "gk-yashin" }] }), {
    goalkeeper: [{ id: "gk-yashin" }], defender: [], midfielder: [], attacker: [],
  });
  assert.deepEqual(safeGroupDraftPools({}), {
    goalkeeper: [], defender: [], midfielder: [], attacker: [],
  });
});
