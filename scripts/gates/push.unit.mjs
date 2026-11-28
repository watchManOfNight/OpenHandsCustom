import assert from "node:assert/strict";
import test from "node:test";

import { classifyFiles, planPush } from "./push.mjs";

const usable = { exists: true, stale: false };
const source = "src/hooks/use-terminal.ts";

test("an empty change proves nothing and asks for no CRAP", () => {
  const plan = planPush({ files: [], coverage: usable });

  assert.equal(plan.mode, "nothing");
  assert.equal(plan.crap, "not-needed");
});

test("a narrow source change runs the affected tests and CRAP", () => {
  const plan = planPush({ files: [source], coverage: usable });

  assert.equal(plan.mode, "affected-tests");
  assert.equal(plan.crap, "run");
});

test("a wide source change proves types only, because the selection would blow the budget", () => {
  // Twenty sources, not "whatever the cutoff is plus one": the contract is that a
  // change this wide stops selecting affected tests, however the cutoff is tuned.
  const files = Array.from({ length: 20 }, (_, index) => `src/hooks/hook-${index}.ts`);

  const plan = planPush({ files, coverage: usable });

  assert.equal(plan.mode, "typecheck-only");
  assert.deepEqual(plan.affected, []);
});

test("an edited test file rides along with the affected selection", () => {
  const affectedTest = "__tests__/hooks/use-terminal.test.tsx";

  const plan = planPush({ files: [source, affectedTest], coverage: usable });

  assert.equal(plan.mode, "affected-tests");
  assert.deepEqual(plan.affected, [source, affectedTest]);
});

test("a test-only change runs those tests and needs no CRAP", () => {
  const plan = planPush({ files: ["__tests__/utils/terminal-input.test.ts"], coverage: usable });

  assert.equal(plan.mode, "changed-tests");
  assert.equal(plan.crap, "not-needed");
});

test("classifyFiles separates sources from tests and ignores everything else", () => {
  const classified = classifyFiles([
    "docs/README.md",
    source,
    "src/hooks/use-terminal.test.tsx",
    "__tests__/utils/terminal-input.test.ts",
  ]);

  assert.deepEqual(classified.source, [source]);
  assert.deepEqual(classified.test, [
    "src/hooks/use-terminal.test.tsx",
    "__tests__/utils/terminal-input.test.ts",
  ]);
});

test("CRAP is skipped rather than scored against a missing report", () => {
  const plan = planPush({ files: [source], coverage: { exists: false, stale: false } });

  assert.equal(plan.crap, "skip-missing-coverage");
});

test("CRAP is skipped rather than scored against a report older than the change", () => {
  const plan = planPush({ files: [source], coverage: { exists: true, stale: true } });

  assert.equal(plan.crap, "skip-stale-coverage");
});
