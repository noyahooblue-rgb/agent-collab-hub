import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardResponseV1 } from "../../src/board.ts";

const ROOT = resolve(process.cwd());
const WRANGLER_JS = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const DB_NAME = "agent-collab-hub-db";

const TOKENS = {
  viewer: "test-s4-viewer-token-001",
  pausedViewer: "test-s4-paused-viewer-002",
  developerOnly: "test-s4-dev-only-token-003",
};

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

function startWranglerDev(opts: {
  persistDir: string;
  port: number;
  vars: Record<string, string>;
}): ChildProcess {
  const args = [
    WRANGLER_JS,
    "dev",
    "--local",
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

describe("agent-collab-hub slice 4 (/api/board.json auth, filters, double-alert merge)", () => {
  let persistDir = "";
  let sqlCounter = 0;
  let devProc: ChildProcess | null = null;
  const PORT = 18791;
  const BASE_URL = `http://127.0.0.1:${PORT}`;

  function d1Exec(sql: string, targetPersistDir = persistDir): string {
    const sqlFile = join(targetPersistDir, `s4-query-${++sqlCounter}.sql`);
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

  beforeAll(async () => {
    persistDir = mkdtempSync(join(tmpdir(), "agent-collab-hub-s4-"));
    runWrangler(["d1", "migrations", "apply", DB_NAME, "--local", "--persist-to", persistDir]);

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const futureLease = new Date(nowMs + 25 * 60_000).toISOString();
    const futureEta = new Date(nowMs + 24 * 3_600_000).toISOString();
    const recentIso = new Date(nowMs - 10 * 60_000).toISOString();

    d1Exec(`
      INSERT INTO members (id, display_name, roles, projects, status, created_at, updated_at) VALUES
        ('board_viewer', '白板访客', '["viewer"]', '["星图","潮汐"]', 'active', '${nowIso}', '${nowIso}'),
        ('paused_viewer', '暂停访客', '["viewer"]', '["星图"]', 'paused', '${nowIso}', '${nowIso}'),
        ('xiaoman', '小满', '["developer"]', '["星图","潮汐"]', 'active', '${nowIso}', '${nowIso}'),
        ('zhixia', '知夏', '["reviewer"]', '["星图","潮汐"]', 'active', '${nowIso}', '${nowIso}');
      INSERT INTO tokens (hash, member_id, label, disabled, created_at) VALUES
        ('${sha256(TOKENS.viewer)}', 'board_viewer', 'viewer', 0, '${nowIso}'),
        ('${sha256(TOKENS.pausedViewer)}', 'paused_viewer', 'paused-viewer', 0, '${nowIso}'),
        ('${sha256(TOKENS.developerOnly)}', 'xiaoman', 'dev', 0, '${nowIso}');

      INSERT INTO jobs (id, title, details, status, project, milestone, from_member, to_member, type, priority, steps, current_step, eta, claimed_by, claimed_at, lease_expires_at, block_reason, block_waiting_on, created_at, updated_at) VALUES
        ('brd00001', '已完成基础迁移', 'PRIVATE_BODY_DO_NOT_LEAK_001', 'done', '星图', 'v1.0', 'zhixia', 'xiaoman', 'task', 'normal', '["建表"]', 1, '${futureEta}', 'xiaoman', '${recentIso}', NULL, NULL, NULL, '${recentIso}', '${recentIso}'),
        ('brd00002', '开发白板接口', 'PRIVATE_BODY_DO_NOT_LEAK_002', 'in_progress', '星图', 'v1.1', 'zhixia', 'xiaoman', 'task', 'normal', '["接口","测试"]', 1, '${futureEta}', 'xiaoman', '${recentIso}', '${futureLease}', NULL, NULL, '${recentIso}', '${recentIso}'),
        ('brd00003', '双响卡住单', 'PRIVATE_BODY_DO_NOT_LEAK_003', 'blocked', '潮汐', 'v2.0', 'zhixia', 'xiaoman', 'task', 'urgent', '["确认"]', 0, '${futureEta}', 'xiaoman', '${recentIso}', '${futureLease}', '等待裁定', 'reviewer', '${recentIso}', '${recentIso}'),
        ('brd00004', '未归类待处理单', 'PRIVATE_BODY_DO_NOT_LEAK_004', 'queued', '潮汐', NULL, 'xiaoman', 'zhixia', 'ruling_request', 'normal', NULL, 0, '${futureEta}', NULL, NULL, NULL, NULL, NULL, '${recentIso}', '${recentIso}');

      INSERT INTO jobs (id, title, details, status, project, milestone, from_member, to_member, type, reply_to, priority, created_at, updated_at) VALUES
        ('brdrp001', '迁移已交付', 'PRIVATE_REPLY_BODY', 'done', '星图', 'v1.0', 'xiaoman', 'zhixia', 'delivery', 'brd00001', 'normal', '${nowIso}', '${nowIso}');

      INSERT INTO patrol_state (entity_key, category, state, priority, summary, notified_at, first_detected_at, last_seen_at, resolved_at) VALUES
        ('brd00003', 'stuck', 'active', 'urgent', 'Job brd00003 is blocked', '${recentIso}', '${recentIso}', '${nowIso}', NULL),
        ('brd00003', 'awaiting_approval', 'active', 'normal', 'Job brd00003 awaiting approval', '${recentIso}', '${recentIso}', '${nowIso}', NULL),
        ('webhook:outbound', 'delivery_failing', 'active', 'urgent', 'Webhook failed 3 times', '${recentIso}', '${recentIso}', '${nowIso}', NULL);

      INSERT INTO audit_events (job_id, actor, action, payload, at) VALUES
        ('brd00001', 'zhixia', 'submit', '{"type":"task"}', '${recentIso}');
    `);

    devProc = startWranglerDev({
      persistDir,
      port: PORT,
      vars: {
        BOARD_PUBLIC: "false",
        TIMEZONE: "UTC",
      },
    });
    await waitForHealth(BASE_URL);
  });

  afterAll(async () => {
    killProc(devProc);
    if (persistDir) {
      await new Promise((r) => setTimeout(r, 300));
      rmSync(persistDir, { recursive: true, force: true });
    }
  });

  it("enforces viewer token auth on /api/board.json and blocks viewer-only tokens from /mcp", async () => {
    // Missing token -> 401
    const noAuth = await fetch(`${BASE_URL}/api/board.json`);
    expect(noAuth.status).toBe(401);

    // Invalid token -> 401
    const badAuth = await fetch(`${BASE_URL}/api/board.json`, {
      headers: { Authorization: "Bearer invalid-token" },
    });
    expect(badAuth.status).toBe(401);

    // Non-viewer developer token -> 403
    const devAuth = await fetch(`${BASE_URL}/api/board.json`, {
      headers: { Authorization: `Bearer ${TOKENS.developerOnly}` },
    });
    expect(devAuth.status).toBe(403);

    // Paused viewer token -> 403
    const pausedAuth = await fetch(`${BASE_URL}/api/board.json`, {
      headers: { Authorization: `Bearer ${TOKENS.pausedViewer}` },
    });
    expect(pausedAuth.status).toBe(403);

    // Read-only method enforcement: POST -> 405
    const postRes = await fetch(`${BASE_URL}/api/board.json`, {
      method: "POST",
      headers: { Authorization: `Bearer ${TOKENS.viewer}` },
    });
    expect(postRes.status).toBe(405);

    // Valid viewer token -> 200
    const viewerOk = await fetch(`${BASE_URL}/api/board.json`, {
      headers: { Authorization: `Bearer ${TOKENS.viewer}` },
    });
    expect(viewerOk.status).toBe(200);

    // Viewer-only token must be blocked from /mcp so full message bodies cannot be read
    const viewerOnMcp = await fetch(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${TOKENS.viewer}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(viewerOnMcp.status).toBe(403);
  });

  it("returns v1 contract without full details, merges double alerts per job, and honors filters", async () => {
    const res = await fetch(`${BASE_URL}/api/board.json`, {
      headers: { Authorization: `Bearer ${TOKENS.viewer}` },
    });
    expect(res.status).toBe(200);
    const rawText = await res.text();
    // Privacy check: message full details must never appear in board.json
    expect(rawText).not.toContain("PRIVATE_BODY_DO_NOT_LEAK");
    expect(rawText).not.toContain("PRIVATE_REPLY_BODY");

    const board = JSON.parse(rawText) as BoardResponseV1;
    expect(board.contract_version).toBe("v1");
    expect(board.timeline.days.length).toBe(8);
    expect(board.summary.projects).toBe(2);
    expect(board.summary.tasks_total).toBe(4);
    expect(board.summary.by_color).toEqual({ green: 1, blue: 1, orange: 1, pink: 1, gray: 0 });

    // Double-alert merge (巡检双响): brd00003 has 2 active patrol rows merged into 1 entry
    expect(board.alerts.jobs.length).toBe(1);
    expect(board.alerts.jobs[0]).toMatchObject({
      job_id: "brd00003",
      categories: ["stuck", "awaiting_approval"],
      primary_category: "stuck",
      priority: "urgent",
      merged_count: 2,
    });
    expect(board.alerts.system.length).toBe(1);
    expect(board.alerts.system[0]?.entity_key).toBe("webhook:outbound");

    const chaoxi = board.projects.find((p) => p.name === "潮汐")!;
    const stuckCard = chaoxi.tasks.find((t) => t.job_id === "brd00003")!;
    expect(stuckCard.board_color).toBe("pink");
    expect(stuckCard.alerts?.merged_count).toBe(2);

    const unclassifiedCard = chaoxi.tasks.find((t) => t.job_id === "brd00004")!;
    expect(unclassifiedCard.milestone).toBe("");

    const xingtu = board.projects.find((p) => p.name === "星图")!;
    const doneCard = xingtu.tasks.find((t) => t.job_id === "brd00001")!;
    expect(doneCard.thread.length).toBe(1);
    expect(doneCard.thread[0]?.job_id).toBe("brdrp001");

    // Filters: project + include_done=false
    const filteredRes = await fetch(
      `${BASE_URL}/api/board.json?project=${encodeURIComponent("星图")}&include_done=false`,
      { headers: { Authorization: `Bearer ${TOKENS.viewer}` } },
    );
    const filtered = (await filteredRes.json()) as BoardResponseV1;
    expect(filtered.projects.length).toBe(1);
    expect(filtered.projects[0]?.name).toBe("星图");
    expect(filtered.projects[0]?.tasks.map((t) => t.job_id)).toEqual(["brd00002"]);

    // Filter by board color (status=pink)
    const pinkRes = await fetch(`${BASE_URL}/api/board.json?status=pink`, {
      headers: { Authorization: `Bearer ${TOKENS.viewer}` },
    });
    const pinkBoard = (await pinkRes.json()) as BoardResponseV1;
    expect(pinkBoard.summary.tasks_total).toBe(1);
    expect(pinkBoard.projects[0]?.tasks[0]?.job_id).toBe("brd00003");
  });

  it("allows unauthenticated read access when BOARD_PUBLIC=true", async () => {
    const publicPort = 18792;
    const publicBaseUrl = `http://127.0.0.1:${publicPort}`;
    const publicProc = startWranglerDev({
      persistDir,
      port: publicPort,
      vars: {
        BOARD_PUBLIC: "true",
        TIMEZONE: "UTC",
      },
    });

    try {
      await waitForHealth(publicBaseUrl);
      const res = await fetch(`${publicBaseUrl}/api/board.json`);
      expect(res.status).toBe(200);
      const data = (await res.json()) as BoardResponseV1;
      expect(data.contract_version).toBe("v1");
      expect(data.summary.tasks_total).toBe(4);
    } finally {
      killProc(publicProc);
    }
  });
});
