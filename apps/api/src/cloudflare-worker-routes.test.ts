import assert from "node:assert/strict";
import { test } from "node:test";
import { isWorkerApiRouteImplemented } from "./cloudflare.js";

const matchId = "123e4567-e89b-42d3-a456-426614174000";
const requestId = "123e4567-e89b-42d3-a456-426614174001";

test("Cloudflare Worker recognizes match replay and friendly match routes", () => {
  assert.equal(isWorkerApiRouteImplemented("GET", `/clubs/me/matches/${matchId}/simulation`), true);
  assert.equal(isWorkerApiRouteImplemented("GET", "/clubs/me/friendlies"), true);
  assert.equal(isWorkerApiRouteImplemented("POST", "/clubs/me/friendlies"), true);
  assert.equal(isWorkerApiRouteImplemented("POST", `/clubs/me/friendlies/${requestId}/respond`), true);
  assert.equal(isWorkerApiRouteImplemented("GET", "/clubs/search"), true);
});

test("Cloudflare Worker does not claim unsupported dynamic match routes", () => {
  assert.equal(isWorkerApiRouteImplemented("GET", `/clubs/me/matches/${matchId}/resolve`), false);
  assert.equal(isWorkerApiRouteImplemented("POST", `/clubs/me/matches/${matchId}/simulation`), false);
  assert.equal(isWorkerApiRouteImplemented("DELETE", `/clubs/me/friendlies/${requestId}/respond`), false);
});
