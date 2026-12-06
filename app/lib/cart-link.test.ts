import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api.ts";
import { adoptLinkedCart, isCartId, stripCartIdParam } from "./cart-link.ts";
import { readCartId, rememberCartId } from "./cart-session.ts";
import * as q from "./queries.ts";
import type { Cart } from "./types.ts";

vi.mock("./queries.ts");
const cart = (id: string, state = "OPEN"): Cart => ({ cartId: id, state, lines: [{ catalogItemId: "i", quantity: 1 }], version: 1 });
const problem = (status: number) => new ApiError(status, { type: "/problems/x", title: "x", status });
const req = (query: string) => new Request(`http://web.test/checkout${query}`);

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("isCartId (the BFF's composition.ValidID: ^[A-Za-z0-9][A-Za-z0-9._-]*$, 1 to 128 characters)", () => {
  it.each(["c1", "cart-1", "cart_1", "01HZX.9-a_B", "a", "9", "a".repeat(128)])("accepts %s", (id) => {
    expect(isCartId(id)).toBe(true);
  });
  it.each([
    "",
    " ",
    "-cart",
    ".cart",
    "_cart",
    "car t",
    "cart/1",
    "../cart",
    "cart?x=1",
    "cart#1",
    "cart%2F1",
    "cart\n",
    "cart\u00e9",
    "<script>alert(1)</script>",
    "a".repeat(129),
  ])("rejects %j", (id) => {
    expect(isCartId(id)).toBe(false);
  });
});

describe("adoptLinkedCart", () => {
  it("does nothing without a cartId parameter, so the page keeps reading its own cart", async () => {
    rememberCartId("mine");
    expect(await adoptLinkedCart(req(""))).toEqual({ linked: false });
    expect(await adoptLinkedCart(req("?other=1"))).toEqual({ linked: false });
    expect(q.getCart).not.toHaveBeenCalled();
    expect(readCartId()).toBe("mine");
  });

  it("loads the linked cart from the BFF, adopts it as the current cart and replaces the visitor's own", async () => {
    rememberCartId("mine");
    vi.mocked(q.getCart).mockResolvedValue(cart("agent-1"));
    expect(await adoptLinkedCart(req("?cartId=agent-1"))).toEqual({ linked: true, cart: cart("agent-1") });
    expect(q.getCart).toHaveBeenCalledExactlyOnceWith("agent-1");
    expect(readCartId()).toBe("agent-1");
  });

  it.each(["", "-x", "a b", "../x", "a/b", "x%00", "a".repeat(129), "<b>"])("a malformed id %j reaches no BFF call and leaves the visitor's cart alone", async (bad) => {
    rememberCartId("mine");
    expect(await adoptLinkedCart(req(`?cartId=${encodeURIComponent(bad)}`))).toEqual({ linked: true, cart: null });
    expect(q.getCart).not.toHaveBeenCalled();
    expect(q.listCarts).not.toHaveBeenCalled();
    expect(readCartId()).toBe("mine");
  });

  it("treats a repeated parameter as malformed rather than picking one", async () => {
    expect(await adoptLinkedCart(req("?cartId=a1&cartId=b2"))).toEqual({ linked: true, cart: null });
    expect(q.getCart).not.toHaveBeenCalled();
  });

  it.each([404, 422])("an unknown cart (%s) is no cart: nothing is adopted and the visitor's cart is not substituted", async (status) => {
    rememberCartId("mine");
    vi.mocked(q.getCart).mockRejectedValue(problem(status));
    expect(await adoptLinkedCart(req("?cartId=gone-1"))).toEqual({ linked: true, cart: null });
    expect(readCartId()).toBe("mine");
    expect(q.listCarts).not.toHaveBeenCalled();
  });

  it("a cart that is no longer open is no cart and is not adopted", async () => {
    rememberCartId("mine");
    vi.mocked(q.getCart).mockResolvedValue(cart("old-1", "CHECKED_OUT"));
    expect(await adoptLinkedCart(req("?cartId=old-1"))).toEqual({ linked: true, cart: null });
    expect(readCartId()).toBe("mine");
  });

  it("propagates an outage instead of showing another cart, and adopts nothing", async () => {
    rememberCartId("mine");
    vi.mocked(q.getCart).mockRejectedValue(problem(503));
    await expect(adoptLinkedCart(req("?cartId=agent-1"))).rejects.toBeInstanceOf(ApiError);
    expect(readCartId()).toBe("mine");
  });

  it("never puts the id into the console", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    vi.mocked(q.getCart).mockResolvedValueOnce(cart("secret-cart-9")).mockRejectedValueOnce(problem(404));
    await adoptLinkedCart(req("?cartId=secret-cart-9"));
    await adoptLinkedCart(req("?cartId=secret-cart-9"));
    await adoptLinkedCart(req("?cartId=bad%20id"));
    for (const s of spies) {
      expect(s).not.toHaveBeenCalled();
      s.mockRestore();
    }
  });
});

describe("stripCartIdParam", () => {
  it("replaces the history entry without the parameter, keeping the other parameters, the hash and the history state", () => {
    window.history.replaceState({ idx: 3 }, "", "/cart?cartId=agent-1&utm=x#top");
    const before = window.history.length;
    stripCartIdParam();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/cart?utm=x#top");
    expect(window.history.state).toEqual({ idx: 3 });
    expect(window.history.length).toBe(before);
  });

  it("leaves a URL without the parameter untouched", () => {
    window.history.replaceState(null, "", "/checkout");
    const spy = vi.spyOn(window.history, "replaceState");
    stripCartIdParam();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("strips a malformed value too", () => {
    window.history.replaceState(null, "", "/checkout?cartId=%3Cb%3E");
    stripCartIdParam();
    expect(window.location.search).toBe("");
  });
});
