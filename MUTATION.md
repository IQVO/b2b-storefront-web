# Mutation testing

> Fleet standard, section 4 (wave 2). Tool: StrykerJS 10 with `@stryker-mutator/vitest-runner`, config in
> `stryker.config.json`. It measures whether the tests in `PBT.md` and the example tests would notice a bug: each
> mutant is a small change to the code (a flipped condition, an emptied string, `>` for `>=`), and a mutant that no
> test fails on "survived".

## How to run

```bash
npm run test:mutation          # incremental run against reports/stryker-incremental.json
npx stryker run --force        # every mutant again (what the weekly job does)
STRYKER_SHARD=session npx stryker run stryker.shard.config.mjs --incremental   # one CI shard: client|session|lib|server
node scripts/mutation-score.mjs reports/mutation/mutation.json                 # total score vs thresholds.break
npx stryker run --mutate app/lib/promise.ts --incrementalFile reports/probe.json  # one file, own baseline
```

The HTML report lands in `reports/mutation/mutation.html` (the JSON next to it); `reports/` and `.stryker-tmp/` are
gitignored (and ignored by ESLint). A full run takes 12 to 16 minutes on a busy laptop with 4 workers (2058 mutants
tested); the incremental run only re-tests mutants in changed code or covered by changed tests. After changing
`mutate`, delete `reports/` first: the incremental file keeps files that are no longer mutated.

## What is mutated, and what is not

Mutated: every `app/**/*.ts` except tests, test support (`app/test/**`), `types.ts`, the generated `api-schema.ts` and
the route table `routes.ts`; on the server `proxy.ts` and `static.ts`, and of the stub BFF the cart routes
(`server/stub.ts:143-212`), `stub-b2b.ts` (quick orders, bulk quotes), `stub-commerce.ts` (checkout, orders, accounts)
and `stub-state.ts`: the state machine the stub model test covers (PBT.md, model-based coverage).

Not mutated, and why (a gap, not an equivalence):

- `.tsx` components and routes (`app/routes/*`, `app/components/*`, `root.tsx`, `entry.*.tsx`): React glue over the
  modules above, pinned by the example tests and Playwright. As in warehouse-console and storefront-web, mutating them
  mostly yields markup and copy mutants no unit test reads; moving logic out of them into `.ts` brings it under the
  gate (the quick-order parsing already lives in `quick-lines.ts`).
- The rest of the stub BFF (`stub.ts` product search, `stub-delivery.ts`, `stub-handler.ts`, `fixtures.ts`): test
  doubles and fixtures with their own contract tests (`server/stub.test.ts`).
- `server/index.ts` (wiring).

Static mutants (module-level constants evaluated once at import) are ignored (`ignoreStatic`).

## Property tests under Stryker

`@fast-check/vitest` names an `it.prop` "`<label> (with seed=<seed>)`". With a random seed the name differs between
Stryker's dry run and each mutant run, Stryker's per-test filter then matches nothing and every `it.prop` is
silently skipped. `app/test/fc.ts` fixes the seed (`STRYKER_SEED = 20261219`) whenever `STRYKER_MUTATOR_WORKER` is set
(Stryker sets it in its workers); `FC_SEED` still wins. Verified on the measured run: the 88 `it.prop` tests appear
with that seed, and the property and model test files are among the killers of 959 of the 1893 killed mutants (the
stub model test alone 498, the cart-session model 44). The model tests use plain `it`, so their names never carry a
seed.

`app/lib/dates.test.ts` "renders the same text whatever zone" is skipped under Stryker when `TZ` cannot be changed
in-process (the vitest runner uses worker threads, where Intl keeps its zone); `npm test` always runs it.

Tests that need data build it in a hook of their own `describe` (`server/stub-commerce.test.ts`,
`server/stub-routes.test.ts`): under Stryker's per-test runs a test runs without its neighbours, so a test that relied
on an earlier test's journey was vacuous there (it found no ids and every wrong-route mutant survived).

## CI

