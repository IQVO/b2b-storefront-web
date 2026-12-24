import { vi } from "vitest";

/**
 * Shared knobs for the fast-check property tests (`*.prop.test.ts(x)`).
 *
 * `FC_RUNS` raises the number of generated cases without touching a test:
 * 200 by default (fast enough for `npm test` and the PR gate), 2000 in the
 * CI job `prop-fuzz`, 50000 in the nightly workflow. `FC_SEED` replays a
 * failure; fast-check prints the seed and the shrunk counterexample itself.
 */
export function fcRuns(fallback = 200): number {
  const raw = Number(process.env["FC_RUNS"]);
  return Number.isInteger(raw) && raw > 0 ? raw : fallback;
}

/**
 * Seed of every property under StrykerJS (`npm run test:mutation`; Stryker sets STRYKER_MUTATOR_WORKER in its
 * workers). `@fast-check/vitest` names a property test "<label> (with seed=<seed>)": with a random seed the name
 * differs between Stryker's dry run and each mutant run, Stryker's per-test filter then matches nothing and every
 * `it.prop` is silently skipped, so the mutants it would kill survive. A fixed seed keeps the names stable.
 * `FC_SEED` replays a failure outside Stryker (and wins inside it).
 */
export const STRYKER_SEED = 20261219;

export function fcSeed(): number | undefined {
  const given = process.env["FC_SEED"];
  const raw = given !== undefined && given !== "" ? given : process.env["STRYKER_MUTATOR_WORKER"] === undefined ? undefined : String(STRYKER_SEED);
  const n = Number(raw);
  return raw !== undefined && Number.isInteger(n) ? n : undefined;
}

export function fcParams(): { numRuns: number; seed?: number } {
  const seed = fcSeed();
  return seed === undefined ? { numRuns: fcRuns() } : { numRuns: fcRuns(), seed };
}

/** The case count of this run (FC_RUNS or the default). */
export const FC_RUNS: number = fcRuns();

/** Runs for the stateful (model-based) properties: one case is a whole command sequence. */
export const P_STATEFUL: { numRuns: number; seed?: number } = fcParams();

/** Per-test timeout: async/model-based properties scale with FC_RUNS. */
export const PROP_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Call once at the top of a `*.prop.test.ts` file: vitest's 5 s default would fail a property that is
 * correct but slow at the nightly FC_RUNS (a sync property cannot be interrupted, only judged late).
 */
export function longPropTimeout(): void {
  vi.setConfig({ testTimeout: PROP_TIMEOUT_MS });
}
