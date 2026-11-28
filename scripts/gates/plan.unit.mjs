import assert from "node:assert/strict";
import test from "node:test";

import { classify, planFor } from "./plan.mjs";

const names = (plan) => plan.gates.map((gate) => gate.name);

test("an empty change is fail-closed and selects every gate", () => {
  const plan = planFor([]);

  assert.equal(plan.failClosed, true);
  assert.deepEqual(plan.intents, ["all"]);
  assert.deepEqual(plan.skipped, []);
});

test("hook logic gates CRAP and building, and never mocks e2e or script tests", () => {
  const plan = planFor(["src/hooks/use-terminal.ts"]);

  assert.deepEqual(plan.intents, ["logic"]);
  assert.ok(names(plan).includes("crap"));
  assert.ok(!names(plan).includes("build"));
  assert.deepEqual(plan.skipped.map((gate) => gate.name), ["build", "build-lib", "e2e-mock", "script-tests", "skills"]);
});

test("a component change also builds, because JSX can break the bundle", () => {
  const plan = planFor(["src/components/features/terminal/terminal.tsx"]);

  assert.deepEqual(plan.intents, ["ui"]);
  assert.ok(names(plan).includes("build"));
  assert.ok(names(plan).includes("crap"));
});

test("an Agent Server contract change asks for CRAP, a build and the compatibility check", () => {
  const plan = planFor(["src/api/runtime-service/pty-attachment.api.ts", "config/defaults.json"]);

  assert.deepEqual(plan.intents, ["contract"]);
  assert.ok(names(plan).includes("crap"));
  assert.ok(names(plan).includes("build"));
});

test("a skills change asks for the skills gate without running the suite twice", () => {
  const plan = planFor([".agents/skills/frontend-development/references/guide.md"]);

  assert.deepEqual(plan.intents, ["docs", "skills"]);
  assert.ok(names(plan).includes("skills"));
  assert.ok(names(plan).includes("test"));
});

test("every gate is either run or explicitly skipped, never silently dropped", () => {
  const plan = planFor(["docs/readme.md"]);
  const accounted = [...names(plan), ...plan.skipped.map((gate) => gate.name)].sort();

  assert.deepEqual(accounted, [
    "build",
    "build-lib",
    "crap",
    "e2e-mock",
    "i18n",
    "lint",
    "script-tests",
    "skills",
    "test",
  ]);
  assert.equal(new Set(accounted).size, accounted.length);
});

test("classification keeps up to three example files per intent", () => {
  const { matched } = classify(["src/hooks/a.ts", "src/hooks/b.ts", "src/hooks/c.ts", "src/hooks/d.ts"]);

  assert.deepEqual(matched.get("logic"), ["src/hooks/a.ts", "src/hooks/b.ts", "src/hooks/c.ts"]);
});
