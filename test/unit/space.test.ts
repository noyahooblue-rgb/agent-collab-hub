import { describe, expect, it } from "vitest";
import { computeBoardColor, computeOverdueHours, isWaitingOnPrereqJob } from "../../src/board.ts";
import { evaluatePatrolAlerts, parsePatrolConfig } from "../../src/patrol.ts";
import { computeLeaseState, parseSpaceConfig } from "../../src/space.ts";
import {
  classifyWebhookError,
  formatPublicWebhookAlertSummary,
  projectPublicAuditPayload,
  sanitizeSystemAlertSummary,
} from "../../src/space-privacy.ts";
import type { Env, JobRow } from "../../src/types.ts";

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

  it("applies red-light noise reduction for delivery/receipt/notice and waiting-on-prereq jobs", () => {
    const now = "2026-12-02T12:00:00.000Z";
    const twoHoursAgo = "2026-12-02T10:00:00.000Z";
    const patrolCfg = parsePatrolConfig({ PATROL_QUEUE_HELD_MINUTES: "30" } as Env);

    const makeRow = (overrides: Partial<JobRow>): JobRow => ({
      id: "j1",
      title: "示例",
      details: "fictional",
      links: "[]",
      status: "queued",
      project: "星图",
      milestone: "v1.0",
      from_member: "zhixia",
      to_member: "xiaoman",
      to_role: null,
      type: "task",
      reply_to: null,
      priority: "normal",
      auto_ok: 0,
      steps: null,
      current_step: 0,
      eta: null,
      claimed_by: null,
      claimed_at: null,
      lease_expires_at: null,
      block_reason: null,
      block_waiting_on: null,
      result_text: null,
      result_links: null,
      result_revisions: 0,
      closed_at: null,
      closed_by: null,
      closed_via: null,
      close_note: null,
      error: null,
      created_at: twoHoursAgo,
      updated_at: twoHoursAgo,
      ...overrides,
    });

    // Delivery / receipt / notice never trigger queue_held and never turn pink
    for (const quietType of ["delivery", "receipt", "notice"] as const) {
      const qJob = makeRow({ id: `q-${quietType}`, type: quietType, status: "queued" });
      const alerts = evaluatePatrolAlerts([qJob], null, patrolCfg, now);
      expect(alerts.filter((a) => a.category === "queue_held")).toHaveLength(0);
      expect(computeBoardColor(qJob, null, now, 30, patrolCfg.approvalTargets, ["user"])).toBe(
        "orange",
      );
    }

    // Task still triggers queue_held & pink when held > 30m
    const taskJob = makeRow({ id: "t-held", type: "task", status: "queued" });
    expect(evaluatePatrolAlerts([taskJob], null, patrolCfg, now)).toHaveLength(1);
    expect(computeBoardColor(taskJob, null, now, 30, patrolCfg.approvalTargets, ["user"])).toBe(
      "pink",
    );

    // Waiting-on-prereq (status=blocked with non-owner/non-approval block_waiting_on) does not light red or count overdue
    const prereqJob = makeRow({
      id: "t-prereq",
      type: "task",
      status: "blocked",
      block_reason: "等前置合并",
      block_waiting_on: "切片B",
    });
    expect(isWaitingOnPrereqJob(prereqJob, patrolCfg.approvalTargets, ["user"])).toBe(true);
    const prereqColor = computeBoardColor(
      prereqJob,
      null,
      now,
      30,
      patrolCfg.approvalTargets,
      ["user"],
    );
    expect(prereqColor).toBe("orange");
    expect(computeOverdueHours(prereqJob, prereqColor, now)).toBe(0);

    // Shelved job is neutral gray ("not pending") and never counts overdue
    const shelvedJob = makeRow({
      id: "t-shelved",
      type: "task",
      status: "queued",
      shelved_at: "2026-12-01T10:30:00.000Z",
    });
    const shelvedColor = computeBoardColor(
      shelvedJob,
      null,
      now,
      30,
      patrolCfg.approvalTargets,
      ["user"],
    );
    expect(shelvedColor).toBe("gray");
    expect(computeOverdueHours(shelvedJob, shelvedColor, now)).toBe(0);
  });
});
