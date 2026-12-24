#!/usr/bin/env node
// Total mutation score of StrykerJS JSON reports (mutation-testing-elements schema), checked against
// thresholds.break of stryker.config.json. Used by the ci.yml `mutation` job after the `mutation-shard` matrix.
// Score as Stryker computes it: (killed + timeout) / (killed + timeout + survived + no coverage); ignored mutants,
// compile and runtime errors do not count.
//
// A shard's report also lists files of OTHER shards: with `incremental`, Stryker reports every result of the
// restored baseline (develop's full run), re-tested or not. So a report found under `mutation-report-<shard>/` counts
// only the files that shard owns (scripts/mutation-shards.mjs); a report outside such a directory (a local full run)
// counts every file. A file owned by two counted reports is an error.
// Usage: node scripts/mutation-score.mjs <mutation.json>...
import { readFileSync } from "node:fs";
import { SHARD_NAMES, shardOf } from "./mutation-shards.mjs";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: node scripts/mutation-score.mjs <mutation.json>...");
  process.exit(2);
}
const config = JSON.parse(readFileSync(new URL("../stryker.config.json", import.meta.url), "utf8"));
const breakAt = config.thresholds?.break;

const count = { Killed: 0, Timeout: 0, Survived: 0, NoCoverage: 0, other: 0 };
const seen = new Map();
for (const file of files) {
  const shard = /mutation-report-([a-z]+)[\\/]/.exec(file)?.[1];
  if (shard !== undefined && !SHARD_NAMES.includes(shard)) throw new Error(`${file}: unknown shard "${shard}"`);
  const report = JSON.parse(readFileSync(file, "utf8"));
  for (const [name, entry] of Object.entries(report.files ?? {})) {
    if (shard !== undefined && shardOf(name) !== shard) continue;
    if (seen.has(name)) throw new Error(`${name} is counted in ${seen.get(name)} and ${file}: the shards must not overlap`);
    seen.set(name, file);
    for (const m of entry.mutants ?? []) {
      if (m.status in count) count[m.status] += 1;
      else count.other += 1;
    }
  }
}
const detected = count.Killed + count.Timeout;
const valid = detected + count.Survived + count.NoCoverage;
if (valid === 0) {
  console.error("no valid mutant in the reports: did a shard fail before writing its report?");
  process.exit(1);
}
const score = (100 * detected) / valid;
console.log(`files ${seen.size}, killed ${count.Killed}, timeout ${count.Timeout}, survived ${count.Survived}, no coverage ${count.NoCoverage}, not counted ${count.other}`);
console.log(`mutation score ${score.toFixed(2)} (break ${String(breakAt)})`);
if (typeof breakAt === "number" && score < breakAt) {
  console.error(`::error::mutation score ${score.toFixed(2)} is below thresholds.break ${breakAt} (stryker.config.json)`);
  process.exit(1);
}