| Where | What | Gate |
|---|---|---|
| `ci.yml` job `mutation-shard` (matrix `client`, `session`, `lib`, `server`), every pull request | `npx stryker run stryker.shard.config.mjs --incremental`, each shard restoring its `reports/stryker-incremental.json` from this branch's cache, else develop's; uploads `mutation-report-<shard>` | a shard never fails on its score (break off); 30-minute timeout |
| `ci.yml` job `mutation`, every pull request | `scripts/mutation-score.mjs` adds up the four shard reports, counting from each only the files its shard owns (`scripts/mutation-shards.mjs`: with `incremental`, a shard's report also repeats the baseline's results for the other shards' files) | total score below `thresholds.break` fails; any shard that did not finish fails |
| `mutation-weekly.yml`, Sundays 05:00 UTC and on demand | `npx stryker run --force` on develop, saves the result under the develop cache key (every shard's fallback) | `thresholds.break`; a scheduled failure opens the `harness:red` issue |

Why shards: a cold run of all 2058 mutants took 12 to 16 minutes locally while the laptop was busy, which on a GitHub
runner can come close to the 30-minute budget. Shard ownership: `client` = `api.ts` + `queries.ts` (covered by nearly
every page test), `session` = the stateful session modules (`cart-session`, `shopper`, `cart-link`, `action-id`,
`checkout`, `destination`), `lib` = every other `app/**/*.ts` (so a new file is never left out), `server` = the server
patterns. Simulated locally: each shard run with `--incremental` from a copy of the full run's incremental file, then
`scripts/mutation-score.mjs` over the four shard reports gives the same 92.57 as the full run. The first run of this
PR on GitHub runners (cold, no develop baseline yet) took 2.0 (client), 3.0 (session), 6.6 (lib) and 5.0 (server)
minutes per shard, total score 92.66 (1895 killed, 12 timeouts, 119 survived, 32 without coverage).

## Score

thresholds: high 90, low 75, **break 92** (the measured score, floored; never lower it).

Measured on 2026-12-19 (`npx stryker run --force`, 15.8 minutes, 4 workers): 2058 mutants with a result, 1893 killed,
12 timeouts, 121 survived, 32 without coverage: **92.57** (`scripts/mutation-score.mjs` over the JSON gives the same).

| File | Score | Killed | Survived | No coverage |
|---|---|---|---|---|
| `action-result`, `api.server`, `cart-events`, `money`, `order-status`, `payment`, `csp` | 100 | 139 | 0 | 0 |
| `app/lib/api.ts` | 99.14 | 115 | 1 | 0 |
| `queries.ts` | 96.55 | 84 | 1 | 2 |
| `promise.ts` | 95.61 | 109 | 5 | 0 |
| `server/static.ts` | 95.56 | 76 (+10 timeouts) | 4 | 0 |
| `quick-lines.ts` | 95.52 | 64 | 3 | 0 |
| `server/stub.ts` (cart routes) | 95.45 | 231 | 7 | 4 |
| `search-params.ts` | 95.00 | 57 | 2 | 1 |
| `action-id.ts` | 94.12 | 16 | 1 | 0 |
| `checkout.ts` | 91.43 | 64 | 6 | 0 |
| `departments.ts` | 91.43 | 94 (+2 timeouts) | 8 | 1 |
| `dates.ts` | 90.91 | 80 | 8 | 0 |
| `cart-link.ts` | 89.47 | 51 | 5 | 1 |
| `server/stub-commerce.ts` | 89.15 | 345 | 30 | 12 |
| `server/stub-state.ts` | 89.06 | 57 | 7 | 0 |
| `cart-session.ts` | 88.33 | 53 | 5 | 2 |
| `server/stub-b2b.ts` | 88.14 | 156 | 17 | 4 |
| `shopper.ts` | 88.00 | 22 | 2 | 1 |
| `destination.ts` | 86.05 | 37 | 5 | 1 |
| `server/proxy.ts` | 86.00 | 43 | 4 | 3 |

History: 87.24 after the wave-2 model tests with the wave-1 example tests (`static.ts` 64, `proxy.ts` 70, the stub's
route and title mutants surviving); 92.57 after the exact-contract tests (`csp.test.ts`, `api.contract.test.ts`,
`api.server.test.ts`, `cart-events.ssr.test.ts`, `edges.test.ts`, `static.headers.test.ts`, `static.body.test.ts`,
`static.prop.test.ts`, `proxy.contract.test.ts`, `stub-b2b.test.ts`, `stub-routes.test.ts`, the per-click keys in
`queries.test.ts`, the self-contained route section of `stub-commerce.test.ts`, the quote's `unavailable` list and
currency in the stub model).

## Surviving mutants

Equivalent (no observable change, not killable):

- `store()` guards `typeof localStorage === "undefined"` (`cart-session.ts:13`, `shopper.ts:13`) mutated to `false` or
  `typeof ... === ""`: when storage is missing the variable is `undefined` either way, and `undefined?.getItem`
  answers the same; the `?.` -> `.` mutants on `store()?.x` only differ in a runtime without storage AND without the
  guard. The `catch {}` blocks around them are not reachable in jsdom (NoCoverage).
- `typeof window`/`document` guards (`cart-link.ts:54`, `destination.ts:56`): jsdom always has both.
- `dates.ts:17-24`: the zone-validity cache (`known`); dropping it only costs time.
- `useMemo`/`useEffect` dependency `[]` -> `["Stryker was here"]` (`action-id.ts:16`, `cart-link.ts:63`): a constant
  list, still never changing.
- `queries.ts:51/54/58`: the action id of a PUT or DELETE (`setDestination`, `selectCartDelivery`, `removeLine`):
  `callRaw` sends an `Idempotency-Key` on POST and PATCH only, so dropping it there changes nothing.
- `api.ts:67` `credentials: "same-origin"` -> `""`: the fetch stub does not read it (same-origin is the browser default).
- `proxy.ts:50` `base.protocol === "https:"`: every test BFF is plain http; `proxy.ts:59` the error message of the
  timeout (never shown); `proxy.ts:42-43` a request target `new URL` cannot parse (Node's HTTP parser rejects it first).
- `static.ts:15` `req.url ?? "/"` -> `""`: `new URL("", base)` is the same root; `static.ts:42` the brotli quality
  parameters (any quality decodes to the same bytes).
- `stub-state.ts:58` `--s.seq`: ids stay unique (just negative); `stub-state.ts:77/95` `groups.length > 0` /
  `cart.lines.length > 0` -> `true`/`>= 0`: a selected offer already implies a quote group, which implies a line.
- `stub-b2b.ts:26` `typeof quantity !== "number"` -> `false`: `Number.isInteger` refuses every non-number already;
  `stub-b2b.ts:63` `prefix.trim() === ""`: the prefix is trimmed before, so the regex already refuses a blank one;
  `stub-b2b.ts:48` the failed-cart-opening branch: the stub's `POST /carts` always succeeds (NoCoverage);
  `stub-b2b.ts:54-55` `r.status < 300` -> `<= 300` and `r?.` -> `r.`: the cart routes never answer 300 or null here.
- `stub.ts:157/174` the `$` anchor of `/carts/...` and the `^` of `/lines/...`: the cart regex's `(.*)` already takes
  the rest, and `rest` always starts with `/`.

Weak oracle or no test (real gaps, listed for the next round):

- `server/stub-commerce.ts` (30 survivors): problem titles of rarely hit errors, the optional-chaining on a cart that
  always exists, and the order's promise group when the cart has no selected offer (`stub-commerce.ts:80`).
- `server/stub-b2b.ts:15/22`: the problem title "Validation failed" and the 400 "Malformed request" title (the tests
  check the slug and status only).
- `server/proxy.ts:62`: a BFF that fails after its headers were sent (the proxy destroys the response); needs a
  socket test that breaks mid-body.
- `destination.ts:39-42`: cookie parsing fallbacks for a missing `cookieHeader`.
- `promise.ts:29/39/57/84`, `dates.ts:42/63/78`, `checkout.ts:13/25/50`, `departments.ts:18-21/46`: defaults and
  branches the properties hold for in both versions with the generators used.
