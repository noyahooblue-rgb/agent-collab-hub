import { describe, expect, it } from "vitest";
import {
  isAutoModeEnabled,
  parseAutoDailyLimit,
  parseClaimVia,
  utcDayStartIso,
} from "../../src/jobs.ts";
import type { Env } from "../../src/types.ts";
import { parseLeaseMinutes } from "../../src/utils.ts";

describe("phase 3 slice B auto-claim config helpers", () => {
  it("defaults AUTO_MODE to off (fail-closed) and only enables on 'on'", () => {
    expect(isAutoModeEnabled({} as Env)).toBe(false);
    expect(isAutoModeEnabled({ AUTO_MODE: "off" } as Env)).toBe(false);
    expect(isAutoModeEnabled({ AUTO_MODE: "true" } as Env)).toBe(false);
    expect(isAutoModeEnabled({ AUTO_MODE: "on" } as Env)).toBe(true);
    expect(isAutoModeEnabled({ AUTO_MODE: " ON " } as Env)).toBe(true);
  });

  it("parses AUTO_DAILY_LIMIT (default 5) and AUTO_LEASE_MINUTES (default 60)", () => {
    expect(parseAutoDailyLimit(undefined)).toBe(5);
    expect(parseAutoDailyLimit("")).toBe(5);
    expect(parseAutoDailyLimit("-1")).toBe(5);
    expect(parseAutoDailyLimit("abc")).toBe(5);
    expect(parseAutoDailyLimit("0")).toBe(0);
    expect(parseAutoDailyLimit("10")).toBe(10);

    expect(parseLeaseMinutes(undefined, 60)).toBe(60);
    expect(parseLeaseMinutes("90", 60)).toBe(90);
    expect(parseLeaseMinutes("0", 60)).toBe(60);
  });

  it("validates start_task via parameter and computes UTC day boundary", () => {
    expect(parseClaimVia(undefined)).toBe("manual");
    expect(parseClaimVia(null)).toBe("manual");
    expect(parseClaimVia("manual")).toBe("manual");
    expect(parseClaimVia("auto")).toBe("auto");
    expect(() => parseClaimVia("cron")).toThrow(/manual.*auto/);

    expect(utcDayStartIso("2026-12-02T15:42:11.123Z")).toBe("2026-12-02T00:00:00.000Z");
  });
});
