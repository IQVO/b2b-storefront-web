import type * as fc from "fast-check";
import { expect } from "vitest";
import { FC_RUNS } from "./fc.ts";

/**
 * Generator coverage for the model-based tests (fleet standard, section 2.6: "test your generators"). Counts which
 * commands ran and which states were reached across every run of a property, then asserts each label at least once.
 * `fc.statistics` only prints; this fails the test instead. Create one per property, OUTSIDE the property body, and
 * call `expectReached` after `fc.assert` (plain `it`, so the test name never carries a seed).
 */
export function modelCoverage() {
  const seen = new Map<string, number>();
  const note = (label: string): void => {
    seen.set(label, (seen.get(label) ?? 0) + 1);
  };
  return {
    note,
    /** Wraps every command of a (sync) arbitrary so that running it notes `cmd: <name>`. */
    counted<M extends object, R>(name: string, arb: fc.Arbitrary<fc.Command<M, R>>): fc.Arbitrary<fc.Command<M, R>> {
      return arb.map((cmd) => ({
        check: (m: Readonly<M>) => cmd.check(m),
        run: (m: M, r: R) => {
          note(`cmd: ${name}`);
          cmd.run(m, r);
        },
        toString: () => cmd.toString(),
      }));
    },
    /** Same as `counted`, for `fc.asyncModelRun` / `fc.scheduledModelRun` commands. */
    countedAsync<M extends object, R>(name: string, arb: fc.Arbitrary<fc.AsyncCommand<M, R>>): fc.Arbitrary<fc.AsyncCommand<M, R>> {
      return arb.map((cmd) => ({
        check: (m: Readonly<M>) => cmd.check(m),
        run: async (m: M, r: R) => {
          note(`cmd: ${name}`);
          await cmd.run(m, r);
        },
        toString: () => cmd.toString(),
      }));
    },
    /** Every label reached at least once. Skipped below 100 runs (an FC_SEED replay of one counterexample). */
    expectReached(labels: readonly string[]): void {
      if (FC_RUNS < 100) return;
      expect(labels.filter((l) => (seen.get(l) ?? 0) === 0)).toEqual([]);
    },
  };
}
