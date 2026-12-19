// @vitest-environment node
import { createServer, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { proxyToBff } from "./proxy.ts";

// Exact answers of the dev proxy that StrykerJS showed no test pinned (MUTATION.md): the refusal's body and type,
// the hop-by-hop filter on the RESPONSE headers, and the problem titles of an unreachable or slow BFF.
let bff: Server;
let proxy: Server;
let port = 0;

beforeAll(async () => {
  bff = createServer((_r, s) => {
    s.writeHead(201, { "Content-Type": "application/json", "X-Upstream": "yes", "Proxy-Connection": "keep-alive", Trailer: "x-sum", Upgrade: "h2c" });
    s.end('{"ok":true}');
  });
  await new Promise<void>((done) => bff.listen(0, "127.0.0.1", done));
  const bffBase = `http://127.0.0.1:${(bff.address() as AddressInfo).port}`;
  proxy = createServer((req, res) => proxyToBff(bffBase, req, res));
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  port = (proxy.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise<void>((done) => proxy.close(() => done()));
  await new Promise<void>((done) => bff.close(() => done()));
});

/** One raw HTTP/1.1 exchange: status line, lower-cased headers and body. */
function raw(target: string, to = port): Promise<{ status: string; headers: Record<string, string>; body: string }> {
  return new Promise((resolve, reject) => {
    const sock = connect(to, "127.0.0.1");
    let data = "";
    sock.on("connect", () => sock.write(`GET ${target} HTTP/1.1\r\nHost: b2b.localhost\r\nConnection: close\r\n\r\n`));
    sock.on("data", (c) => (data += c.toString()));
    sock.on("error", reject);
    sock.on("close", () => {
      const [head = "", ...rest] = data.split("\r\n\r\n");
      const [status = "", ...lines] = head.split("\r\n");
      const headers = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf(":")).toLowerCase(), l.slice(l.indexOf(":") + 1).trim()]));
      resolve({ status, headers, body: rest.join("\r\n\r\n") });
    });
  });
}

describe("proxyToBff exact answers", () => {
  it("refuses a request target with its own authority with exactly the invalid-request-target problem", async () => {
    const r = await raw("//attacker.example/x");
    expect(r.status).toBe("HTTP/1.1 400 Bad Request");
    expect(r.headers["content-type"]).toBe("application/problem+json");
    expect(r.body).toContain(JSON.stringify({ type: "/problems/invalid-request-target", title: "Invalid request target", status: 400 }));
  });

  it("relays the BFF's status and headers but drops the hop-by-hop ones", async () => {
    const r = await raw("/api/b2b-storefront/carts");
    expect(r.status).toBe("HTTP/1.1 201 Created");
    expect(r.headers["x-upstream"]).toBe("yes");
    expect(r.headers["content-type"]).toBe("application/json");
    for (const hop of ["proxy-connection", "trailer", "upgrade"]) expect(r.headers[hop]).toBeUndefined();
    expect(r.body).toContain('{"ok":true}');
  });

  it("names the failure: 503 'The store is temporarily unavailable', 504 'The store took too long to answer'", async () => {
    const dead = createServer((req, res) => proxyToBff("http://127.0.0.1:1", req, res));
    await new Promise<void>((done) => dead.listen(0, "127.0.0.1", done));
    const down = await raw("/api/b2b-storefront/carts", (dead.address() as AddressInfo).port);
    expect(down.body).toContain(JSON.stringify({ type: "/problems/upstream-unavailable", title: "The store is temporarily unavailable", status: 503 }));
    await new Promise<void>((done) => dead.close(() => done()));

    const slow = createServer((_r, s) => setTimeout(() => s.end("{}"), 300));
    await new Promise<void>((done) => slow.listen(0, "127.0.0.1", done));
    const front = createServer((req, res) => proxyToBff(`http://127.0.0.1:${(slow.address() as AddressInfo).port}`, req, res, { defaultMs: 50 }));
    await new Promise<void>((done) => front.listen(0, "127.0.0.1", done));
    const late = await raw("/api/b2b-storefront/carts", (front.address() as AddressInfo).port);
    expect(late.status).toBe("HTTP/1.1 504 Gateway Timeout");
    expect(late.body).toContain(JSON.stringify({ type: "/problems/gateway-timeout", title: "The store took too long to answer", status: 504 }));
    await new Promise<void>((done) => front.close(() => done()));
    slow.closeAllConnections();
    await new Promise<void>((done) => slow.close(() => done()));
  });
});
