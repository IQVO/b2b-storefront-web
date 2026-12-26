import { afterEach, describe, expect, it, vi } from "vitest";
import { handleError } from "../app/entry.server.tsx";
import { errorFields } from "./log.ts";
import { observe } from "./observe.ts";

const apiError = Object.assign(new Error("Customer s3cret@example.com is blocked"), { name: "ApiError", status: 500 });
const parseError = (): unknown => {
  try {
    return JSON.parse("s3cret-upstream-body");
  } catch (e) {
    return e;
  }
};
const headerError = new TypeError('Headers.append: "sid=s3cret\\u0000" is an invalid header value.');
const urlError = new Error("cannot reach http://u:s3cret@bff/x?email=s3cret");

describe("error logs never carry values", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([apiError, parseError(), headerError, urlError])("errorFields masks %#", (error) => {
    const fields = errorFields(error);
    expect(JSON.stringify(fields)).not.toContain("s3cret");
    expect(fields.error).not.toBe("");
  });

  it("keeps the status of an upstream error", () => {
    expect(errorFields(apiError).error).toBe("HTTP 500");
  });

  it("masks the SSR error log", () => {
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    handleError(parseError(), { request: new Request("http://local/") });
    const logged = out.mock.calls.map((c) => String(c[0])).join("");
    expect(logged).toContain("ssr error");
    expect(logged).not.toContain("s3cret");
  });

  it("masks the request-failed log of the server", async () => {
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const res = { headersSent: false, writeHead: vi.fn(), end: vi.fn(), once: vi.fn() };
    observe(() => Promise.reject(apiError))({ url: "/x", method: "GET", headers: {} } as never, res as never);
    await vi.waitFor(() => expect(res.end).toHaveBeenCalled());
    const logged = out.mock.calls.map((c) => String(c[0])).join("");
    expect(logged).toContain("request failed");
    expect(logged).not.toContain("s3cret");
  });
});
