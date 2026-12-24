// @vitest-environment node
import { describe, expect, it } from "vitest";
import { announceCartChanged } from "./cart-events.ts";

describe("announceCartChanged without a window (SSR)", () => {
  it("does nothing on the server", () => {
    expect(typeof window).toBe("undefined");
    expect(() => announceCartChanged(3)).not.toThrow();
  });
});
