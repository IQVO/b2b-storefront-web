// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveStatic } from "./static.ts";

// The GET body path of serveStatic (the header tests only send HEAD): the bytes, the 1024-byte compression edge
// and the encodings, read back and decoded (MUTATION.md listed these as weak).
let root = "";
const AT_EDGE = "a".repeat(1024);
const OVER_EDGE = "b".repeat(1025);
beforeAll(() => {
  root = resolve(mkdtempSync(join(tmpdir(), "b2b-storefront-web-static-body-")));
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "edge.js"), AT_EDGE);
  writeFileSync(join(root, "assets", "over.js"), OVER_EDGE);
  writeFileSync(join(root, "blob.bin"), OVER_EDGE);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface Got { handled: boolean; status: number; headers: Record<string, string | number>; body: Buffer }
async function get(url: string, acceptEncoding = "", method = "GET"): Promise<Got> {
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on("data", (c: Buffer) => chunks.push(c));
  const got: Got = { handled: false, status: 0, headers: {}, body: Buffer.alloc(0) };
  const res = Object.assign(sink, {
    writeHead(status: number, headers: Record<string, string | number>) {
      got.status = status;
      got.headers = headers;
      return res;
    },
  }) as unknown as ServerResponse;
  got.handled = serveStatic(root, { method, url, headers: { "accept-encoding": acceptEncoding } } as unknown as IncomingMessage, res);
  if (got.handled) await new Promise((done) => (sink.writableEnded ? done(null) : sink.once("end", () => done(null))));
  got.body = Buffer.concat(chunks);
  return got;
}

describe("serveStatic GET bodies", () => {
  it("a file of exactly 1024 bytes is sent as is with its length, whatever the browser accepts", async () => {
    const r = await get("/edge.js", "br, gzip");
    expect([r.handled, r.status, r.headers["Content-Encoding"], r.headers["Content-Length"]]).toEqual([true, 200, undefined, 1024]);
    expect(r.body.toString()).toBe(AT_EDGE);
  });

  it("one byte more is compressed: brotli when accepted, else gzip, else plain; the decoded bytes are the file", async () => {
    const br = await get("/assets/over.js", "gzip, br");
    expect([br.headers["Content-Encoding"], br.headers["Content-Length"]]).toEqual(["br", undefined]);
    expect(brotliDecompressSync(br.body).toString()).toBe(OVER_EDGE);
    const gz = await get("/assets/over.js", "gzip");
    expect(gz.headers["Content-Encoding"]).toBe("gzip");
    expect(gunzipSync(gz.body).toString()).toBe(OVER_EDGE);
    const plain = await get("/assets/over.js");
    expect([plain.headers["Content-Encoding"], plain.headers["Content-Length"]]).toEqual([undefined, 1025]);
    expect(plain.body.toString()).toBe(OVER_EDGE);
    expect(br.headers["Cache-Control"]).toBe("public, max-age=31536000, immutable");
  });

  it("a type that is not compressible is never compressed", async () => {
    const r = await get("/blob.bin", "br, gzip");
    expect([r.headers["Content-Type"], r.headers["Content-Encoding"], r.headers["Content-Length"]]).toEqual(["application/octet-stream", undefined, 1025]);
    expect(r.body.toString()).toBe(OVER_EDGE);
  });

  it("a HEAD answer has the same headers and no body; other methods, directories and missing files are not handled", async () => {
    for (const enc of ["br", "gzip", ""]) {
      const head = await get("/assets/over.js", enc, "HEAD");
      const full = await get("/assets/over.js", enc);
      expect([head.handled, head.status, head.headers]).toEqual([true, 200, full.headers]);
      expect(head.body.length).toBe(0);
    }
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) expect((await get("/edge.js", "", method)).handled).toBe(false);
    expect((await get("/assets")).handled).toBe(false);
    expect((await get("/nope.js")).handled).toBe(false);
  });
});
