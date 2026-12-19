// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { serverBase, serverOpts } from "./api.server.ts";

const saved = process.env["BFF_URL"];
afterEach(() => {
  if (saved === undefined) delete process.env["BFF_URL"];
  else process.env["BFF_URL"] = saved;
});

describe("server-side BFF base", () => {
  it("defaults to the local BFF and appends /api/b2b-storefront", () => {
    delete process.env["BFF_URL"];
    expect(serverBase()).toBe("http://127.0.0.1:8080/api/b2b-storefront");
  });

  it("uses BFF_URL, dropping one trailing slash only", () => {
    process.env["BFF_URL"] = "http://bff.svc:8080/";
    expect(serverBase()).toBe("http://bff.svc:8080/api/b2b-storefront");
    process.env["BFF_URL"] = "http://bff.svc/x/";
    expect(serverBase()).toBe("http://bff.svc/x/api/b2b-storefront");
  });

  it("serverOpts forwards the cookie only when there is one, and the request's signal", () => {
    process.env["BFF_URL"] = "http://bff";
    const withCookie = new Request("http://web/cart", { headers: { cookie: "b2b_state=a" } });
    expect(serverOpts(withCookie)).toEqual({ base: "http://bff/api/b2b-storefront", cookie: "b2b_state=a", signal: withCookie.signal });
    const bare = new Request("http://web/cart");
    expect(serverOpts(bare)).toEqual({ base: "http://bff/api/b2b-storefront", signal: bare.signal });
  });
});
