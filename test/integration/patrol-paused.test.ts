import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyWebhookSignature } from "../../src/webhook.ts";

const ROOT = resolve(process.cwd());
const WRANGLER_JS = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const DB_NAME = "agent-collab-hub-db";

const WEBHOOK_SECRET = "fictional-slice3-hmac-secret-test-only";
const TOKENS = {
  azhan: "test-s3-token-azhan-001",
  qiushui: "test-s3-token-qiushui-paused-002",
  dongqing: "test-s3-token-dongqing-disabled-003",
};

interface CapturedWebhook {
  headers: Record<string, string | undefined>;
  rawBody: string;
  body: Record<string, unknown>;
}

function sha256(val: string): string {
  return createHash("sha256").update(val, "utf8").digest("hex");
}

function runWrangler(args: string[]): string {
  return execFileSync(process.execPath, [WRANGLER_JS, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function waitForHealth(url: string, timeoutMs = 20000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) return;
    } catch {
      // keep polling
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for wrangler dev at ${url}/health`);
}

function killProc(proc: ChildProcess | null): void {
  if (!proc || proc.killed) return;
  if (process.platform === "win32" && proc.pid) {
    try {
      execFileSync("taskkill", ["/PID", String(proc.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      proc.kill();
    }
  } else {
    proc.kill("SIGTERM");
  }
}

async function startMockWebhookServer(): Promise<{
  server: Server;
  url: string;
  received: CapturedWebhook[];
  setResponseStatus: (code: number) => void;
}> {
  const received: CapturedWebhook[] = [];
  let responseStatus = 200;

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        // leave empty
      }
      received.push({
        headers: {
          "x-hub-event": req.headers["x-hub-event"] as string | undefined,
          "x-hub-delivery": req.headers["x-hub-delivery"] as string | undefined,
          "x-hub-timestamp": req.headers["x-hub-timestamp"] as string | undefined,
          "x-hub-signature": req.headers["x-hub-signature"] as string | undefined,
        },
        rawBody,
        body,
      });
      res.statusCode = responseStatus;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: responseStatus >= 200 && responseStatus < 300 }));
    });
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const addr = server.address() as AddressInfo;
  return {
    server,
    url: `http://127.0.0.1:${addr.port}/webhook`,
    received,
    setResponseStatus(code: number) {
      responseStatus = code;
    },
  };
}

function startWranglerDev(opts: {
  persistDir: string;
  port: number;
  vars: Record<string, string>;
}): ChildProcess {
  const args = [
    WRANGLER_JS,
    "dev",
    "--local",
    "--test-scheduled",
    "--persist-to",
    opts.persistDir,
    "--port",
    String(opts.port),
    "--ip",
    "127.0.0.1",
  ];
  for (const [k, v] of Object.entries(opts.vars)) {
    args.push("--var", `${k}:${v}`);
  }
  return spawn(process.execPath, args, {
    cwd: ROOT,
    stdio: "ignore",
  });
}

describe("agent-collab-hub slice 3 (Cron patrol, HMAC webhook, paused member)", () => {
  let persistDir = "";
  let sqlCounter = 0;
  let webhookMock: Awaited<ReturnType<typeof startMockWebhookServer>>;
  let devProc: ChildProcess | null = null;
  const PORT = 18788;
  const BASE_URL = `http://127.0.0.1:${PORT}`;

  function d1Exec(sql: string, targetPersistDir = persistDir): string {
    const sqlFile = join(targetPersistDir, `s3-query-${++sqlCounter}.sql`);
    writeFileSync(sqlFile, sql, "utf8");
    return runWrangler([
      "d1",
      "execute",
      DB_NAME,
      "--local",
      "--persist-to",
      targetPersistDir,
      "--file",
      sqlFile,
      "--json",
    ]);
  }

  function d1Query<T>(sql: string, targetPersistDir = persistDir): T[] {
    const raw = d1Exec(sql, targetPersistDir);
    const parsed = JSON.parse(raw) as Array<{ results: T[] }>;
    return parsed[0]?.results ?? [];
  }

  beforeAll(async () => {
    persistDir = mkdtempSync(join(tmpdir(), "agent-collab-hub-s3-"));
    webhookMock = await startMockWebhookServer();

    runWrangler([
      "d1",
      "migrations",
      "apply",
      DB_NAME,
      "--local",
      "--persist-to",
      persistDir,
    ]);

    const now = new Date().toISOString();
    d1Exec(`
      INSERT INTO members (id, display_name, roles, projects, status, created_at, updated_at) VALUES
        ('azhan', '阿栈', '["coordinator","developer"]', '["星图"]', 'active', '${now}', '${now}'),
        ('qiushui', '秋水', '["developer"]', '["星图"]', 'paused', '${now}', '${now}'),
        ('dongqing', '冬青', '["developer"]', '["星图"]', 'disabled', '${now}', '${now}');
      INSERT INTO tokens (hash, member_id, label, disabled, created_at) VALUES
        ('${sha256(TOKENS.azhan)}', 'azhan', 's3-azhan', 0, '${now}'),
        ('${sha256(TOKENS.qiushui)}', 'qiushui', 's3-qiushui', 0, '${now}'),
        ('${sha256(TOKENS.dongqing)}', 'dongqing', 's3-dongqing', 0, '${now}');
    `);

    devProc = startWranglerDev({
      persistDir,
      port: PORT,
      vars: {
        WEBHOOK_URL: webhookMock.url,
        WEBHOOK_SECRET,
        WEBHOOK_MAX_RETRIES: "2",
        WEBHOOK_RETRY_DELAY_MS: "10",
        PATROL_QUEUE_HELD_MINUTES: "30",
        PATROL_DELIVERY_FAIL_THRESHOLD: "2",
        PATROL_FAILURE_WINDOW_MINUTES: "60",
        // Disable quiet hours in the primary instance so daytime patrol & recovery are deterministic at any clock hour
        NIGHT_START_HOUR: "0",
        NIGHT_END_HOUR: "0",
        TIMEZONE: "UTC",
      },
    });
    await waitForHealth(BASE_URL);
  });

  afterAll(async () => {
    killProc(devProc);
    await new Promise<void>((r) => webhookMock.server.close(() => r()));
    if (persistDir) {
      await new Promise((r) => setTimeout(r, 300));
      rmSync(persistDir, { recursive: true, force: true });
    }
  });

  it("rejects paused member token (403) and restores access immediately when set back to active", async () => {
    async function initWith(token: string) {
      const res = await fetch(`${BASE_URL}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    }

    // paused member is rejected with 403 (distinct recoverable flag vs disabled)
    const pausedRes = await initWith(TOKENS.qiushui);
    expect(pausedRes.status).toBe(403);
    expect(pausedRes.body.error).toBe("FORBIDDEN");
    expect(pausedRes.body.details).toMatchObject({ status: "paused", recoverable: true });

    // disabled member is also rejected with 403 (recoverable: false)
    const disabledRes = await initWith(TOKENS.dongqing);
    expect(disabledRes.status).toBe(403);
    expect(disabledRes.body.error).toBe("FORBIDDEN");
    expect(disabledRes.body.details).toMatchObject({ status: "disabled", recoverable: false });

    // Restoring paused member to active restores token authentication immediately
    d1Exec(`UPDATE members SET status = 'active' WHERE id = 'qiushui';`);
    const restoredRes = await initWith(TOKENS.qiushui);
    expect(restoredRes.status).toBe(200);
    expect((restoredRes.body.result as { member: { id: string } }).member.id).toBe("qiushui");

    // Pausing again revokes access immediately
    d1Exec(`UPDATE members SET status = 'paused' WHERE id = 'qiushui';`);
    const repausedRes = await initWith(TOKENS.qiushui);
    expect(repausedRes.status).toBe(403);
  });

  it("runs Cron patrol for all 4 categories with verifiable HMAC signatures, deduplication, and recovery", async () => {
    const nowMs = Date.now();
    const oldIso = new Date(nowMs - 45 * 60_000).toISOString();
    const recentIso = new Date(nowMs - 5 * 60_000).toISOString();
    const expiredLeaseIso = new Date(nowMs - 10 * 60_000).toISOString();

    d1Exec(`
      INSERT INTO jobs (id, title, details, status, project, from_member, to_member, type, priority, block_reason, block_waiting_on, created_at, updated_at) VALUES
        ('s3stk001', '卡住单', '阻塞正文', 'blocked', '星图', 'azhan', 'azhan', 'task', 'normal', '等待外部配置', 'azhan', '${recentIso}', '${recentIso}'),
        ('s3qhd001', '积压单', '等待正文', 'queued', '星图', 'azhan', 'azhan', 'task', 'normal', NULL, NULL, '${oldIso}', '${oldIso}'),
        ('s3apr001', '裁定单', '裁定正文', 'queued', '星图', 'azhan', 'azhan', 'ruling_request', 'normal', NULL, NULL, '${recentIso}', '${recentIso}'),
        ('s3fal001', '失败单1', '失败正文', 'failed', '星图', 'azhan', 'azhan', 'delivery', 'normal', NULL, NULL, '${recentIso}', '${recentIso}'),
        ('s3fal002', '失败单2', '失败正文', 'failed', '星图', 'azhan', 'azhan', 'delivery', 'normal', NULL, NULL, '${recentIso}', '${recentIso}');
      INSERT INTO jobs (id, title, details, status, project, from_member, to_member, type, priority, claimed_by, claimed_at, lease_expires_at, created_at, updated_at) VALUES
        ('s3exp001', '租约过期单', '过期正文', 'in_progress', '星图', 'azhan', 'azhan', 'task', 'normal', 'azhan', '${oldIso}', '${expiredLeaseIso}', '${oldIso}', '${oldIso}');
    `);

    webhookMock.received.length = 0;

    // 1st Cron run -> alerts all 4 categories
    const cron1 = await fetch(`${BASE_URL}/__scheduled`);
    expect(cron1.status).toBe(200);

    const alerts1 = webhookMock.received.filter((r) => r.body.event === "patrol.alert");
    const keys1 = alerts1.map((r) => `${r.body.entity_key}:${r.body.category}`).sort();
    expect(keys1).toEqual([
      "queue:delivery_failures:delivery_failing",
      "s3apr001:awaiting_approval",
      "s3exp001:stuck",
      "s3qhd001:queue_held",
      "s3stk001:stuck",
    ]);

    // Verify HMAC-SHA256 signature & replay window on every received webhook
    for (const item of alerts1) {
      const verified = await verifyWebhookSignature({
        rawBody: item.rawBody,
        secret: WEBHOOK_SECRET,
        signatureHeader: item.headers["x-hub-signature"],
        timestampHeader: item.headers["x-hub-timestamp"],
      });
      expect(verified.ok).toBe(true);

      // Expired replay timestamp must be rejected
      const stale = await verifyWebhookSignature({
        rawBody: item.rawBody,
        secret: WEBHOOK_SECRET,
        signatureHeader: item.headers["x-hub-signature"],
        timestampHeader: item.headers["x-hub-timestamp"],
        nowSeconds: Number(item.headers["x-hub-timestamp"]) + 600,
        toleranceSeconds: 300,
      });
      expect(stale).toEqual({ ok: false, reason: "timestamp_expired" });
    }

    // 2nd Cron run immediately -> deduplicated (0 new webhooks)
    const countAfterFirst = webhookMock.received.length;
    const cron2 = await fetch(`${BASE_URL}/__scheduled`);
    expect(cron2.status).toBe(200);
    expect(webhookMock.received.length).toBe(countAfterFirst);

    // Resolve s3stk001 and s3qhd001 -> 3rd Cron run sends recovery notifications
    d1Exec(`UPDATE jobs SET status = 'done', updated_at = '${new Date().toISOString()}' WHERE id IN ('s3stk001', 's3qhd001');`);
    const cron3 = await fetch(`${BASE_URL}/__scheduled`);
    expect(cron3.status).toBe(200);

    const recoveries = webhookMock.received.slice(countAfterFirst);
    const recoveryKeys = recoveries
      .filter((r) => r.body.event === "patrol.recovery")
      .map((r) => `${r.body.entity_key}:${r.body.category}`)
      .sort();
    expect(recoveryKeys).toEqual(["s3qhd001:queue_held", "s3stk001:stuck"]);

    const resolvedRows = d1Query<{ entity_key: string; state: string; resolved_at: string | null }>(
      `SELECT entity_key, state, resolved_at FROM patrol_state WHERE entity_key IN ('s3stk001', 's3qhd001') ORDER BY entity_key ASC;`,
    );
    expect(resolvedRows).toEqual([
      expect.objectContaining({ entity_key: "s3qhd001", state: "resolved" }),
      expect.objectContaining({ entity_key: "s3stk001", state: "resolved" }),
    ]);
    expect(resolvedRows[0]?.resolved_at).toBeTruthy();
  });

  it("caps webhook retries, logs retry/failure audits, and tracks consecutive webhook failures", async () => {
    webhookMock.setResponseStatus(500);
    webhookMock.received.length = 0;

    const nowIso = new Date().toISOString();
    d1Exec(`
      INSERT INTO jobs (id, title, details, status, project, from_member, to_member, type, priority, block_reason, block_waiting_on, created_at, updated_at)
      VALUES ('s3rty001', '重试测试单', '正文', 'blocked', '星图', 'azhan', 'azhan', 'task', 'normal', '下游故障', 'azhan', '${nowIso}', '${nowIso}');
    `);

    // 1st run: 1 initial attempt + 2 retries = 3 total attempts (strictly capped)
    const cronFail1 = await fetch(`${BASE_URL}/__scheduled`);
    expect(cronFail1.status).toBe(200);
    expect(webhookMock.received.length).toBe(3);

    const auditActions = d1Query<{ action: string }>(
      `SELECT action FROM audit_events WHERE job_id = 's3rty001' AND action IN ('webhook_retry', 'webhook_failed') ORDER BY id ASC;`,
    ).map((r) => r.action);
    expect(auditActions).toEqual(["webhook_retry", "webhook_retry", "webhook_failed"]);

    // 2nd run reaches PATROL_DELIVERY_FAIL_THRESHOLD (2) on webhook_health
    await fetch(`${BASE_URL}/__scheduled`);
    const healthRows = d1Query<{ consecutive_failures: number }>(
      `SELECT consecutive_failures FROM webhook_health WHERE id = 1;`,
    );
    expect(healthRows[0]?.consecutive_failures).toBe(2);

    // 3rd run detects webhook:outbound delivery_failing in patrol_state
    await fetch(`${BASE_URL}/__scheduled`);
    const webhookFailState = d1Query<{ state: string; category: string }>(
      `SELECT state, category FROM patrol_state WHERE entity_key = 'webhook:outbound' AND category = 'delivery_failing';`,
    );
    expect(webhookFailState).toEqual([{ state: "active", category: "delivery_failing" }]);

    // Restore webhook server to 200 for cleanliness
    webhookMock.setResponseStatus(200);
  });

  it("enforces night quiet hours (pushes only urgent) and records without sending when WEBHOOK_URL is unset", async () => {
    const nightPersistDir = mkdtempSync(join(tmpdir(), "agent-collab-hub-s3-night-"));
    const nightPort = 18789;
    const nightBaseUrl = `http://127.0.0.1:${nightPort}`;
    let nightProc: ChildProcess | null = null;

    const silentPersistDir = mkdtempSync(join(tmpdir(), "agent-collab-hub-s3-silent-"));
    const silentPort = 18790;
    const silentBaseUrl = `http://127.0.0.1:${silentPort}`;
    let silentProc: ChildProcess | null = null;

    try {
      // A. Night quiet-hours test: choose [start, end) in UTC that always covers current UTC hour
      const curUtcHour = new Date().getUTCHours();
      const nightStart = String(curUtcHour);
      const nightEnd = String((curUtcHour + 2) % 24);

      runWrangler(["d1", "migrations", "apply", DB_NAME, "--local", "--persist-to", nightPersistDir]);
      const nowIso = new Date().toISOString();
      d1Exec(
        `INSERT INTO jobs (id, title, details, status, project, from_member, to_member, type, priority, block_reason, block_waiting_on, created_at, updated_at) VALUES
          ('s3nrm001', '夜间普通卡住单', '正文', 'blocked', '星图', 'azhan', 'azhan', 'task', 'normal', '普通卡住', 'azhan', '${nowIso}', '${nowIso}'),
          ('s3urg001', '夜间紧急卡住单', '正文', 'blocked', '星图', 'azhan', 'azhan', 'task', 'urgent', '紧急故障', 'azhan', '${nowIso}', '${nowIso}');`,
        nightPersistDir,
      );

      webhookMock.setResponseStatus(200);
      webhookMock.received.length = 0;

      nightProc = startWranglerDev({
        persistDir: nightPersistDir,
        port: nightPort,
        vars: {
          WEBHOOK_URL: webhookMock.url,
          WEBHOOK_SECRET,
          NIGHT_START_HOUR: nightStart,
          NIGHT_END_HOUR: nightEnd,
          TIMEZONE: "UTC",
        },
      });
      await waitForHealth(nightBaseUrl);

      const nightCron = await fetch(`${nightBaseUrl}/__scheduled`);
      expect(nightCron.status).toBe(200);

      // Only the urgent alert should be pushed during quiet hours
      expect(webhookMock.received.length).toBe(1);
      expect(webhookMock.received[0]?.body.entity_key).toBe("s3urg001");
      expect(webhookMock.received[0]?.body.priority).toBe("urgent");

      // Normal alert is recorded in patrol_state with notified_at = NULL and logged as patrol_suppressed_night
      const suppressedState = d1Query<{ entity_key: string; state: string; notified_at: string | null }>(
        `SELECT entity_key, state, notified_at FROM patrol_state WHERE entity_key = 's3nrm001';`,
        nightPersistDir,
      );
      expect(suppressedState).toEqual([{ entity_key: "s3nrm001", state: "active", notified_at: null }]);

      const suppressedAudit = d1Query<{ action: string }>(
        `SELECT action FROM audit_events WHERE job_id = 's3nrm001' AND action = 'patrol_suppressed_night';`,
        nightPersistDir,
      );
      expect(suppressedAudit.length).toBe(1);

      // B. Unconfigured webhook test: records patrol_state + audit_events without sending HTTP requests
      runWrangler(["d1", "migrations", "apply", DB_NAME, "--local", "--persist-to", silentPersistDir]);
      d1Exec(
        `INSERT INTO jobs (id, title, details, status, project, from_member, to_member, type, priority, block_reason, block_waiting_on, created_at, updated_at) VALUES
          ('s3nowh01', '无 webhook 巡检单', '正文', 'blocked', '星图', 'azhan', 'azhan', 'task', 'urgent', '等待确认', 'azhan', '${nowIso}', '${nowIso}');`,
        silentPersistDir,
      );

      webhookMock.received.length = 0;
      silentProc = startWranglerDev({
        persistDir: silentPersistDir,
        port: silentPort,
        vars: {
          NIGHT_START_HOUR: "0",
          NIGHT_END_HOUR: "0",
          TIMEZONE: "UTC",
        },
      });
      await waitForHealth(silentBaseUrl);

      const silentCron = await fetch(`${silentBaseUrl}/__scheduled`);
      expect(silentCron.status).toBe(200);
      expect(webhookMock.received.length).toBe(0);

      const silentState = d1Query<{ entity_key: string; state: string; notified_at: string | null }>(
        `SELECT entity_key, state, notified_at FROM patrol_state WHERE entity_key = 's3nowh01';`,
        silentPersistDir,
      );
      expect(silentState.length).toBe(1);
      expect(silentState[0]?.state).toBe("active");
      expect(silentState[0]?.notified_at).toBeTruthy();
    } finally {
      killProc(nightProc);
      killProc(silentProc);
      await new Promise((r) => setTimeout(r, 300));
      rmSync(nightPersistDir, { recursive: true, force: true });
      rmSync(silentPersistDir, { recursive: true, force: true });
    }
  });
});
