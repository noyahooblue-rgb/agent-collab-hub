import { describe, expect, it } from "vitest";
import {
  categoryToStrategyBucket,
  evaluatePatrolAlerts,
  getLocalHour,
  isQuietHours,
  parsePatrolConfig,
} from "../../src/patrol.ts";
import type { Env, JobRow, WebhookHealthRow } from "../../src/types.ts";
import { signWebhookPayload, verifyWebhookSignature } from "../../src/webhook.ts";

function makeJob(overrides: Partial<JobRow> = {}): JobRow {
  return {
    id: "job00001",
    title: "测试任务",
    details: "虚构正文",
    links: "[]",
    status: "queued",
    project: "星图",
    milestone: "1.0",
    from_member: "zhixia",
    to_member: "xiaoman",
    to_role: null,
    type: "task",
    reply_to: null,
    priority: "normal",
    auto_ok: 0,
    steps: '["步骤一"]',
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
    created_at: "2026-01-01T10:00:00.000Z",
    updated_at: "2026-01-01T10:00:00.000Z",
    ...overrides,
  };
}

describe("webhook HMAC-SHA256 signing & replay verification", () => {
  const secret = "fictional-webhook-secret-for-unit-test";
  const rawBody = JSON.stringify({ event: "patrol.alert", entity_key: "job00001" });

  it("verifies valid signature within replay tolerance window", async () => {
    const ts = 1767261600; // 2026-01-01T10:00:00Z
    const sig = await signWebhookPayload(rawBody, secret, ts);
    expect(sig).toMatch(/^sha256=[0-9a-f]{64}$/);

    const ok = await verifyWebhookSignature({
      rawBody,
      secret,
      signatureHeader: sig,
      timestampHeader: String(ts),
      nowSeconds: ts + 120,
      toleranceSeconds: 300,
    });
    expect(ok).toEqual({ ok: true, timestamp: ts });
  });

  it("rejects expired or far-future timestamps to prevent replay attacks", async () => {
    const ts = 1767261600;
    const sig = await signWebhookPayload(rawBody, secret, ts);

    const expired = await verifyWebhookSignature({
      rawBody,
      secret,
      signatureHeader: sig,
      timestampHeader: String(ts),
      nowSeconds: ts + 301,
      toleranceSeconds: 300,
    });
    expect(expired).toEqual({ ok: false, reason: "timestamp_expired" });

    const future = await verifyWebhookSignature({
      rawBody,
      secret,
      signatureHeader: sig,
      timestampHeader: String(ts + 400),
      nowSeconds: ts,
      toleranceSeconds: 300,
    });
    expect(future).toEqual({ ok: false, reason: "timestamp_expired" });
  });

  it("rejects tampered payload, wrong secret, and malformed headers", async () => {
    const ts = 1767261600;
    const sig = await signWebhookPayload(rawBody, secret, ts);

    const tampered = await verifyWebhookSignature({
      rawBody: rawBody + " ",
      secret,
      signatureHeader: sig,
      timestampHeader: String(ts),
      nowSeconds: ts,
    });
    expect(tampered).toEqual({ ok: false, reason: "signature_mismatch" });

    const wrongSecret = await verifyWebhookSignature({
      rawBody,
      secret: "other-secret",
      signatureHeader: sig,
      timestampHeader: String(ts),
      nowSeconds: ts,
    });
    expect(wrongSecret).toEqual({ ok: false, reason: "signature_mismatch" });

    const missing = await verifyWebhookSignature({
      rawBody,
      secret,
      signatureHeader: null,
      timestampHeader: String(ts),
      nowSeconds: ts,
    });
    expect(missing).toEqual({ ok: false, reason: "missing_headers" });

    const badFormat = await verifyWebhookSignature({
      rawBody,
      secret,
      signatureHeader: "md5=1234",
      timestampHeader: String(ts),
      nowSeconds: ts,
    });
    expect(badFormat).toEqual({ ok: false, reason: "invalid_signature_format" });
  });
});

