# Property-based tests

> Fleet rule: `property-and-fuzz-testing` (TypeScript: `fast-check` with `@fast-check/vitest`).
> Run: `npm run test:prop` (or `make prop`, 2000 cases). They also run inside `npm test` and `npm run test:coverage` at the default 200 cases.

- Files: `*.prop.test.ts` next to the code, same vitest project as the unit tests (jsdom; `server/proxy.prop.test.ts` runs under node). No network, no sockets.
- Case count: `FC_RUNS` (default 200; CI job `prop-fuzz` uses 2000; `.github/workflows/fuzz-nightly.yml` uses 50000 daily and on `workflow_dispatch`). Helper: `app/test/fc.ts` (`fcParams`, `longPropTimeout`). A property that is correct but slow at nightly depth must not fail vitest's 5 s default, so every prop file calls `longPropTimeout()`.
- Memory at nightly depth: `app/lib/dates.ts` used to build a new `Intl.DateTimeFormat` on every call (several per formatted date). Each one allocates native ICU memory the JS heap does not account for, so at `FC_RUNS=10000` `promise.prop.test.ts` peaked at 15.4 GB RSS and `dates.prop.test.ts` at 7.7 GB (every other prop file 0.2-0.3 GB), and the nightly was killed by the runner (exit 143) at 50000. The fix is in production code, not in the properties: `formatter()` keeps a bounded cache (512, oldest dropped) keyed by (resolved zone, options); a formatter is immutable, so output is unchanged (`dates.test.ts` \"formatter reuse\" checks it against freshly built formatters). No property was capped or loosened; `npm run test:prop` at 50000 now peaks under 1 GB. If a new Intl-heavy property ever grows memory again, measure it per file (`FC_RUNS=10000 /usr/bin/time -l npx vitest run <file>`) before reaching for a lower `numRuns`.
- Failure output carries fast-check's `seed` and the shrunk counterexample; replay with `FC_SEED=<seed> FC_RUNS=<n> npm run test:prop`.
- A failure in the nightly run opens/comments the `harness:red` issue (job `fuzz`, via `scripts/harness/red_issue.py`) and uploads the vitest log; it never blocks a PR.

## Properties

| File | Property |
|---|---|
| `app/lib/quick-lines.prop.test.ts` | `parseLines` never throws, always returns lines or an error; **round trip** with a renderer (any separator, LF/CRLF): quantities of a repeated id add up, first-seen order kept, no errors; units conserved (`unitsOf`) and ids distinct; blank lines and `#` comments change nothing; the per-item limit error appears exactly when a summed quantity exceeds it; exactly `MAX_LINES` items pass, one more is an error; a zero quantity is refused with its line number; an unreadable row names its own 1-based line |
| `app/lib/destination.prop.test.ts` | `postalPrefixOf` is empty or exactly 3 `[A-Z0-9]`, idempotent, a prefix of the normalised input; `cleanZip` idempotent, ≤ 10 chars, postal characters only; `destinationOf` is null or self-consistent; **cookie round trip** `readDestination(destinationCookie(d)) == d` (also amid other cookies); `readDestination` never throws on any header and only yields usable destinations; the cookie carries only `p` and `z` (no personal data, hard rule 4) |
| `app/lib/search-params.prop.test.ts` | **Round trip** `paramsFromUrl(searchHref(p))` restores every filter (cursor never carried); `searchHref` never emits an empty value or `false`, keeps `0`; an override wins, `undefined` removes; `paramsFromUrl` never throws on any query string, always pins `PAGE_SIZE`, drops unknown sorts; `offsetFromUrl` is 1–6 digits or 0 |
| `app/lib/api.prop.test.ts` | `seg` round-trips and can never alter the route (`/ ? # whitespace` never survive); `query` keeps exactly the defined non-empty entries and decodes back; every non-2xx answer, whatever the body, is an `ApiError` with that status; a problem is exposed only with string `type`/`title` and numeric `status`, else `slug === ""`; a 2xx JSON body (`fc.jsonValue()`) comes back unchanged; the request goes to `API_BASE + path`, POST/PATCH always carry an `Idempotency-Key` (the caller's when given), other verbs none; `optional` resolves null for 404 only |
| `app/components/ProblemAlert.prop.test.ts` | `problemMessage` never throws and never returns a blank sentence, for `fc.anything()` and for any `ApiError` (empty/blank title or detail included); a non-`ApiError` is always the generic text |
| `app/lib/dates.prop.test.ts` | `zoneFor` idempotent and always a zone the runtime accepts (any string); every formatter is total on valid instants for any zone string and prints no `Invalid`/`NaN`; one-instant window = one day, never a range; a window shows a range exactly when the ends fall on different local days; a date-only value is a calendar day the zone cannot move; `formatHour` omits minutes iff on the hour in that zone and never emits U+202F/U+00A0 |
| `app/lib/money.prop.test.ts` | `formatMinor` total on non-negative integer minor units, two fraction digits; USD digits equal the integer minor units (no float drift, up to `MAX_SAFE_INTEGER/100`); `priceParts` recomposes (whole, cents); monotone in the amount; `formatMoney` fallback iff no money |
| `app/lib/promise.prop.test.ts` | `effectiveCharge` free at/over the threshold (boundary included), never rises with the order; `pickPromise` null iff no tiers, main = lowest charge, fastest is another tier arriving no later, **independent of the order tiers arrive in** (tier, charge, window), cheapest charge never rises with the order; `hideDominatedOffers` returns an order-preserving subsequence, never hides everything, keeps the selected offer, idempotent, permutation invariant, never hides/is hidden by an unknown charge, no survivor beaten on every axis by another |
| `app/lib/order-checkout.prop.test.ts` | `trackStep` is −1 or a valid step, −1 for every stopped status, independent of package order, last step only when every package is delivered; `statusLabel` words capitalised, nothing lost; `canRequestCancel` locked statuses; `outcomeMessage` non-null exactly for the four non-success end states (FAILED names its code); `isInDoubt`; `offerById` finds an offer iff quoted; `reviewGroups` total, one group per session group / cart selection, session lines only from the session in `lineNos` order |
| `app/lib/departments.prop.test.ts` | `departments` roots only (buyable ones when any); `breadcrumb` terminates on any, even cyclic, tree within 8 steps and ends at the asked category; `categoryNames` tree wins; `departmentSlug`/`illustrationFor` find an illustration for any name holding all slug words and only ever yield `/media/departments/*.svg`; `mediaSrc` same-origin mapping; `priceBand` parses `<N`, `A-B`, `A+` with exact bounds and rejects everything else; `isCartId` equals the BFF id format exactly (128 pass, 129 fail); `cartIdSearch` carries every `cartId` occurrence in order and nothing else; `lineCount` is the unit sum |
| `app/lib/cart-session.prop.test.ts` | **Model-based** (`fc.commands` + `asyncModelRun`, in-memory fake BFF behind a mocked `queries.ts`): any sequence of add / read / sign in-out / cart closed or expired upstream / cart id lost or adopted locally / second cart opened by another tab. After every step: `addToCart` never makes a second cart when an open one exists and makes exactly one when none does, loses no quantity, leaves the used cart remembered; `currentCart` never creates, never returns a non-OPEN cart, forgets a stale id, picks the oldest open cart of the shopper; GET /carts is never called without a shopper session |
| `app/csp.prop.test.ts` | `newNonce` is 128 random bits in base64 and never repeats; for any real nonce the policy contains it exactly once, only in `script-src`, no `unsafe-*`, no wildcard or external origin, no duplicate directive, `default-src 'none'` |
| `server/proxy.prop.test.ts` | **SSRF**: for any request target (arbitrary text, absolute URLs, `//host`, `\\host`, `/\host`, `@host`, dot-segments) the proxy either answers 400 `invalid-request-target` and dials nothing, or dials exactly the configured BFF origin with a root-relative path with no whitespace/control character; a target naming its own authority (`//h`, `http://h`, `https://h`) is always refused, never rewritten onto the BFF; a plain path+query is forwarded unchanged; hop-by-hop headers and the browser's `Host` never reach the BFF, every other header does |

## Mutation check

Each property was checked by breaking the code under test, seeing it fail and shrink, and reverting (54 mutants, script not committed): 51 killed (50 at the PR default of 200 runs, one needs more cases, see below), 3 survivors are equivalent:

| Mutation | Killed by (shrunk counterexample) |
|---|---|
| `parseLines`: repeated id replaces instead of adds | two lines `0`, `0` |
| `parseLines`: `quantity < 0` instead of `< 1` | `["0", "0", 99]` |
| `parseLines`: `>= MAX_LINES` | 50 distinct items |
| `postalPrefixOf`: 4 characters / no upper-casing | `"00aa"`, `"aa000-"` |
| `destinationCookie`: extra field | any usable ZIP |
| `paramsFromUrl`: unvalidated sort / offset `{1,7}` / empty values kept | `"\u0000"`, `"0000005"`, `{categoryId: ""}` |
| `seg`: `encodeURI`; `query`: keeps `""`; PATCH without key; `optional` swallows any ApiError; problem without title check | `"/"`, `{" ": ""}`, `PATCH`, status 300, `{type: "", status: 0}` |
| `problemMessage`: `??` instead of first non-blank | `{type: "", title: "", status: 0}` |
| `formatPlaced`/`formatDay`: zone applied to a date-only value; `formatRange` compares instants not days; `formatHour` always shows minutes | `("1971-01-01", "America/Sao_Paulo")`, 1 ms apart, `00:00 UTC` |
| `priceParts`: `/ 10`; `formatMoney` falsy amount | `(1, "USD")`, `{amountMinor: 0}` |
| `effectiveCharge`: `>` instead of `>=` | order equal to the threshold |
| `pickPromise`: highest charge wins; no tie-break on speed; `hideDominatedOffers`: unknown charge hides, selected not kept, ignores latest day | tiers listed in the other order |
| `trackStep`: no stop check; `some` instead of `every` delivered; `CANCELLED` unlocked | `("RETURNED", [])`, `("CREATED", ["DELIVERED","LABELLED"])`, `"CANCELLED"` |
| `outcomeMessage`: `EXPIRED` unmapped; `reviewGroups` drops first line; `isInDoubt` without `AUTHORIZING` | those states |
| `breadcrumb`: depth 9; `priceBand`: max not `N-1`; `departments`: buyable `> 1` | self-parented category, `<1`, count 0 vs 1 |
| `isCartId`: 129 allowed; `cartIdSearch`: first occurrence only; `lineCount` counts lines | 129 characters, repeated `cartId` |
| `currentCart`: returns a non-OPEN cart; stale id kept; `addToCart` always creates / does not remember; lists without a shopper session; takes the newest open cart | `add, closeCart, currentCart`; `remember(unknown), currentCart`; `add, add`; `add`; `add` (listing anonymously); `signIn, otherTab, otherTab, currentCart` (this last one needs ≥ 1000 runs to be found, always found in the 2000-run CI job) |
| CSP: nonce missing / `unsafe-inline` / 8-byte nonce | any nonce |
| `proxyToBff`: authority check removed / query dropped / `Host` forwarded | `("//", "a.aa", "")`, `("", "a")`, `{host: " "}` |

Equivalent mutants (not killable): `zoneFor` with `timeZone === undefined` instead of `!timeZone` (`null` and `""` make `Intl.DateTimeFormat` throw, which the `catch` already maps to UTC); `pickPromise` without `fastest.tier === main.tier` (the same tier is always the same promised day, so `sameWindow` already hides it); `plain()` in `dates.ts` removed (this runtime's ICU prints U+0020 before AM/PM; the property asserts the absence of U+202F/U+00A0 and bites on a runtime that emits them).

## Findings (each fixed in its own commit, with the shrunk counterexample as an example-based regression test)

1. `problemMessage` rendered a **blank alert** for an `ApiError` whose problem has an empty or whitespace-only `detail`/`title` (valid per the schema; `??` only falls through on null). Shrunk: `{type: "", title: "", status: 0}`. Now the first non-blank of detail, title, else the generic text.
2. `pickPromise` depended on the **order the BFF lists the tiers in** when two tiers arrive in the same window: the "fastest" line showed whichever came first, charge unknown or not (`[SAME_DAY (no charge), TWO_DAY ($5)]` vs the reverse). Ties now end on the charge, then the tier's speed, for both lines.
3. `cleanZip` was **not idempotent**: it trimmed, then cut at 10 characters, which could leave a trailing space (`"AAa0a0--  A"` → `"AAA0A0--  "`), so the `sf_dest` cookie read back as a different `zip` than the one saved. Now trims after the cut.

## Observations (not changed; contract or behavior decisions for the owners)

- `formatDay`, `arriving` & co. throw `RangeError: Invalid time value` for an unparseable ISO string; they trust the BFF's RFC 3339 (the properties use valid instants for any zone string). A single bad `deliverByEarliest` from the BFF would crash the page render (route error boundary) rather than hide the promise.
- `formatMinor`/`priceParts` assume exponent 2 (documented): `JPY 500` prints `¥5`; an ill-formed currency code throws `RangeError`; a negative amount loses its sign in `priceParts` (`-150` → `$1.50`); `NaN` prints `$NaN`. The BFF only sends non-negative USD minor units today.
- `callRaw` throws a plain `SyntaxError` (not an `ApiError`) for a 2xx answer whose body is not JSON (e.g. an HTML page from a misconfigured gateway). `guarded` still turns it into the generic message, but loaders surface it as an untyped error.
- `parseLines` with an absurd quantity (`99999999999999999999`) loses precision (`1e20`) before the limit error; the error is still raised, so no harm.

## Not covered, and why

- Route modules (`app/routes/*.tsx`), `SiteHeader`, `ProductCard`, `Price`, `PaymentFields`, `DeliveryPromise` and the other components: markup and routing with no pure logic beyond what the example tests pin; no DOM snapshots against random data.
- `useActionId` / `useRenewedActionId`: tiny React-state hooks (one `crypto.randomUUID()` each); the example tests cover the contract.
- `server/stub*.ts`: a test double of the BFF, not production code; its own contract tests pin it.
- `app/lib/queries.ts`: URL assembly is covered through `seg`/`query`; the wrappers are one-liners over `call`.
