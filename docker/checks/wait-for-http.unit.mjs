import assert from "node:assert/strict";
import { test } from "node:test";
import { waitForHttp } from "../../scripts/wait-for-http.mjs";

test("readiness tolerates startup connection failures and waits for a successful response", async () => {
  let attempts = 0;
  await waitForHttp("http://127.0.0.1:19222/json/version", {
    fetcher: async () => {
      attempts++;
      if (attempts === 1) throw new Error("ECONNREFUSED");
      return { ok: attempts === 3 };
    },
    pause: async () => {},
  });
  assert.equal(attempts, 3);
});

test("readiness fails at the deadline instead of continuing with an unavailable service", async () => {
  await assert.rejects(
    waitForHttp("http://127.0.0.1:19222/json/version", { timeoutMs: 0 }),
    /did not become ready/,
  );
});
