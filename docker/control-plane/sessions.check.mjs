// Standalone deployment checks; intentionally outside the Canvas Vitest suite.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cookieValue, SessionStore, tenantOrigin } from "./sessions.mjs";

test("sessions and one-use handoffs cannot be guessed or replayed", () => {
  const store = new SessionStore();
  const token = store.issue({ subject: "alice" }, 10000);
  assert.equal(store.get(token).subject, "alice");
  assert.equal(store.get("forged"), null);
  assert.equal(store.take(token).subject, "alice");
  assert.equal(store.take(token), null);
  assert.equal(store.get(store.issue({ subject: "expired" }, -1)), null);
});
test("tenants have distinct browser origins and ambiguous cookies are rejected", () => {
  assert.notEqual(
    tenantOrigin("http://localhost:8000", "a".repeat(64)),
    tenantOrigin("http://localhost:8000", "b".repeat(64)),
  );
  assert.equal(cookieValue("session=one; other=two", "session"), "one");
  assert.equal(cookieValue("session=one; session=two", "session"), null);
});
