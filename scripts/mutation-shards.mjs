// The four mutation shards of the PR run (ci.yml `mutation-shard`), one definition for the Stryker shard config
// (stryker.shard.config.mjs) and the total-score check (scripts/mutation-score.mjs).
// The BFF client is covered by nearly every page test, so it is a shard of its own; the stateful session modules
// (model-tested) are the second; every other app/ file the third, so a new file is never left out of the gate; the
// server the fourth.
export const CLIENT = ["app/lib/api.ts", "app/lib/queries.ts"];
export const SESSION = [
  "app/lib/cart-session.ts",
  "app/lib/shopper.ts",
  "app/lib/cart-link.ts",
  "app/lib/action-id.ts",
  "app/lib/checkout.ts",
  "app/lib/destination.ts",
];
export const SHARD_NAMES = ["client", "session", "lib", "server"];

/** The shard that owns a mutated file (path relative to the repository root). */
export function shardOf(file) {
  if (CLIENT.includes(file)) return "client";
  if (SESSION.includes(file)) return "session";
  if (file.startsWith("server/")) return "server";
  return "lib";
}

/** Stryker `mutate` patterns of one shard, given the full set from stryker.config.json. */
export function shardMutate(shard, mutate) {
  const server = mutate.filter((p) => p.startsWith("server/"));
  const owned = [...CLIENT, ...SESSION];
  switch (shard) {
    case "client":
      return CLIENT;
    case "session":
      return SESSION;
    case "lib":
      return ["app/**/*.ts", ...owned.map((f) => `!${f}`)];
    case "server":
      return server;
    default:
      return undefined;
  }
}
