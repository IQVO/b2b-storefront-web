import { describe, expect } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { DEST_COOKIE, PREFIX_LENGTH, cleanZip, destinationCookie, destinationOf, postalPrefixOf, readDestination } from "./destination.ts";

const params = fcParams();
longPropTimeout();
// Mostly arbitrary text, but also well-formed ZIPs, so that usable destinations are common.
const anyText = fc.oneof(fc.string({ unit: "binary" }), fc.stringMatching(/^[A-Za-z0-9]{2}[A-Za-z0-9 -]{1,10}$/));

describe("destination", () => {
  it.prop([anyText], params)("postalPrefixOf is empty or exactly 3 upper-case letters/digits", (s) => {
    const p = postalPrefixOf(s);
    expect(p === "" || /^[A-Z0-9]{3}$/.test(p)).toBe(true);
  });

  it.prop([anyText], params)("postalPrefixOf is idempotent and a prefix of the normalised input", (s) => {
    const p = postalPrefixOf(s);
    expect(postalPrefixOf(p)).toBe(p);
    expect(s.toUpperCase().replace(/[^A-Z0-9]/g, "").startsWith(p)).toBe(true);
  });

  it.prop([anyText], params)("cleanZip is idempotent, at most 10 chars, only postal characters", (s) => {
    const z = cleanZip(s);
    expect(cleanZip(z)).toBe(z);
    expect(z.length).toBeLessThanOrEqual(10);
    expect(/^[A-Z0-9 -]*$/.test(z)).toBe(true);
  });

  it.prop([anyText], params)("destinationOf: null, or a destination whose prefix is the prefix of its zip", (s) => {
    const d = destinationOf(s);
    if (d === null) return;
    expect(d.prefix).toBe(postalPrefixOf(d.zip));
    expect(d.prefix).toHaveLength(PREFIX_LENGTH);
  });

  it.prop([anyText], params)("the cookie round-trips: readDestination(destinationCookie(d)) equals d", (s) => {
    const d = destinationOf(s);
    fc.pre(d !== null);
    const header = destinationCookie(d!).split(";")[0] ?? "";
    expect(readDestination(header)).toEqual(d);
    expect(readDestination(`a=1; ${header}; b=2`)).toEqual(d);
  });

  it.prop([fc.option(anyText, { nil: undefined }), anyText], params)(
    "readDestination never throws on any cookie header and only yields a usable destination",
    (a, b) => {
      for (const h of [a, `${DEST_COOKIE}=${b}`, `${DEST_COOKIE}=${encodeURIComponent(`z=${b}`)}`, `${DEST_COOKIE}=%${b}`]) {
        const d = readDestination(h);
        if (d !== null) expect(d.prefix).toBe(postalPrefixOf(d.zip));
      }
    },
  );

  it.prop([anyText], params)("the cookie carries only the prefix and the zip (no other field)", (s) => {
    const d = destinationOf(s);
    fc.pre(d !== null);
    const value = decodeURIComponent((destinationCookie(d!).split(";")[0] ?? "").slice(DEST_COOKIE.length + 1));
    expect([...new URLSearchParams(value).keys()].sort()).toEqual(["p", "z"]);
  });
});
