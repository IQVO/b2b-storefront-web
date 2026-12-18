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

export function fcParams(): { numRuns: number; seed?: number } {
  const seed = Number(process.env["FC_SEED"]);
  return Number.isInteger(seed) && process.env["FC_SEED"] !== "" ? { numRuns: fcRuns(), seed } : { numRuns: fcRuns() };
}

/** Per-test timeout: async/model-based properties scale with FC_RUNS. */
export const PROP_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Call once at the top of a `*.prop.test.ts` file: vitest's 5 s default would fail a property that is
 * correct but slow at the nightly FC_RUNS (a sync property cannot be interrupted, only judged late).
 */
export function longPropTimeout(): void {
  vi.setConfig({ testTimeout: PROP_TIMEOUT_MS });
}
