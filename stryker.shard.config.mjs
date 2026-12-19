// One shard of the PR mutation run (ci.yml `mutation-shard` matrix; shards defined in scripts/mutation-shards.mjs).
// A cold full run (stryker.config.json) takes about 9 minutes on a laptop with 4 workers and longer on a GitHub
// runner; four shards keep the first run of a PR inside the 30-minute budget. Each shard mutates its own part of
// the `mutate` set with the settings of stryker.config.json; `scripts/mutation-score.mjs` (job `mutation`) adds the
// shards' reports up and applies thresholds.break to the TOTAL score, so a shard never fails on its own.
// Usage: STRYKER_SHARD=client|session|lib|server npx stryker run stryker.shard.config.mjs --incremental
import base from "./stryker.config.json" with { type: "json" };
import { SHARD_NAMES, shardMutate } from "./scripts/mutation-shards.mjs";

const exclusions = base.mutate.filter((p) => p.startsWith("!"));
const shard = process.env["STRYKER_SHARD"] ?? "";
const mutate = shardMutate(shard, base.mutate);
if (mutate === undefined) throw new Error(`STRYKER_SHARD must be one of ${SHARD_NAMES.join(", ")}; got "${shard}"`);

export default {
  ...base,
  mutate: [...mutate, ...exclusions],
  thresholds: { ...base.thresholds, break: null },
};
