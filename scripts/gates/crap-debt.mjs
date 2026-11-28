// Accepted CRAP debt.
//
// A gate that can never be green gets bypassed, and a gate with an ignore list
// becomes a mute button. This is the middle: debt is recorded per function, with
// the complexity it was accepted at, so it can only shrink.
//
// The rules, in the order they matter:
//   - an offender with no recorded entry fails the gate;
//   - an offender whose complexity rose above the recorded value fails, because
//     that is new debt on an already-accepted function;
//   - a recorded offender whose CRAP rose while its complexity did not is
//     reported, not failed: CRAP depends on coverage, and a failing gate on
//     coverage rounding would be noise rather than signal;
//   - a recorded entry that no longer offends is reported as stale, so it gets
//     deleted instead of quietly widening the allow list forever.

import { readFileSync } from "node:fs";

/** Identity of a scored function. Namespace is the file path, dotted. */
export function entryKey({ namespace, name }) {
  return `${namespace}::${name}`;
}

function fields(block) {
  const read = (key) => {
    const match = block.match(new RegExp(`:${key}\\s+("(?:[^"\\\\]|\\\\.)*"|[^\\s,}]+)`));
    if (!match) return null;
    return match[1].startsWith('"') ? JSON.parse(match[1]) : match[1];
  };
  const number = (key) => {
    const value = read(key);
    return value === null || value === "nil" ? null : Number(value);
  };
  const name = read("name");
  const namespace = read("namespace");
  if (name === null || namespace === null) return null;
  return { name, namespace, complexity: number("complexity"), coverage: number("coverage"), crap: number("crap") };
}

/**
 * crapper writes `.metrics/crap.edn` for uml-viewer; it has no JSON output. The
 * file is a sequence of flat maps, so each map is parsed on its own rather than
 * assuming a key order the tool is free to change.
 */
export function parseEntries(edn) {
  return [...edn.matchAll(/\{[^{}]*\}/g)].map((match) => fields(match[0])).filter(Boolean);
}

export function loadBaseline(path) {
  let raw;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    // A missing file means nothing is recorded, which makes every offender
    // unrecorded: the gate still fails, it just says so instead of crashing.
    if (error.code === "ENOENT") return new Map();
    throw error;
  }
  const parsed = JSON.parse(raw);
  const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
  return new Map(entries.map((entry) => [entryKey(entry), entry]));
}

/** Split the scored functions into accepted debt and the things that must fail. */
export function partition({ entries, baseline, threshold }) {
  const accepted = [];
  const grown = [];
  const unexpected = [];
  const regressed = [];
  const matched = new Set();

  for (const entry of entries) {
    if (entry.crap === null || entry.crap <= threshold) continue;

    const key = entryKey(entry);
    matched.add(key);
    const known = baseline.get(key);
    if (!known) {
      unexpected.push(entry);
      continue;
    }
    if (entry.complexity > known.complexity) {
      grown.push({ entry, known });
      continue;
    }
    accepted.push({ entry, known });
    if (entry.crap > known.crap) regressed.push({ entry, known });
  }

  const stale = [...baseline.values()].filter((entry) => !matched.has(entryKey(entry)));
  return { accepted, grown, unexpected, regressed, stale };
}

/** Human-readable summary, printed by ub-gate above its verdict. */
export function describe({ accepted, grown, unexpected, regressed, stale }, { threshold, baselinePath }) {
  const lines = [];
  if (accepted.length > 0) {
    lines.push(`ub-gate: ${accepted.length} function(s) over CRAP ${threshold} are recorded debt in ${baselinePath}:`);
    for (const { entry, known } of accepted) {
      lines.push(`  accepted  ${entry.name} (${entry.namespace}) CRAP ${entry.crap} — ${known.reason ?? "no reason recorded"}`);
    }
  }
  for (const { entry, known } of grown) {
    lines.push(`  FAILED    ${entry.name} (${entry.namespace}) complexity ${known.complexity} -> ${entry.complexity}`);
  }
  for (const entry of unexpected) {
    lines.push(`  FAILED    ${entry.name} (${entry.namespace}) CRAP ${entry.crap} is not recorded debt`);
  }
  for (const { entry, known } of regressed) {
    lines.push(`  note      ${entry.name} (${entry.namespace}) CRAP ${known.crap} -> ${entry.crap} at unchanged complexity`);
  }
  for (const entry of stale) {
    lines.push(`  stale     ${entry.name} (${entry.namespace}) is no longer over CRAP ${threshold}: delete its entry`);
  }
  return lines;
}
