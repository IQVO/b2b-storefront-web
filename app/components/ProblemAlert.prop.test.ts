import { describe, expect } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { ApiError } from "~/lib/api.ts";
import { problemMessage } from "./ProblemAlert.tsx";

const params = fcParams();
longPropTimeout();

const problem = fc.record(
  { type: fc.oneof(fc.string(), fc.constantFrom("/problems/session-required", "/problems/cancel-after-lock", "/problems/payment-declined")), title: fc.string(), status: fc.integer(), detail: fc.string() },
  { requiredKeys: ["type", "title", "status"] },
);

describe("problemMessage", () => {
  it.prop([fc.anything()], params)("never throws and always gives the shopper a non-blank sentence, for any thrown value", (e) => {
    expect(problemMessage(e).trim().length).toBeGreaterThan(0);
  });

  it.prop([fc.integer({ min: 100, max: 599 }), fc.option(problem, { nil: null })], params)(
    "any ApiError (with or without a problem body, even an empty title or detail) gives a non-blank message",
    (status, p) => {
      expect(problemMessage(new ApiError(status, p)).trim().length).toBeGreaterThan(0);
    },
  );

  it.prop([fc.oneof(fc.string(), fc.constant(undefined), fc.constant(null))], params)("a non-ApiError is always the generic text", (v) => {
    expect(problemMessage(v)).toBe("Something went wrong. Please try again.");
    expect(problemMessage(new Error(String(v)))).toBe("Something went wrong. Please try again.");
  });
});
