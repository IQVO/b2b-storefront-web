import { act, cleanup, renderHook, type RenderHookResult } from "@testing-library/react";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { P_STATEFUL, longPropTimeout } from "~/test/fc.ts";
import { modelCoverage } from "~/test/modelCoverage.ts";
import { useActionId, useRenewedActionId } from "./action-id.ts";

longPropTimeout();

// Model-based tests (fast-check commands) of the two per-click Idempotency-Key hooks (CLAUDE.md hard rule 3).

// --- useActionId ---------------------------------------------------------------------------------------------
interface KeyModel {
  inFlight: string | null; // the key of the action in flight
  used: Set<string>; // every key handed out so far
}
interface KeyReal {
  hook: RenderHookResult<ReturnType<typeof useActionId>, unknown>;
  api: ReturnType<typeof useActionId>; // the object of the first render
}
type KeyCmd = fc.Command<KeyModel, KeyReal>;
const keyCov = modelCoverage();

/** A click, or a retry of the failed click: the same key while one is in flight, else a never-used one. */
class Current implements KeyCmd {
  check = () => true;
  run(m: KeyModel, r: KeyReal): void {
    const key = r.hook.result.current.current();
    if (m.inFlight === null) {
      keyCov.note("state: new action");
      expect(m.used.has(key)).toBe(false);
      expect(key).toMatch(/^[0-9a-f-]{36}$/);
      m.used.add(key);
      m.inFlight = key;
    } else {
      keyCov.note("state: retry");
      expect(key).toBe(m.inFlight);
    }
  }
  toString = () => "Current";
}

/** The action succeeded: the next click gets a new key. */
class Reset implements KeyCmd {
  check = () => true;
  run(m: KeyModel, r: KeyReal): void {
    act(() => r.hook.result.current.reset());
    m.inFlight = null;
  }
  toString = () => "Reset";
}

/** The page re-renders: the hook's object is the same (stable for effect deps) and keeps the key in flight. */
class Rerender implements KeyCmd {
  check = () => true;
  run(m: KeyModel, r: KeyReal): void {
    r.hook.rerender();
    expect(r.hook.result.current).toBe(r.api);
    if (m.inFlight !== null) expect(r.hook.result.current.current()).toBe(m.inFlight);
  }
  toString = () => "Rerender";
}

// --- useRenewedActionId --------------------------------------------------------------------------------------
interface RenewModel {
  id: string;
  seen: unknown; // the last result the hook saw
  ids: Set<string>;
}
interface RenewReal {
  hook: RenderHookResult<string, { r: unknown }>;
}
type RenewCmd = fc.Command<RenewModel, RenewReal>;
const renewCov = modelCoverage();

const SAME = Symbol("same result again");
/** The form re-renders with the action's result: a failure (falsy), a success object, or the same result again. */
class Result implements RenewCmd {
  readonly r: unknown;
  constructor(r: unknown) {
    this.r = r;
  }
  check = () => true;
  run(m: RenewModel, real: RenewReal): void {
    const r = this.r === SAME ? m.seen : this.r;
    real.hook.rerender({ r });
    expect(real.hook.result.current).toMatch(/^[0-9a-f-]{36}$/); // always a real key, from the first render on
    const renewed = r !== m.seen && Boolean(r);
    if (renewed) {
      renewCov.note("state: renewed");
      expect(real.hook.result.current).not.toBe(m.id);
      expect(m.ids.has(real.hook.result.current)).toBe(false);
      m.id = real.hook.result.current;
      m.ids.add(m.id);
    } else {
      renewCov.note(r ? "state: same success again" : "state: failed or idle");
      expect(real.hook.result.current).toBe(m.id);
    }
    m.seen = r;
  }
  toString = () => `Result(${this.r === SAME ? "same" : JSON.stringify(this.r) ?? String(this.r)})`;
}

describe("action id (model-based)", () => {
  it("useActionId: one key per user action. Retries reuse it, reset() renews it, re-renders keep it, and no key is used by two actions", async () => {
    const cmds = [
      keyCov.counted("Current", fc.constant(new Current())),
      keyCov.counted("Current", fc.constant(new Current())),
      keyCov.counted("Reset", fc.constant(new Reset())),
      keyCov.counted("Rerender", fc.constant(new Rerender())),
    ];
    await fc.assert(
      fc.property(fc.commands(cmds, { maxCommands: 30, size: "max" }), (c) => {
        const hook = renderHook(() => useActionId());
        try {
          fc.modelRun(() => ({ model: { inFlight: null, used: new Set<string>() }, real: { hook, api: hook.result.current } }), c);
        } finally {
          cleanup(); // unmount AND detach the container every case (PBT.md "Nightly memory")
        }
      }),
      P_STATEFUL,
    );
    keyCov.expectReached(["cmd: Current", "cmd: Reset", "cmd: Rerender", "state: new action", "state: retry"]);
  });

  it("useRenewedActionId: the id is stable across re-renders and failed submits, renewed exactly when a new success arrives", async () => {
    const result = fc.oneof(
      fc.constantFrom(undefined, null, false, 0, ""),
      fc.record({ ok: fc.constant(true), n: fc.nat(3) }),
      fc.constant(SAME),
    );
    const cmds = [renewCov.counted("Result", result.map((r) => new Result(r)))];
    await fc.assert(
      fc.property(fc.commands(cmds, { maxCommands: 25, size: "max" }), (c) => {
        const hook = renderHook(({ r }: { r: unknown }) => useRenewedActionId(r), { initialProps: { r: undefined as unknown } });
        const id = hook.result.current;
        try {
          fc.modelRun(() => ({ model: { id, seen: undefined, ids: new Set([id]) }, real: { hook } }), c);
        } finally {
          cleanup(); // unmount AND detach the container every case (PBT.md "Nightly memory")
        }
      }),
      P_STATEFUL,
    );
    renewCov.expectReached(["cmd: Result", "state: renewed", "state: same success again", "state: failed or idle"]);
  });
});
