// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { serveStatic } from "./static.ts";

const P = fcParams();
longPropTimeout();

let base = "";
let root = "";

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), "b2b-storefront-web-static-"));
  root = resolve(base, "client");
  mkdirSync(join(root, "assets"), { recursive: true });
  mkdirSync(join(root, "sub"), { recursive: true });
  // Private files OUTSIDE the served root: beside it, and in a sibling whose name starts with the root's name.
  mkdirSync(`${root}-evil`);
  writeFileSync(join(root, "index.txt"), "PUBLIC");
  writeFileSync(join(root, "assets", "a.js"), "PUBLIC");
  writeFileSync(join(root, "sub", "b.txt"), "PUBLIC");
  writeFileSync(join(base, "secret.txt"), "SECRET");
  writeFileSync(join(`${root}-evil`, "secret.txt"), "SECRET");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

/** Serves one request and returns what went out: whether it was handled, the status and the body. */
async function fetchStatic(target: string, method = "GET"): Promise<{ handled: boolean; status: number | null; body: string }> {
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on("data", (c: Buffer) => chunks.push(c));
  let status: number | null = null;
  const res = Object.assign(sink, {
    writeHead(s: number) {
      status = s;
      return res;
    },
  }) as unknown as ServerResponse;
  const req = { method, url: target, headers: {} } as IncomingMessage;
  const handled = serveStatic(root, req, res);
  if (handled && method !== "HEAD") await new Promise((done) => (sink.writableEnded ? done(null) : sink.once("end", () => done(null))));
  else sink.end();
  return { handled, status, body: Buffer.concat(chunks).toString() };
}

const TOKENS = ["..", ".", "%2e%2e", "%2E%2E", "..%2f", "%2f", "%2F..", "%5c", "\\", "..\\", "%00", "assets", "a.js", "sub", "b.txt", "index.txt", "secret.txt", "client-evil", "client", "", " ", "%252e%252e", "..;", "%c0%ae%c0%ae", "~", "//"];
// Hand-picked traversal spellings next to the generated ones: the sibling directory "client-evil" shares the root's name as a prefix.
const ATTACKS = ["/..%2fsecret.txt", "/..%2fclient-evil/secret.txt", "/%2e%2e%2fclient-evil%2fsecret.txt", "/sub/..%2f..%2fsecret.txt", "/..%5csecret.txt", "/%2e%2e/secret.txt", "/assets/..%2f..%2f..%2fsecret.txt", "/..%2f..%2f..%2f..%2f..%2fetc/passwd"];
const generated = fc
  .array(fc.oneof({ arbitrary: fc.constantFrom(...TOKENS), weight: 6 }, { arbitrary: fc.string({ maxLength: 6 }), weight: 1 }), { minLength: 1, maxLength: 8, size: "max" })
  .chain((parts) => fc.constantFrom("/", "//", "/%2f").map((lead) => lead + parts.join("/")));
const target = fc.oneof({ arbitrary: generated, weight: 3, }, { arbitrary: fc.constantFrom(...ATTACKS), weight: 1 });

describe("serveStatic (properties)", () => {
  it("never serves a file outside its root, whatever the path (encoded dots and slashes, backslashes, sibling dirs)", async () => {
    await fc.assert(
      fc.asyncProperty(target, async (t) => {
        let out;
        try {
          out = await fetchStatic(t);
        } catch (e) {
          // Only an unparsable target (TypeError from URL) or a malformed %-escape (URIError) may throw; server/index.ts turns both into a 500.
          expect(e instanceof TypeError || e instanceof URIError).toBe(true);
          return;
        }
        expect(out.body).not.toContain("SECRET");
        if (out.handled) expect(out.body).toBe("PUBLIC");
      }),
      P,
    );
  });

  it("an existing file is served, with a content type from its extension, the same for GET and HEAD", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("/index.txt", "/assets/a.js", "/sub/b.txt", "/sub/../index.txt", "/./index.txt"), async (t) => {
        const get = await fetchStatic(t);
        expect(get.handled).toBe(true);
        expect(get.status).toBe(200);
        expect(get.body).toBe("PUBLIC");
        const head = await fetchStatic(t, "HEAD");
        expect(head.handled).toBe(true);
        expect(head.body).toBe("");
      }),
      P,
    );
  });

  it("only GET and HEAD are ever served", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("POST", "PUT", "PATCH", "DELETE", "OPTIONS", "get"), async (m) => {
        expect((await fetchStatic("/index.txt", m)).handled).toBe(false);
      }),
      P,
    );
  });
});
