// What we know about the coverage report a CRAP score would be computed from.
// Owned here, because both the pre-push gate and ub-gate have to make the same
// judgement and a second copy would drift.

import { statSync } from "node:fs";

/**
 * `stale` means the report is older than the newest changed source, so its
 * numbers describe the tree before that edit. It is checked as a timestamp
 * rather than as "the file exists", because the failure mode is a report left
 * behind by an earlier run, which a plain existence check would happily score.
 */
export function readCoverageState({ lcovPath, sourcePaths = [], stat = statSync, now = Date.now() }) {
  const read = (file) => {
    try {
      const stats = stat(file);
      return { size: stats.size, mtimeMs: stats.mtimeMs };
    } catch {
      return null;
    }
  };

  const report = read(lcovPath);
  // An empty report is not a report: it parses to no records, so the tools leave
  // the functions they cannot find unscored instead of marking them uncovered.
  if (report === null || report.size === 0) {
    return { path: lcovPath, exists: false, stale: false, ageSeconds: null, mtimeMs: null };
  }

  const sourceMtimes = sourcePaths.map((file) => read(file)?.mtimeMs).filter((mtime) => mtime !== undefined);
  return {
    path: lcovPath,
    exists: true,
    stale: Math.max(0, ...sourceMtimes) > report.mtimeMs,
    ageSeconds: Math.max(0, Math.round((now - report.mtimeMs) / 1000)),
    mtimeMs: report.mtimeMs,
  };
}

/** Age, for the report lines that have to carry a timestamp to be believable. */
export function describeAge(seconds) {
  if (seconds === null || seconds === undefined) return "of unknown age";
  if (seconds < 120) return `${seconds}s ago`;
  if (seconds < 7200) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
}
