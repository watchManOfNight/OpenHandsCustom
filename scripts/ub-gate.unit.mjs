import assert from "node:assert/strict";
import test from "node:test";

import { explainCoverage } from "./ub-gate.mjs";

const report = {
  path: "coverage/lcov.info",
  exists: true,
  stale: false,
  ageSeconds: 12,
  mtimeMs: 5_000,
};
const crapperSaysZero =
  "TypeScript coverage exited 1 in /repo. TypeScript coverage will score 0%.\n";

test("a 0% claim is contradicted when this run wrote a report that was then used", () => {
  const correction = explainCoverage({ output: crapperSaysZero, report, runStartedAt: 4_000 });

  assert.equal(correction.verdict, "misleading");
  assert.match(correction.message, /coverage\/lcov\.info/);
});

test("a 0% claim stands when no report survived the run", () => {
  const correction = explainCoverage({
    output: crapperSaysZero,
    report: { ...report, exists: false, ageSeconds: null, mtimeMs: null },
    runStartedAt: 4_000,
  });

  assert.equal(correction.verdict, "confirmed");
});

test("a 0% claim stands when the report on disk predates the run that failed", () => {
  const correction = explainCoverage({ output: crapperSaysZero, report, runStartedAt: 9_000 });

  assert.equal(correction.verdict, "confirmed");
});

test("nothing is said when the tool makes no 0% claim", () => {
  assert.equal(explainCoverage({ output: "CRAP Report\n", report, runStartedAt: 4_000 }), null);
});
