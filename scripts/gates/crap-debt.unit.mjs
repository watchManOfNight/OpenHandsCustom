import assert from "node:assert/strict";
import test from "node:test";

import { entryKey, loadBaseline, parseEntries, partition } from "./crap-debt.mjs";

const THRESHOLD = 10;

const fn = (overrides) => ({
  name: "useTerminal",
  namespace: "hooks.use-terminal",
  complexity: 45,
  coverage: 78.6885,
  crap: 64.6005,
  ...overrides,
});

const baselineOf = (entry) => new Map([[entryKey(entry), entry]]);

test("crapper's map is read whichever order its keys are in", () => {
  const edn = `{:entries [
    {:name "useTerminal", :namespace "hooks.use-terminal", :complexity 45, :coverage 78.6885, :crap 64.6005}
    {:coverage nil, :crap nil, :complexity 7, :namespace "a.b", :name "read"}
  ]}`;

  assert.deepEqual(parseEntries(edn), [
    fn(),
    { name: "read", namespace: "a.b", complexity: 7, coverage: null, crap: null },
  ]);
});

test("an accepted offender passes, because the debt is recorded", () => {
  const result = partition({ entries: [fn()], baseline: baselineOf(fn()), threshold: THRESHOLD });

  assert.equal(result.unexpected.length, 0);
  assert.equal(result.grown.length, 0);
  assert.deepEqual(result.accepted.map((item) => item.entry.name), ["useTerminal"]);
});

test("an offender with no baseline entry is still a failure", () => {
  const result = partition({ entries: [fn()], baseline: new Map(), threshold: THRESHOLD });

  assert.deepEqual(result.unexpected.map((entry) => entry.name), ["useTerminal"]);
});

test("debt that grew more complex is a failure, not an accepted entry", () => {
  const recorded = fn();

  const result = partition({
    entries: [fn({ complexity: 52 })],
    baseline: baselineOf(recorded),
    threshold: THRESHOLD,
  });

  assert.deepEqual(result.grown.map((item) => item.entry.name), ["useTerminal"]);
  assert.equal(result.accepted.length, 0);
});

test("a score that rose without more complexity is reported, not silently accepted", () => {
  const recorded = fn({ crap: 64.6005 });

  const result = partition({
    entries: [fn({ crap: 88.2 })],
    baseline: baselineOf(recorded),
    threshold: THRESHOLD,
  });

  assert.equal(result.grown.length, 0);
  assert.deepEqual(result.regressed.map((item) => item.entry.name), ["useTerminal"]);
});

test("a baseline entry that no longer offends is reported so it can be deleted", () => {
  const recorded = fn();

  const result = partition({
    entries: [fn({ complexity: 3, crap: 3 })],
    baseline: baselineOf(recorded),
    threshold: THRESHOLD,
  });

  assert.deepEqual(result.stale.map((entry) => entry.name), ["useTerminal"]);
});

test("scores at the threshold are not offenders, and a null score is never one", () => {
  const result = partition({
    entries: [fn({ crap: THRESHOLD }), fn({ name: "read", crap: null })],
    baseline: new Map(),
    threshold: THRESHOLD,
  });

  assert.deepEqual(result.unexpected, []);
});

test("a missing baseline records nothing, so every offender still has to fail", () => {
  const baseline = loadBaseline(`${import.meta.dirname}/crap-baseline.absent.json`);

  assert.equal(baseline.size, 0);
});
