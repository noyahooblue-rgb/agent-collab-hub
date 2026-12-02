import { describe, expect, it } from "vitest";
import { computeLeaseState, parseSpaceConfig } from "../../src/space.ts";
import {
  classifyWebhookError,
  formatPublicWebhookAlertSummary,
  projectPublicAuditPayload,
  sanitizeSystemAlertSummary,
} from "../../src/space-privacy.ts";
import type { Env } from "../../src/types.ts";

describe("space-privacy unit tests", () => {
  it("projects only whitelisted audit payload keys and enum reasons", () => {
    const raw = {
      status: "done",
      from_status: "in_progress",
      to_status: "done",
      current_step: 3,
      steps_total: 4,
      eta: "2026-12-03T12:00:00Z",
      via: "auto",
      block_reason: "等待接口确认",
      block_waiting_on: "user",
      reason: "lease_held_by_other",
      // Sensitive / disallowed fields:
      close_note: "SECRET_CLOSE_NOTE",
      error: "SECRET_ERROR_STACK",
      eta_reason: "SECRET_ETA_REASON",
      details: "SECRET_DETAILS",
      result_text: "SECRET_RESULT",
      links: ["https://internal.example/doc"],
      token: "SECRET_TOKEN",
    };

    const projected = projectPublicAuditPayload(raw);
    expect(projected).toEqual({
      status: "done",
      from_status: "in_progress",
      to_status: "done",
      current_step: 3,
      steps_total: 4,
      eta: "2026-12-03T12:00:00Z",
      via: "auto",
      block_reason: "等待接口确认",
      block_waiting_on: "user",
      reason: "lease_held_by_other",
    });

    // Free-text reason must be dropped
    const freeText = projectPublicAuditPayload(
      JSON.stringify({ status: "blocked", reason: "free text containing secret info" }),
    );
    expect(freeText).toEqual({ status: "blocked" });
    expect("reason" in freeText).toBe(false);
  });

  it("sanitizes webhook failure summaries to count + HTTP status class only", () => {
    expect(classifyWebhookError("HTTP 502 Bad Gateway at https://secret.host/hook")).toBe(
      "HTTP 5xx",
    );
    expect(classifyWebhookError("HTTP 401 Unauthorized: bad secret")).toBe("HTTP 4xx");
    expect(classifyWebhookError("Request timed out after 5000ms")).toBe("timeout");
    expect(classifyWebhookError("fetch failed: DNS lookup error")).toBe("network error");

    const formatted = formatPublicWebhookAlertSummary(4, "HTTP 503 https://private.hook/abc");
    expect(formatted).toBe("Outbound webhook failed 4 consecutive times (HTTP 5xx)");
    expect(formatted).not.toContain("private.hook");

    const sanitizedLegacy = sanitizeSystemAlertSummary(
      "webhook:outbound",
      "Outbound webhook failed 3 consecutive times (last error: HTTP 500 secret-token-xyz)",
    );
    expect(sanitizedLegacy).toBe("Outbound webhook failed 3 consecutive times (HTTP 5xx)");
    expect(sanitizedLegacy).not.toContain("secret-token-xyz");
  });
});

describe("space config and lease state helpers", () => {
  it("parses space config with defaults and custom CSV values", () => {
    const emptyEnv = {} as Env;
    expect(parseSpaceConfig(emptyEnv)).toEqual({
      ownerTargets: ["user"],
      onDemandMembers: [],
      leaseExpiringMinutes: 5,
    });

    const customEnv = {
      SPACE_OWNER_TARGETS: "Owner, Approver",
      SPACE_ON_DEMAND_MEMBERS: "xiaoman, zhixia",
      SPACE_LEASE_EXPIRING_MINUTES: "10",
    } as Env;
    expect(parseSpaceConfig(customEnv)).toEqual({
      ownerTargets: ["owner", "approver"],
      onDemandMembers: ["xiaoman", "zhixia"],
      leaseExpiringMinutes: 10,
    });
  });

  it("computes lease_state boundaries accurately", () => {
    const now = "2026-12-02T12:00:00.000Z";
    expect(computeLeaseState(null, now, 5)).toBe("expired");
    expect(computeLeaseState("2026-12-02T11:59:59.000Z", now, 5)).toBe("expired");
    expect(computeLeaseState("2026-12-02T12:00:00.000Z", now, 5)).toBe("expired");
    expect(computeLeaseState("2026-12-02T12:05:00.000Z", now, 5)).toBe("expiring");
    expect(computeLeaseState("2026-12-02T12:05:01.000Z", now, 5)).toBe("ok");
  });
});
