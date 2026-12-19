import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { P_STATEFUL, longPropTimeout } from "~/test/fc.ts";
import { modelCoverage } from "~/test/modelCoverage.ts";
import { ApiError } from "./api.ts";
import * as q from "./queries.ts";
import { currentShopper, forgetShopper, hasShopperSession, rememberShopper } from "./shopper.ts";
import type { Shopper } from "./types.ts";

vi.mock("./queries.ts");
longPropTimeout();

// Model-based test of the shopper-session marker (fleet standard section 2). The model is the stored marker
// (string or null) plus whether the browser exposes localStorage at all (private modes and embedded views may not).
interface Model {
  stored: string | null;
  storage: boolean;
}
interface Real {
  saved: Storage;
}
type Cmd = fc.AsyncCommand<Model, Real>;

const me = (id: string): Shopper => ({ shopperId: id, email: "a@b.test", status: "ACTIVE", registeredAt: "2030-01-01T00:00:00Z", savedAddresses: [] });
const idArb = fc.constantFrom("sh-1", "sh-2", "x");
const cov = modelCoverage();

/** Invariant after every command: the marker reads exactly what the model predicts, and storage holds the model's value. */
function check(m: Model, r: Real): void {
  expect(hasShopperSession()).toBe(m.storage && m.stored !== null);
  expect(r.saved.getItem("sf.shopperId")).toBe(m.stored);
  if (!m.storage) cov.note("state: storage unavailable");
  if (m.stored !== null) cov.note("state: marked");
  if (!m.storage && m.stored !== null) cov.note("state: marked but storage unavailable");
}

/** GET /me answers: 200 remembers the BFF's id, 404/422 forget, anything else throws and changes nothing. */
class Me implements Cmd {
  readonly status: number;
  readonly id: string;
  constructor(status: number, id: string) {
    this.status = status;
    this.id = id;
  }
  check = () => true;
  async run(m: Model, r: Real): Promise<void> {
    if (this.status === 200) {
      vi.mocked(q.getMe).mockResolvedValueOnce(me(this.id));
      expect((await currentShopper())?.shopperId).toBe(this.id);
      if (m.storage) m.stored = this.id;
    } else if (this.status === 404 || this.status === 422) {
      vi.mocked(q.getMe).mockRejectedValueOnce(new ApiError(this.status, null));
      expect(await currentShopper()).toBeNull();
      if (m.storage) m.stored = null;
    } else {
      // Illegal for the marker logic: an outage is not an answer about the session, so it is thrown and the marker stays.
      const err = new ApiError(this.status, null);
      vi.mocked(q.getMe).mockRejectedValueOnce(err);
      await expect(currentShopper()).rejects.toBe(err);
    }
    expect(vi.mocked(q.getMe)).toHaveBeenCalledTimes(1);
    vi.mocked(q.getMe).mockClear();
    check(m, r);
  }
  toString = () => `Me(${this.status}${this.status === 200 ? `, ${this.id}` : ""})`;
}

class Local implements Cmd {
  readonly name: string;
  readonly f: (m: Model) => void;
  constructor(name: string, f: (m: Model) => void) {
    this.name = name;
    this.f = f;
  }
  check = () => true;
  async run(m: Model, r: Real): Promise<void> {
    this.f(m);
    // No local operation ever calls the BFF.
    expect(vi.mocked(q.getMe)).not.toHaveBeenCalled();
    check(m, r);
  }
  toString = () => this.name;
}

const commands = [
  cov.countedAsync("Me 200", idArb.map((id) => new Me(200, id))),
  cov.countedAsync("Me 404/422", fc.constantFrom(404, 422).map((s) => new Me(s, ""))),
  cov.countedAsync("Me outage", fc.constantFrom(401, 403, 429, 500, 503, 504).map((s) => new Me(s, ""))),
  cov.countedAsync("Remember", idArb.map((id) => new Local(`Remember(${id})`, (m) => {
    rememberShopper(id);
    if (m.storage) m.stored = id;
  }))),
  cov.countedAsync("Forget", fc.constant(new Local("Forget", (m) => {
    forgetShopper();
    if (m.storage) m.stored = null;
  }))),
  cov.countedAsync("ClearStorage", fc.constant(new Local("ClearStorage", (m) => {
    if (m.storage) localStorage.clear();
    if (m.storage) m.stored = null;
  }))),
  cov.countedAsync("StorageUnavailable", fc.constant(new Local("StorageUnavailable", (m) => {
    vi.stubGlobal("localStorage", undefined);
    m.storage = false;
  }))),
  cov.countedAsync("StorageBack", fc.constant(new Local("StorageBack", (m) => {
    vi.unstubAllGlobals();
    m.storage = true;
  }))),
];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  localStorage.clear();
});

describe("shopper session marker (model-based)", () => {
  it("any sequence of /me answers, remember/forget, cleared or unavailable storage: the marker is exactly the model's", async () => {
    await fc.assert(
      fc.asyncProperty(fc.commands(commands, { maxCommands: 30, size: "max" }), async (cmds) => {
        vi.unstubAllGlobals();
        vi.resetAllMocks();
        localStorage.clear();
        await fc.asyncModelRun(() => ({ model: { stored: null, storage: true }, real: { saved: localStorage } }), cmds);
      }),
      P_STATEFUL,
    );
    cov.expectReached([
      ...["Me 200", "Me 404/422", "Me outage", "Remember", "Forget", "ClearStorage", "StorageUnavailable", "StorageBack"].map((c) => `cmd: ${c}`),
      "state: storage unavailable",
      "state: marked",
      "state: marked but storage unavailable",
    ]);
  });
});
