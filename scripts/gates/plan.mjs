#!/usr/bin/env node
// Intent classification for gate selection: given the files a change touches,
// decide which gates run. Fail-closed: an empty change or an explicit --all
// selects every gate, because a skipped gate must never be an accident.
//
//   node scripts/gates/plan.mjs                        # vs origin/main
//   node scripts/gates/plan.mjs --base origin/main~5   # explicit base
//   node scripts/gates/plan.mjs --stdin < files.txt    # files from stdin
//   node scripts/gates/plan.mjs --json
//   node scripts/gates/plan.mjs --github-output >> "$GITHUB_OUTPUT"
//
// The classification is a pure function of the file list so it can be tested
// without git; see plan.unit.mjs.

import { execFileSync } from "node:child_process";
import process from "node:process";

/** Path patterns, first match wins per file; a file may still match several. */
const INTENT_RULES = [
  { intent: "skills", test: (p) => p.startsWith(".agents/skills/") || p === "AGENTS.md" },
  { intent: "i18n", test: (p) => p.startsWith("src/i18n/") },
  { intent: "deps", test: (p) => p === "package.json" || p === "package-lock.json" },
  { intent: "contract", test: (p) => p.startsWith("src/api/") || p === "config/defaults.json" },
  { intent: "logic", test: (p) => /^src\/(hooks|utils|stores|lib)\/.+\.ts$/.test(p) },
  { intent: "ui", test: (p) => /^src\/(components|routes)\/.+\.(tsx|ts)$/.test(p) },
  { intent: "ci", test: (p) => /^\.github\/|^scripts\//.test(p) || p.startsWith("docker/") },
  { intent: "e2e", test: (p) => p.startsWith("tests/e2e/") || /^playwright.*\.config\.ts$/.test(p) },
  { intent: "docs", test: (p) => p.startsWith("docs/") || /\.(md|mdx)$/.test(p) },
];

/** Every gate, with the command CI runs and whether a failure blocks. */
const GATES = {
  lint: { command: "npm run lint", blocking: true },
  test: { command: "npm run test:coverage", blocking: true },
  i18n: { command: "npm run check-translation-completeness", blocking: true },
  skills: { command: "node scripts/check-agent-skills.mjs", blocking: true },
  crap: { command: "UB_TOOLS=$HOME/tools node scripts/ub-gate.mjs", blocking: true },
  build: { command: "npm run build", blocking: true },
  "build-lib": { command: "npm run build:lib", blocking: false },
  "script-tests": { command: "npm run test:scripts", blocking: true },
  "e2e-mock": { command: "npm run test:e2e:mock-llm", blocking: false },
};

/** Intent to gate. `lint`, `test` and `i18n` are unconditional at PR time. */
const INTENT_GATES = {
  skills: ["skills"],
  i18n: [],
  deps: ["build", "build-lib"],
  contract: ["crap", "build"],
  logic: ["crap"],
  ui: ["crap", "build"],
  ci: ["script-tests", "skills"],
  e2e: ["e2e-mock"],
  docs: ["skills"],
  all: Object.keys(GATES),
};

/** Gate name to GitHub Actions output key; `-` is not legal in a bare key. */
const OUTPUT_KEY = {
  lint: "lint",
  test: "test",
  i18n: "i18n",
  skills: "skills",
  crap: "crap",
  build: "build",
  "build-lib": "build_lib",
  "script-tests": "script_tests",
  "e2e-mock": "e2e_mock",
};

export function classify(files) {
  const intents = new Set();
  const matched = new Map();
  for (const file of files) {
    for (const rule of INTENT_RULES) {
      if (!rule.test(file)) continue;
      intents.add(rule.intent);
      if (!matched.has(rule.intent)) matched.set(rule.intent, []);
      if (matched.get(rule.intent).length < 3) matched.get(rule.intent).push(file);
    }
  }
  return { intents: [...intents].sort(), matched };
}

export function planFor(files, { all = false } = {}) {
  const classified = all || files.length === 0 ? { intents: ["all"], matched: new Map() } : classify(files);
  const gates = new Set(["lint", "test", "i18n"]);
  for (const intent of classified.intents) {
    for (const gate of INTENT_GATES[intent] ?? []) gates.add(gate);
  }
  const chosen = [...gates].sort().map((name) => ({ name, ...GATES[name] }));
  const skipped = Object.keys(GATES)
    .filter((name) => !gates.has(name))
    .sort()
    .map((name) => ({ name, ...GATES[name] }));
  return {
    files: files.length,
    failClosed: all || files.length === 0,
    intents: classified.intents,
    // A plain object, not a Map: --json must not silently drop the reasons.
    matched: Object.fromEntries(classified.matched),
    gates: chosen,
    skipped,
  };
}

function changedFiles(base) {
  // Against the working tree, not HEAD, so a local preview shows uncommitted and
  // untracked work too. In CI the tree is clean and this degenerates to the range.
  const diff = execFileSync("git", ["diff", "--name-only", "--diff-filter=ACMR", base], {
    encoding: "utf8",
  });
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], {
    encoding: "utf8",
  });
  return [...new Set([...diff.split("\n"), ...untracked.split("\n")])].filter(Boolean).sort();
}

function readStdin() {
  const chunks = [];
  process.stdin.setEncoding("utf8");
  return new Promise((resolve) => {
    process.stdin.on("data", (chunk) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(chunks.join("")));
  });
}

function render(plan) {
  const lines = [
    `files: ${plan.files}${plan.failClosed ? " (fail-closed: every gate)" : ""}`,
    `intents: ${plan.intents.join(", ") || "(none)"}`,
    "",
    "run:",
    ...plan.gates.map((g) => `  ${g.blocking ? "block" : "report"}  ${g.name.padEnd(12)} ${g.command}`),
  ];
  if (plan.skipped.length > 0) {
    lines.push("", "skip:", ...plan.skipped.map((g) => `          ${g.name}`));
  }
  for (const [intent, files] of Object.entries(plan.matched)) {
    lines.push("", `${intent}: ${files.join(", ")}${files.length === 3 ? ", ..." : ""}`);
  }
  return lines.join("\n");
}

async function main(argv) {
  const args = argv.slice(2);
  const flag = (name, fallback = null) => {
    const index = args.indexOf(name);
    return index === -1 ? fallback : (args[index + 1] ?? fallback);
  };
  const all = args.includes("--all");
  const files = args.includes("--stdin")
    ? (await readStdin()).split("\n").filter(Boolean)
    : changedFiles(flag("--base", "origin/main"));

  const plan = planFor(files, { all });

  if (args.includes("--github-output")) {
    const lines = plan.gates.map((g) => `${OUTPUT_KEY[g.name]}=true`);
    for (const g of plan.skipped) lines.push(`${OUTPUT_KEY[g.name]}=false`);
    console.log(lines.join("\n"));
    return 0;
  }
  if (args.includes("--json")) {
    console.log(JSON.stringify(plan, null, 2));
    return 0;
  }
  console.log(render(plan));
  return 0;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv).then((code) => {
    process.exitCode = code;
  });
}
