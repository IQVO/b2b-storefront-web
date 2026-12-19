// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveStatic } from "./static.ts";

// The exact headers serveStatic answers (type, caching, compression) for HEAD requests (no body to stream).
let root = "";
beforeAll(() => {
  root = resolve(mkdtempSync(join(tmpdir(), "b2b-storefront-web-static-headers-")));
  mkdirSync(join(root, "assets"));
  writeFileSync(join(root, "small.css"), "a{}");
  writeFileSync(join(root, "assets", "big.js"), "x".repeat(2000));
  writeFileSync(join(root, "blob.bin"), "x".repeat(2000));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function head(url: string | undefined, acceptEncoding?: string): Record<string, string | number> | null {
  let written: Record<string, string | number> | null = null;
  const res = Object.assign(new PassThrough(), {
    writeHead: (status: number, h: Record<string, string | number>) => {
      expect(status).toBe(200);
      written = h;
      return res;
    },
  }) as unknown as ServerResponse;
  const headers = acceptEncoding === undefined ? {} : { "accept-encoding": acceptEncoding };
  serveStatic(root, { method: "HEAD", url, headers } as IncomingMessage, res);
  return written;
}

describe("serveStatic headers", () => {
  it("a small file: its type, Content-Length, revalidated after 5 minutes, nosniff, Vary", () => {
    expect(head("/small.css", "br, gzip")).toEqual({
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
      Vary: "Accept-Encoding",
      "Content-Length": 3,
    });
  });

  it("a fingerprinted asset over 1 KiB: immutable, brotli when accepted, else gzip, else plain", () => {
    const base = { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff", Vary: "Accept-Encoding" };
    expect(head("/assets/big.js", "gzip, br")).toEqual({ ...base, "Content-Encoding": "br" });
    expect(head("/assets/big.js", "gzip")).toEqual({ ...base, "Content-Encoding": "gzip" });
    expect(head("/assets/big.js", "brotli, xgzip")).toEqual({ ...base, "Content-Length": 2000 });
    expect(head("/assets/big.js")).toEqual({ ...base, "Content-Length": 2000 });
  });

  it("an unknown type is octet-stream and never compressed", () => {
    expect(head("/blob.bin", "br")).toMatchObject({ "Content-Type": "application/octet-stream", "Content-Length": 2000 });
    expect(head("/blob.bin", "br")).not.toHaveProperty("Content-Encoding");
  });

  it("a request without a URL is the root directory: not served", () => {
    expect(head(undefined)).toBeNull();
  });
});