describe("patrol night rule & alert classification", () => {
  it("evaluates overnight quiet hours accurately across timezones", () => {
    // 2026-01-01T15:30:00Z == 23:30 Asia/Shanghai
    expect(getLocalHour("2026-01-01T15:30:00.000Z", "UTC")).toBe(15);
    expect(getLocalHour("2026-01-01T15:30:00.000Z", "Asia/Shanghai")).toBe(23);

    expect(isQuietHours("2026-01-01T15:30:00.000Z", "Asia/Shanghai", 23, 8)).toBe(true);
    expect(isQuietHours("2026-01-01T15:30:00.000Z", "UTC", 23, 8)).toBe(false);

    // 2026-01-01T23:30:00Z == 07:30 Asia/Shanghai (still quiet); 00:00Z == 08:00 (daytime)
    expect(isQuietHours("2026-01-01T23:30:00.000Z", "Asia/Shanghai", 23, 8)).toBe(true);
    expect(isQuietHours("2026-01-02T00:00:00.000Z", "Asia/Shanghai", 23, 8)).toBe(false);

    // Equal start/end disables quiet hours
    expect(isQuietHours("2026-01-01T23:30:00.000Z", "UTC", 0, 0)).toBe(false);
  });

  it("classifies all four patrol alert categories and maps to three-bucket strategy", () => {
    const now = "2026-01-01T12:00:00.000Z";
    const config = parsePatrolConfig({
      PATROL_QUEUE_HELD_MINUTES: "30",
      PATROL_DELIVERY_FAIL_THRESHOLD: "2",
      PATROL_FAILURE_WINDOW_MINUTES: "60",
    } as Env);

    const jobs: JobRow[] = [
      // stuck: blocked
      makeJob({
        id: "blk00001",
        title: "数据库迁移权限排查",
        status: "blocked",
        block_reason: "缺少接口文档",
        block_waiting_on: "azhan",
        updated_at: "2026-01-01T11:55:00.000Z",
      }),
      // stuck: expired lease in_progress
      makeJob({
        id: "exp00001",
        title: "导出报表缓存刷新",
        status: "in_progress",
        claimed_by: "xiaoman",
        lease_expires_at: "2026-01-01T11:50:00.000Z",
        updated_at: "2026-01-01T11:20:00.000Z",
      }),
      // NOT stuck: active lease in_progress
      makeJob({
        id: "ok000001",
        title: "前端侧边栏样式优化",
        status: "in_progress",
        claimed_by: "xiaoman",
        lease_expires_at: "2026-01-01T12:20:00.000Z",
        updated_at: "2026-01-01T11:50:00.000Z",
      }),
      // queue_held: queued for 45 min (>= 30)
      makeJob({
        id: "qhd00001",
        title: "支付回调签名验证",
        status: "queued",
        updated_at: "2026-01-01T11:15:00.000Z",
      }),
      // NOT queue_held: queued for 10 min (< 30)
      makeJob({
        id: "qok00001",
        title: "日志脱敏规则补充",
        status: "queued",
        updated_at: "2026-01-01T11:50:00.000Z",
      }),
      // awaiting_approval: ruling_request
      makeJob({
        id: "rul00001",
        title: "发布窗口裁定申请",
        status: "queued",
        type: "ruling_request",
        updated_at: "2026-01-01T11:55:00.000Z",
      }),
      // delivery_failing: 2 recent failed jobs
      makeJob({ id: "fal00001", status: "failed", updated_at: "2026-01-01T11:40:00.000Z" }),
      makeJob({ id: "fal00002", status: "failed", updated_at: "2026-01-01T11:50:00.000Z" }),
    ];

    const webhookHealth: WebhookHealthRow = {
      id: 1,
      consecutive_failures: 2,
      last_error: "HTTP 503",
      last_failure_at: "2026-01-01T11:55:00.000Z",
      last_success_at: null,
      updated_at: "2026-01-01T11:55:00.000Z",
    };

    const alerts = evaluatePatrolAlerts(jobs, webhookHealth, config, now);
    const keys = alerts.map((a) => `${a.entity_key}:${a.category}`).sort();

    expect(keys).toEqual([
      "blk00001:stuck",
      "exp00001:stuck",
      "qhd00001:queue_held",
      "queue:delivery_failures:delivery_failing",
      "rul00001:awaiting_approval",
      "webhook:outbound:delivery_failing",
    ]);

    expect(categoryToStrategyBucket("awaiting_approval")).toBe("needs_decision");
    expect(categoryToStrategyBucket("queue_held")).toBe("waiting_too_long");
    expect(categoryToStrategyBucket("stuck")).toBe("stuck");
    expect(categoryToStrategyBucket("delivery_failing")).toBe("stuck");
  });
});
