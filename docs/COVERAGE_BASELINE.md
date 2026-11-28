# Coverage baseline

The recorded reference point for the full frontend test suite and its v8
coverage numbers. Compare future runs against this file instead of comparing
against a previous CI run, which may come from a different tree.

## Recorded run

| Field | Value |
|---|---|
| Recorded at | 2026-11-27 21:26 CST |
| Commit | `6fa883fc3040aa60b469934a6c24981651a37c3f` (2026-11-26) |
| Working tree | **dirty** — 60 modified paths; `git diff \| sha256sum` = `eb9b72f644f6b6667efdfbd5095f6a62df96329717748a59a64bc28073b951a1` (computed before this file was added) |
| Command | `npm run test:coverage -- --coverage.reportOnFailure=true` |
| Node / npm | v26.13.1 / 11.20.0 (`package.json` pins npm 11.12.1) |
| CPU | 12 cores (`nproc`) |
| Duration | 205.26s test run (~3m27s wall, including `make-i18n`) |

The numbers belong to that working tree, not to the commit alone. A clean
checkout of `6fa883fc` or a different machine is a different baseline.

## Expected outcome

```
EXIT=1
Test Files  1 failed | 908 passed (909)
     Tests  1 failed | 10663 passed | 7 todo (10671)
Coverage summary (v8)
Statements   : 91.16% ( 37716/41372 )
Branches     : 85.11% ( 27735/32586 )
Functions    : 90.43% ( 8668/9585 )
Lines        : 92.3% ( 35702/38679 )
```

`EXIT=1` is the baseline expectation, not a regression signal: it comes from the
single known-red case below.

## Known red

`__tests__/package-library.test.ts` › `package library metadata` ›
`pins direct dependency versions exactly`

```
AssertionError: expected [ Array(1) ] to deeply equal []
+ [ "devDependencies.playwright-bdd: ^9.2.1" ]
```

That is a real repository issue (a direct dependency is not exact-pinned), not
an environment problem. Until it is fixed, "green" means *one* failing case and
this one specifically.

## Why the extra vitest flag

`vitest` 5 defaults to `coverage.reportOnFailure: false`. A plain
`npm run test:coverage` (= `ub cov`) therefore writes **no** `coverage/lcov.info`
and no summary once any test fails — the failing run above produced no
`coverage/` directory at all. Pass `--coverage.reportOnFailure=true` whenever a
known red case exists and coverage numbers are what you actually need.

Note that `coverage/` is gitignored (`.gitignore`), so the lcov artifact is
local-only; this file is the durable record.

## Comparison rules

- Statements must stay `>= 91.16%`, lines `>= 92.3%` (zero tolerance for
  regressions; both are upward-comparable).
- Branches and functions are sensitive to added/removed test files and to the
  `src/**/*.{ts,tsx}` include set — read a drop together with the diff.
- Failing cases must be exactly the known red above; a new failing file name is
  a regression regardless of the aggregate percentage.
