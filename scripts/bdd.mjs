#!/usr/bin/env node
/**
 * One-shot runner for the BDD suite (`tests/bdd/`, playwright-bdd + Gherkin).
 *
 * It does every step that otherwise has to be typed by hand:
 *
 *   1. make sure the Chromium build for the pinned Playwright version exists
 *   2. make sure its native runtime libs resolve (Linux, no root required)
 *   3. regenerate specs from the .feature files (bddgen)
 *   4. run `playwright test` with whatever extra flags you passed
 *   5. optionally open the HTML report
 *
 * Usage:
 *   node scripts/bdd.mjs                    # whole suite, headless
 *   node scripts/bdd.mjs --headed           # watch it in a real browser
 *   node scripts/bdd.mjs --ui               # Playwright UI mode
 *   node scripts/bdd.mjs -g "终端"           # only matching scenarios
 *   node scripts/bdd.mjs --list             # list scenarios, run nothing
 *   node scripts/bdd.mjs --report           # run, then open the HTML report
 *
 * Everything except `--report` / `--help` is forwarded to `playwright test`,
 * so any documented Playwright flag works.
 *
 * Environment:
 *   BDD_DOWNLOAD_HOST  browser download mirror (default: npmmirror).
 *                      Set it to an empty string to use the official CDN.
 */

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const CONFIG = "playwright.bdd.config.ts";
const REPORT_DIR = "tests/bdd/report";
const DEPS_ROOT = path.join(homedir(), ".local", "share", "playwright-deps");
const DEPS_LIB_DIR = path.join(DEPS_ROOT, "usr", "lib", "x86_64-linux-gnu");
// Chromium needs these, and minimal Ubuntu hosts often lack them.
const NATIVE_PACKAGES = ["libnspr4", "libnss3", "libasound2t64", "libasound2"];

const isWindows = process.platform === "win32";
const isLinux = process.platform === "linux";

function log(message) {
  console.log(`\n[bdd] ${message}`);
}

function fail(message, hint) {
  console.error(`\n[bdd] ERROR: ${message}`);
  if (hint) console.error(`[bdd] ${hint}`);
  process.exit(1);
}

function baseOptions(extra = {}) {
  // Spread `extra` first, then rebuild `env` last: otherwise an `extra.env`
  // would replace the inherited environment (and drop PATH, so `npx`
  // would fail with ENOENT).
  const { env, ...rest } = extra;
  return {
    cwd: repoRoot,
    shell: isWindows,
    stdio: "inherit",
    ...rest,
    env: { ...process.env, ...(env ?? {}) },
  };
}

/** Run a command from the repo root, inheriting stdio. Exits on failure. */
function run(command, args, extra) {
  const result = spawnSync(command, args, baseOptions(extra));
  if (result.error) fail(`cannot run ${command}: ${result.error.message}`);
  if (result.status !== 0) process.exit(result.status ?? 1);
}

/** Same, but returns the result instead of exiting (used for probes). */
function probe(command, args, extra) {
  return spawnSync(
    command,
    args,
    baseOptions({ encoding: "utf8", stdio: "pipe", ...extra }),
  );
}

function listdir(dir) {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function playwrightBrowsersDir() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) {
    return process.env.PLAYWRIGHT_BROWSERS_PATH;
  }
  if (isWindows) {
    return path.join(process.env.LOCALAPPDATA ?? homedir(), "ms-playwright");
  }
  if (process.platform === "darwin") {
    return path.join(homedir(), "Library", "Caches", "ms-playwright");
  }
  return path.join(homedir(), ".cache", "ms-playwright");
}

