// @vitest-environment node
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { serveStatic } from "./static.ts";

let root = "";
beforeAll(() => {
  root = resolve(mkdtempSync(join(tmpdir(), "b2b-storefront-web-static-test-")));
  writeFileSync(join(root, "a.txt"), "hello");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

const openFds = (): number => readdirSync("/dev/fd").length;

function head(): boolean {
  const res = Object.assign(new PassThrough(), { writeHead: () => res }) as unknown as ServerResponse;
  return serveStatic(root, { method: "HEAD", url: "/a.txt", headers: {} } as IncomingMessage, res);
}

describe("serveStatic", () => {
  it("a HEAD request holds no file descriptor open afterwards (regression: each one leaked a descriptor)", async () => {
    const before = openFds();
    for (let i = 0; i < 200; i++) expect(head()).toBe(true);
    await new Promise((done) => setTimeout(done, 200));
    expect(openFds() - before).toBeLessThan(20);
  });
});
