import { describe, expect } from "vitest";
import { it } from "@fast-check/vitest";
import * as fc from "fast-check";
import { fcParams, longPropTimeout } from "~/test/fc.ts";
import { FALLBACK_TIME_ZONE, arriving, formatDay, formatHour, formatLongDay, formatMonthDay, formatPlaced, formatRange, promiseDate, zoneFor } from "./dates.ts";

const params = fcParams();
longPropTimeout();

const ZONES = ["UTC", "America/Sao_Paulo", "America/New_York", "Asia/Kolkata", "Pacific/Chatham", "Australia/Lord_Howe", "Asia/Kathmandu", "Pacific/Kiritimati", "Europe/London"];
const zone = fc.oneof(fc.constantFrom(...ZONES), fc.string({ unit: "binary" }), fc.constantFrom(undefined, null, ""));
// Instants from 1971 to 2100, as the BFF sends them (RFC 3339, Z, millisecond precision).
const instantMs = fc.integer({ min: Date.UTC(1971, 0, 1), max: Date.UTC(2100, 0, 1) });
const iso = instantMs.map((ms) => new Date(ms).toISOString());
const isoPair = fc.tuple(instantMs, instantMs).map(([a, b]) => [new Date(Math.min(a, b)).toISOString(), new Date(Math.max(a, b)).toISOString()] as const);
const dateOnly = instantMs.map((ms) => new Date(ms).toISOString().slice(0, 10));

describe("dates", () => {
  it.prop([zone], params)("zoneFor is idempotent and always names a zone this runtime accepts", (tz) => {
    const z = zoneFor(tz);
    expect(zoneFor(z)).toBe(z);
    expect(oracleFormatter(z).resolvedOptions().timeZone).toBeTruthy(); // constructible (a bad zone throws RangeError)
    if (!tz) expect(z).toBe(FALLBACK_TIME_ZONE);
  });

  it.prop([iso, zone], params)("every single-instant formatter is total on valid instants for any zone string, and prints no Invalid/NaN", (i, tz) => {
    for (const f of [formatDay, formatLongDay, formatMonthDay, formatHour, formatPlaced]) {
      const s = f(i, tz);
      expect(s.length).toBeGreaterThan(0);
      expect(s).not.toMatch(/Invalid|NaN|undefined/);
    }
  });

  it.prop([isoPair, zone], params)("range formatters are total on any ordered window and print no Invalid/NaN", ([a, b], tz) => {
    for (const s of [formatRange(a, b, tz), promiseDate(a, b, tz), arriving(a, b, tz)]) expect(s).not.toMatch(/Invalid|NaN|undefined/);
    expect(arriving(a, b, tz).startsWith("Arriving ")).toBe(true);
  });

  it.prop([iso, zone], params)("a window of one instant is one day, never a range", (i, tz) => {
    expect(formatRange(i, i, tz)).toBe(formatDay(i, tz));
    expect(promiseDate(i, i, tz)).toBe(formatLongDay(i, tz));
    expect(arriving(i, i, tz)).not.toContain("–");
  });

  it.prop([isoPair, zone], params)("a window shows one day exactly when both ends fall on the same local day (and then it has no dash)", ([a, b], tz) => {
    const same = formatPlaced(a, tz) === formatPlaced(b, tz);
    expect(formatRange(a, b, tz).includes(" – ")).toBe(!same);
  });

  it.prop([dateOnly, zone, zone], params)("a date-only value is a calendar day: the zone never moves it", (d, tz1, tz2) => {
    expect(formatDay(d, tz1)).toBe(formatDay(d, tz2));
    expect(formatPlaced(d, tz1)).toBe(formatPlaced(d, tz2));
    const [y, m, day] = d.split("-").map(Number) as [number, number, number];
    expect(formatPlaced(d, tz1)).toContain(String(y));
    expect(formatMonthDay(d, tz1)).toContain(String(day));
    expect(m).toBeGreaterThanOrEqual(1);
  });

  it.prop([iso, fc.constantFrom(...ZONES)], params)("formatHour omits minutes iff the instant is on the hour in that zone, and has no narrow no-break space", (i, tz) => {
    const h = formatHour(i, tz);
    const parts = oracleFormatter(tz).formatToParts(new Date(i));
    const minute = parts.find((p) => p.type === "minute")?.value;
    expect(h.includes(":")).toBe(minute !== "00");
    expect(h).not.toMatch(/[\u202f\u00a0]/);
  });
});

// The oracle's own hour:minute formatter, one per zone (zoneFor and ZONES yield a finite set): a new
// Intl.DateTimeFormat per case holds native ICU memory the nightly's 50000 cases never give back (PBT.md
// "Nightly memory").
const oracleFormatters = new Map<string, Intl.DateTimeFormat>();
function oracleFormatter(tz: string): Intl.DateTimeFormat {
  let f = oracleFormatters.get(tz);
  if (f === undefined) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
    oracleFormatters.set(tz, f);
  }
  return f;
}