/** Installed Chromium binary, or null when nothing is installed. */
function findChromiumBinary() {
  const dir = playwrightBrowsersDir();
  const names = listdir(dir);
  const headless = names.find((n) => n.startsWith("chromium_headless_shell-"));
  const full = names.find((n) => /^chromium-\d+$/.test(n));

  const candidates = [
    headless &&
      path.join(
        dir,
        headless,
        "chrome-headless-shell-linux64",
        "chrome-headless-shell",
      ),
    full && path.join(dir, full, "chrome-linux64", "chrome"),
    full &&
      path.join(
        dir,
        full,
        "chrome-mac",
        "Chromium.app",
        "Contents",
        "MacOS",
        "Chromium",
      ),
    full && path.join(dir, full, "chrome-win", "chrome.exe"),
  ].filter(Boolean);

  return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/** Step 1: the browser build matching the pinned @playwright/test version. */
function ensureBrowser() {
  if (findChromiumBinary()) return;

  log("Chromium is not installed for this Playwright version — installing.");
  const host =
    process.env.BDD_DOWNLOAD_HOST ??
    "https://cdn.npmmirror.com/binaries/playwright";
  if (host) console.log(`[bdd] download host: ${host}`);

  run(
    "npx",
    ["playwright", "install", "chromium"],
    host ? { env: { PLAYWRIGHT_DOWNLOAD_HOST: host } } : undefined,
  );

  if (!findChromiumBinary()) {
    fail(
      "Chromium is still missing after install.",
      "Set BDD_DOWNLOAD_HOST to a reachable mirror, or run `npx playwright install --with-deps chromium` as root.",
    );
  }
}

function missingLibs(binary) {
  const ldd = probe("ldd", [binary]);
  return (ldd.stdout ?? "")
    .split("\n")
    .filter((line) => line.includes("not found"))
    .map((line) => line.trim().split(" ")[0]);
}

/**
 * Step 2: system libs.
 *
 * Headless Chromium on a minimal Ubuntu host usually misses libnspr4/libnss3/
 * libasound2. Without root we download those .deb files and unpack them under
 * ~/.local/share/playwright-deps; playwright.bdd.config.ts puts that directory
 * on LD_LIBRARY_PATH.
 */
function ensureNativeLibs() {
  if (!isLinux) return;

  const binary = findChromiumBinary();
  if (!binary) return;

  const works = () =>
    probe(binary, ["--version"], { env: { LD_LIBRARY_PATH: DEPS_LIB_DIR } })
      .status === 0;
  if (works()) return;

  const missing = missingLibs(binary);
  // Failed for some other reason — let the real run report it.
  if (missing.length === 0) return;

  log(`Chromium is missing system libs: ${missing.join(", ")}`);
  console.log(
    `[bdd] unpacking them into ${DEPS_ROOT} instead of apt-get install (needs no root)`,
  );

  const work = mkdtempSync(path.join(tmpdir(), "bdd-deps-"));
  let debs = [];
  try {
    for (const pkg of NATIVE_PACKAGES) {
      // Unknown package names fail by design while probing distro variants.
      probe("apt-get", ["download", pkg], { cwd: work, stdio: "ignore" });
    }
    debs = listdir(work).filter((file) => file.endsWith(".deb"));
    if (debs.length === 0) {
      fail(
        "Could not download the missing libraries.",
        "Run as root: `npx playwright install --with-deps chromium`.",
      );
    }
    mkdirSync(DEPS_ROOT, { recursive: true });
    for (const deb of debs) {
      probe("dpkg-deb", ["-x", path.join(work, deb), DEPS_ROOT], {
        stdio: "inherit",
      });
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  if (!works()) {
    fail(
      `Chromium still cannot load: ${missing.join(", ")}`,
      "Run as root: `npx playwright install --with-deps chromium`.",
    );
  }
  log("native libs are in place.");
}

function printHelp() {
  console.log(`Usage: node scripts/bdd.mjs [playwright options] [--report]

  (no options)     regenerate specs and run the whole BDD suite headless
  --headed         run with a visible browser window (needs a display)
  --ui             Playwright UI mode
  --debug          Playwright inspector
  -g <pattern>     only scenarios whose name matches
  --list           list scenarios without running them
  --project <name> only one browser project (chromium by default)
  --report         open the HTML report when the run finishes
  -h, --help       this message

Environment:
  BDD_DOWNLOAD_HOST   browser mirror; empty string = official CDN
`);
}

// ── main ────────────────────────────────────────────────────────────────
const forwarded = [];
let openReport = false;

for (const arg of process.argv.slice(2)) {
  if (arg === "--report") openReport = true;
  else if (arg === "-h" || arg === "--help") {
    printHelp();
    process.exit(0);
  } else forwarded.push(arg);
}

if (!existsSync(path.join(repoRoot, "node_modules"))) {
  fail("node_modules is missing.", "Run `npm ci` first.");
}

ensureBrowser();
ensureNativeLibs();

log("generating specs from features (bddgen)");
run("npx", ["bddgen", `--config=${CONFIG}`]);

log("running playwright test");
run(
  "npx",
  ["playwright", "test", `--config=${CONFIG}`, ...forwarded],
  existsSync(DEPS_LIB_DIR)
    ? {
        env: {
          LD_LIBRARY_PATH: [DEPS_LIB_DIR, process.env.LD_LIBRARY_PATH]
            .filter(Boolean)
            .join(":"),
        },
      }
    : undefined,
);

if (openReport) {
  const hasDisplay = process.env.DISPLAY || process.env.WAYLAND_DISPLAY;
  if (isLinux && !hasDisplay) {
    console.log(
      `\n[bdd] no display here. Open ${path.join(repoRoot, REPORT_DIR, "index.html")} elsewhere,`,
    );
    console.log(
      `[bdd] or serve it: npx playwright show-report ${REPORT_DIR} --host 0.0.0.0`,
    );
  } else {
    run("npx", ["playwright", "show-report", REPORT_DIR]);
  }
}
