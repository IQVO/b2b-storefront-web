import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, SECURITY_HEADERS } from "./csp.ts";

// ADR 0003: the policy is a contract (e2e/security.spec.ts checks it in a browser); this pins every directive.
describe("content security policy (exact)", () => {
  it("is exactly the ADR 0003 directive list, the nonce only in script-src", () => {
    expect(contentSecurityPolicy("abc=").split("; ")).toEqual([
      "default-src 'none'",
      "script-src 'self' 'nonce-abc='",
      "style-src 'self'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "manifest-src 'self'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
    ]);
  });

  it("sends exactly the four security headers", () => {
    expect(SECURITY_HEADERS).toEqual({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
      "Cross-Origin-Opener-Policy": "same-origin",
    });
  });
});
