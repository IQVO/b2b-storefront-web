import { describe, expect } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { contentSecurityPolicy, newNonce } from "./csp.ts";

const params = fcParams();
longPropTimeout();

describe("csp", () => {
  it.prop([fc.integer({ min: 1, max: 50 })], params)("newNonce is 128 random bits in base64, different each time", (n) => {
    const seen = new Set<string>();
    for (let i = 0; i < n; i++) {
      const v = newNonce();
      expect(v).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      seen.add(v);
    }
    expect(seen.size).toBe(n);
  });

  it.prop([fc.constant(0).map(() => newNonce())], params)("the policy is strict for any real nonce: the nonce appears once, only in script-src; nothing unsafe", (nonce) => {
    const csp = contentSecurityPolicy(nonce);
    expect(csp.split(nonce)).toHaveLength(2);
    expect(csp).toContain(`script-src 'self' 'nonce-${nonce}'`);
    expect(csp).not.toMatch(/unsafe-|\*|https?:|data:.*script/);
    const directives = csp.split("; ").map((d) => d.split(" ")[0]);
    expect(new Set(directives).size).toBe(directives.length);
    expect(directives).toEqual(expect.arrayContaining(["default-src", "script-src", "style-src", "connect-src", "frame-ancestors", "base-uri", "object-src"]));
    expect(csp).toContain("default-src 'none'");
  });
});
