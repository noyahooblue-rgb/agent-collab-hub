import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardResponseV1 } from "../../src/board.ts";
import type {
  SpaceMembersResponse,
  SpaceNowResponse,
  SpaceTaskDetailResponse,
} from "../../src/space.ts";

const ROOT = resolve(process.cwd());
const WRANGLER_JS = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const DB_NAME = "agent-collab-hub-db";

const TOKENS = {
  viewer: "test-space-viewer-token-001",
  pausedViewer: "test-space-paused-viewer-002",
  disabledViewer: "test-space-disabled-viewer-003",
  developerOnly: "test-space-dev-only-token-004",
};

const CANARIES = [
  "CANARY_DETAILS_991",
  "CANARY_RESULT_992",
  "CANARY_LINKS_993",
  "CANARY_RESULT_LINKS_994",
  "CANARY_CLOSE_NOTE_995",
  "CANARY_JOB_ERROR_996",
  "CANARY_ETA_REASON_997",
  "CANARY_FREE_AUDIT_REASON_998",
  "CANARY_WEBHOOK_RAW_ERR_999",
  "CANARY_CAN_DO_910",
  "CANARY_CANNOT_DO_911",
  "CANARY_WAKE_METHOD_912",
];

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
    "--test-scheduled",
  ];
  for (const [k, v] of Object.entries(opts.vars)) {
    args.push("--var", `${k}:${v}`);
  }
  return spawn(process.execPath, args, {
    cwd: ROOT,
    stdio: "ignore",
  });
}

describe("agent-collab-hub Space v1 API (auth, privacy, rows_read, business rules, CSP)", () => {
  let persistDir = "";
  let sqlCounter = 0;
  let devProc: ChildProcess | null = null;
  const PORT = 18794;
  const BASE_URL = `http://127.0.0.1:${PORT}`;

  function d1Exec(sql: string, targetPersistDir = persistDir): string {
    const sqlFile = join(targetPersistDir, `space-query-${++sqlCounter}.sql`);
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
    persistDir = mkdtempSync(join(tmpdir(), "agent-collab-hub-space-"));
    runWrangler(["d1", "migrations", "apply", DB_NAME, "--local", "--persist-to", persistDir]);

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const recentIso = new Date(nowMs - 20 * 60_000).toISOString();
    const twoHoursAgoIso = new Date(nowMs - 2 * 3_600_000).toISOString();
    const threeDaysAgoIso = new Date(nowMs - 3 * 86_400_000).toISOString();
    const tenDaysAgoIso = new Date(nowMs - 10 * 86_400_000).toISOString();
    const thirtyDaysAgoIso = new Date(nowMs - 30 * 86_400_000).toISOString();
    const okLease = new Date(nowMs + 25 * 60_000).toISOString();
    const expiringLease = new Date(nowMs + 3 * 60_000).toISOString();
    const expiredLease = new Date(nowMs - 10 * 60_000).toISOString();
    const todayEta = new Date(nowMs + 2 * 3_600_000).toISOString();
    const futureEta = new Date(nowMs + 48 * 3_600_000).toISOString();

    d1Exec(`
      INSERT INTO members (id, display_name, roles, projects, can_do, cannot_do, wake_method, status, created_at, updated_at) VALUES
        ('space_viewer', '空间访客', '["viewer"]', '["星图","潮汐"]', 'CANARY_CAN_DO_910', 'CANARY_CANNOT_DO_911', 'CANARY_WAKE_METHOD_912', 'active', '${nowIso}', '${nowIso}'),
        ('paused_viewer', '暂停访客', '["viewer"]', '["星图"]', '', '', '', 'paused', '${nowIso}', '${nowIso}'),
        ('disabled_viewer', '停用访客', '["viewer"]', '["星图"]', '', '', '', 'disabled', '${nowIso}', '${nowIso}'),
        ('xiaoman', '小满', '["developer"]', '["星图","潮汐"]', 'CANARY_CAN_DO_910', 'CANARY_CANNOT_DO_911', 'CANARY_WAKE_METHOD_912', 'active', '${nowIso}', '${nowIso}'),
        ('zhixia', '知夏', '["reviewer"]', '["星图","潮汐"]', '', '', '', 'active', '${nowIso}', '${nowIso}'),
        ('azhan', '阿栈', '["architect"]', '["星图"]', '', '', '', 'active', '${nowIso}', '${nowIso}');

      INSERT INTO tokens (hash, member_id, label, disabled, created_at) VALUES
        ('${sha256(TOKENS.viewer)}', 'space_viewer', 'viewer', 0, '${nowIso}'),
        ('${sha256(TOKENS.pausedViewer)}', 'paused_viewer', 'paused', 0, '${nowIso}'),
        ('${sha256(TOKENS.disabledViewer)}', 'disabled_viewer', 'disabled', 1, '${nowIso}'),
        ('${sha256(TOKENS.developerOnly)}', 'xiaoman', 'dev', 0, '${nowIso}');

      -- Active root tasks & replies covering every Space口径
      INSERT INTO jobs (id, title, details, links, status, project, milestone, from_member, to_member, type, reply_to, priority, auto_ok, steps, current_step, eta, claimed_by, claimed_at, lease_expires_at, block_reason, block_waiting_on, result_text, result_links, closed_at, closed_by, closed_via, close_note, error, created_at, updated_at) VALUES
        -- 1. Waiting on owner (blocked waiting on 'user'), has canary fields & eta_history
        ('spc00001', '确认空间权限边界', 'CANARY_DETAILS_991', '["CANARY_LINKS_993"]', 'blocked', '星图', 'v1.1', 'xiaoman', 'xiaoman', 'task', NULL, 'urgent', 0, '["梳理边界","等拍板","合入"]', 1, '${todayEta}', 'xiaoman', '${twoHoursAgoIso}', '${expiringLease}', '等待用户确认是否开放访客模式', 'user', 'CANARY_RESULT_992', '["CANARY_RESULT_LINKS_994"]', NULL, NULL, NULL, 'CANARY_CLOSE_NOTE_995', 'CANARY_JOB_ERROR_996', '${twoHoursAgoIso}', '${twoHoursAgoIso}'),
        -- 2. Reply to spc00001 addressed to owner (reply open job should appear in waiting_on_owner, NOT as board root card)
        ('spc00002', '补充边界说明请拍板', 'CANARY_DETAILS_991', '[]', 'queued', '星图', 'v1.1', 'zhixia', 'user', 'ruling_request', 'spc00001', 'normal', 0, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '${recentIso}', '${recentIso}'),
        -- 3. Grandchild reply under spc00002 (tests WITH RECURSIVE depth 2)
        ('spc00003', '补充附件清单', 'CANARY_DETAILS_991', '[]', 'done', '星图', 'v1.1', 'xiaoman', 'zhixia', 'receipt', 'spc00002', 'normal', 0, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '${recentIso}', 'xiaoman', 'manual', 'CANARY_CLOSE_NOTE_995', NULL, '${nowIso}', '${nowIso}'),
        -- 4. Waiting on call for on-demand member 'azhan' (queued ruling_request)
        ('spc00004', '架构方案裁定请求', 'CANARY_DETAILS_991', '[]', 'queued', '星图', 'v1.1', 'xiaoman', 'azhan', 'ruling_request', NULL, 'normal', 0, NULL, 0, '${futureEta}', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '${twoHoursAgoIso}', '${twoHoursAgoIso}'),
        -- 5. On-demand member 'azhan' healthy in_progress -> must NOT be in waiting_on_call, lease_state='ok'
        ('spc00005', '健康执行中的设计任务', 'CANARY_DETAILS_991', '[]', 'in_progress', '星图', 'v1.1', 'zhixia', 'azhan', 'task', NULL, 'normal', 1, '["设计","审稿"]', 1, '${futureEta}', 'azhan', '${recentIso}', '${okLease}', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '${recentIso}', '${recentIso}'),
        -- 6. On-demand member 'azhan' expired-lease in_progress -> MUST be in waiting_on_call, lease_state='expired'
        ('spc00006', '租约过期需唤醒的任务', 'CANARY_DETAILS_991', '[]', 'in_progress', '潮汐', 'v2.0', 'zhixia', 'azhan', 'task', NULL, 'normal', 0, NULL, 0, '${futureEta}', 'azhan', '${twoHoursAgoIso}', '${expiredLease}', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '${twoHoursAgoIso}', '${twoHoursAgoIso}'),
        -- 7. Done today (type='task', claimed_by='xiaoman') -> counts in today_summary.done & done_7d
        ('spc00007', '今天完成的任务', 'CANARY_DETAILS_991', '[]', 'done', '星图', 'v1.1', 'zhixia', 'xiaoman', 'task', NULL, 'normal', 1, '["实现"]', 1, '${todayEta}', 'xiaoman', '${twoHoursAgoIso}', NULL, NULL, NULL, NULL, NULL, '${recentIso}', 'xiaoman', 'manual', 'CANARY_CLOSE_NOTE_995', NULL, '${twoHoursAgoIso}', '${recentIso}'),
        -- 8. Done 3 days ago (type='delivery', claimed_by='xiaoman') -> must NOT count in done_7d (only type='task')
        ('spc00008', '三天前的交付回执', 'CANARY_DETAILS_991', '[]', 'done', '星图', 'v1.0', 'xiaoman', 'zhixia', 'delivery', NULL, 'normal', 0, NULL, 0, NULL, 'xiaoman', '${threeDaysAgoIso}', NULL, NULL, NULL, NULL, NULL, '${threeDaysAgoIso}', 'xiaoman', 'manual', NULL, NULL, '${threeDaysAgoIso}', '${threeDaysAgoIso}'),
        -- 9. Done 10 days ago (type='task', claimed_by='xiaoman') -> outside 7d window, must NOT count in done_7d
        ('spc00009', '十天前的历史任务', 'CANARY_DETAILS_991', '[]', 'done', '星图', 'v1.0', 'zhixia', 'xiaoman', 'task', NULL, 'normal', 0, NULL, 0, NULL, 'xiaoman', '${tenDaysAgoIso}', NULL, NULL, NULL, NULL, NULL, '${tenDaysAgoIso}', 'xiaoman', 'manual', NULL, NULL, '${tenDaysAgoIso}', '${tenDaysAgoIso}'),
        -- 10. Recent reply whose root (spc00009) is 10 days old (outside default days_before=2 window): orphan reply test!
        ('spc00010', '对旧根单的近期补充', 'CANARY_DETAILS_991', '[]', 'done', '星图', 'v1.0', 'xiaoman', 'zhixia', 'notice', 'spc00009', 'normal', 0, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '${recentIso}', 'xiaoman', 'manual', NULL, NULL, '${recentIso}', '${recentIso}'),
        -- 11. Reply-closed task assigned to xiaoman but closed_by='zhixia' via closed_via -> counts toward zhixia.done_7d!
        ('spc00011', '回复关单计入实际关单人', 'CANARY_DETAILS_991', '[]', 'done', '星图', 'v1.1', 'azhan', 'xiaoman', 'task', NULL, 'normal', 0, NULL, 0, NULL, 'xiaoman', '${twoHoursAgoIso}', NULL, NULL, NULL, NULL, NULL, '${recentIso}', 'zhixia', 'rep00011', NULL, NULL, '${twoHoursAgoIso}', '${recentIso}'),
        -- 12. Queued notice addressed to on-demand 'azhan' -> must NOT appear in waiting_on_call or red-light alerts
        ('spc00012', '普通通知不计入等你叫', 'CANARY_DETAILS_991', '[]', 'queued', '星图', 'v1.1', 'xiaoman', 'azhan', 'notice', NULL, 'normal', 0, NULL, 0, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, '${twoHoursAgoIso}', '${twoHoursAgoIso}'),
        -- 13. Waiting-on-prereq blocked task -> must NOT light red (pink), counted in waiting_prereq_count
        ('spc00013', '等前置合并的单', 'CANARY_DETAILS_991', '[]', 'blocked', NULL, NULL, 'xiaoman', 'xiaoman', 'task', NULL, 'normal', 0, NULL, 0, NULL, 'xiaoman', '${twoHoursAgoIso}', '${okLease}', '等前置任务完成', '前置任务A', NULL, NULL, NULL, NULL, NULL, NULL, NULL, '${twoHoursAgoIso}', '${twoHoursAgoIso}');

      INSERT INTO eta_history (job_id, eta, reason, changed_at, changed_by) VALUES
        ('spc00001', '${todayEta}', 'CANARY_ETA_REASON_997', '${recentIso}', 'xiaoman');

      INSERT INTO audit_events (job_id, actor, action, payload, at) VALUES
        ('spc00001', 'xiaoman', 'update_progress', '{"status":"blocked","current_step":1,"block_reason":"等待用户确认是否开放访客模式","block_waiting_on":"user","close_note":"CANARY_CLOSE_NOTE_995","error":"CANARY_JOB_ERROR_996","eta_reason":"CANARY_ETA_REASON_997","reason":"CANARY_FREE_AUDIT_REASON_998"}', '${recentIso}'),
        ('spc00001', 'xiaoman', 'reply_close_skipped', '{"reason":"lease_held_by_other","via":"manual"}', '${nowIso}');

      INSERT INTO patrol_state (entity_key, category, state, priority, summary, notified_at, first_detected_at, last_seen_at, resolved_at) VALUES
        ('spc00001', 'stuck', 'active', 'urgent', 'Job spc00001 is blocked', '${recentIso}', '${recentIso}', '${nowIso}', NULL),
        ('webhook:outbound', 'delivery_failing', 'active', 'urgent', 'Outbound webhook failed 4 consecutive times (last error: HTTP 503 CANARY_WEBHOOK_RAW_ERR_999)', '${recentIso}', '${recentIso}', '${nowIso}', NULL);

      INSERT INTO webhook_health (id, consecutive_failures, last_error, last_failure_at, last_patrol_at, updated_at) VALUES
        (1, 4, 'HTTP 503 CANARY_WEBHOOK_RAW_ERR_999', '${recentIso}', '${recentIso}', '${nowIso}');
    `);

    // Insert 620 historical done jobs in older milestones to test D1 rows_read <= 500 on now.json
    const bulkValues: string[] = [];
    for (let i = 1; i <= 620; i++) {
      const id = `hist${String(i).padStart(4, "0")}`;
      const ms = `v0.${(i % 5) + 1}`;
      bulkValues.push(
        `('${id}','历史归档任务 ${i}','CANARY_DETAILS_991','[]','done','星图','${ms}','zhixia','xiaoman','task',NULL,'normal',0,NULL,0,NULL,'xiaoman','${thirtyDaysAgoIso}',NULL,NULL,NULL,NULL,NULL,'${thirtyDaysAgoIso}','xiaoman','manual',NULL,NULL,'${thirtyDaysAgoIso}','${thirtyDaysAgoIso}')`,
      );
    }
    for (let i = 0; i < bulkValues.length; i += 100) {
      d1Exec(
        `INSERT INTO jobs (id, title, details, links, status, project, milestone, from_member, to_member, type, reply_to, priority, auto_ok, steps, current_step, eta, claimed_by, claimed_at, lease_expires_at, block_reason, block_waiting_on, result_text, result_links, closed_at, closed_by, closed_via, close_note, error, created_at, updated_at) VALUES ${bulkValues.slice(i, i + 100).join(",")};`,
      );
    }

    devProc = startWranglerDev({
      persistDir,
      port: PORT,
      vars: {
        BOARD_PUBLIC: "true", // Deliberately true to verify /api/space/* STILL requires viewer auth!
        TIMEZONE: "UTC",
        AUTO_MODE: "off",
        SPACE_OWNER_TARGETS: "user",
        SPACE_ON_DEMAND_MEMBERS: "azhan",
        SPACE_LEASE_EXPIRING_MINUTES: "5",
      },
    });
    await waitForHealth(BASE_URL);
  }, 60000);

  afterAll(async () => {
    killProc(devProc);
    if (persistDir) {
      await new Promise((r) => setTimeout(r, 300));
      rmSync(persistDir, { recursive: true, force: true });
    }
  });

  it("enforces viewer auth on /api/space/* even when BOARD_PUBLIC=true and rejects ?token= with 400", async () => {
    const spacePaths = [
      "/api/space/now.json",
      "/api/space/members.json",
      "/api/space/task/spc00001",
    ];

    for (const p of spacePaths) {
      // Missing token -> 401 (even though BOARD_PUBLIC=true!)
      expect((await fetch(`${BASE_URL}${p}`)).status).toBe(401);

      // Invalid token -> 401
      expect(
        (await fetch(`${BASE_URL}${p}`, { headers: { Authorization: "Bearer nope" } })).status,
      ).toBe(401);

      // Disabled token -> 401
      expect(
        (
          await fetch(`${BASE_URL}${p}`, {
            headers: { Authorization: `Bearer ${TOKENS.disabledViewer}` },
          })
        ).status,
      ).toBe(401);

      // Non-viewer token -> 403
      expect(
        (
          await fetch(`${BASE_URL}${p}`, {
            headers: { Authorization: `Bearer ${TOKENS.developerOnly}` },
          })
        ).status,
      ).toBe(403);

      // Paused viewer -> 403
      expect(
        (
          await fetch(`${BASE_URL}${p}`, {
            headers: { Authorization: `Bearer ${TOKENS.pausedViewer}` },
          })
        ).status,
      ).toBe(403);

      // POST -> 405
      expect(
        (
          await fetch(`${BASE_URL}${p}`, {
            method: "POST",
            headers: { Authorization: `Bearer ${TOKENS.viewer}` },
          })
        ).status,
      ).toBe(405);

      // ?token= query param -> 400 (even with valid Authorization header!)
      const qRes = await fetch(`${BASE_URL}${p}?token=${TOKENS.viewer}`, {
        headers: { Authorization: `Bearer ${TOKENS.viewer}` },
      });
      expect(qRes.status).toBe(400);
      const qJson = (await qRes.json()) as { error: string; message: string };
      expect(qJson.error).toBe("INVALID_INPUT");
      expect(qJson.message).toMatch(/Authorization/i);
    }

    // ?token= also rejected on /api/board.json even when BOARD_PUBLIC=true
    const boardQueryToken = await fetch(`${BASE_URL}/api/board.json?TOKEN=abc`);
    expect(boardQueryToken.status).toBe(400);

    // Viewer-only token still blocked from /mcp
    const mcpRes = await fetch(`${BASE_URL}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${TOKENS.viewer}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    expect(mcpRes.status).toBe(403);
  });

  it("leaks zero canary secrets across all space & board endpoints and keeps rows_read <= 500 with 620+ historical jobs", async () => {
    const auth = { Authorization: `Bearer ${TOKENS.viewer}` };
    const [nowRes, membersRes, taskRes, boardRes, boardLiteRes] = await Promise.all([
      fetch(`${BASE_URL}/api/space/now.json`, { headers: auth }),
      fetch(`${BASE_URL}/api/space/members.json`, { headers: auth }),
      fetch(`${BASE_URL}/api/space/task/spc00001`, { headers: auth }),
      fetch(`${BASE_URL}/api/board.json`, { headers: auth }),
      fetch(`${BASE_URL}/api/board.json?lite=1`, { headers: auth }),
    ]);

    expect(nowRes.status).toBe(200);
    expect(membersRes.status).toBe(200);
    expect(taskRes.status).toBe(200);
    expect(boardRes.status).toBe(200);
    expect(boardLiteRes.status).toBe(200);

    // D1 rows_read hard budget assertion (§8.5): <= 500 rows with 620 historical done jobs
    const rowsReadHeader = nowRes.headers.get("x-space-rows-read");
    const rowsRead = Number(rowsReadHeader);
    expect(Number.isFinite(rowsRead)).toBe(true);
    expect(rowsRead).toBeGreaterThan(0);
    expect(rowsRead).toBeLessThanOrEqual(500);

    // Strict CSP on API responses
    expect(nowRes.headers.get("content-security-policy")).toContain("default-src 'none'");

    const [nowText, membersText, taskText, boardText, boardLiteText] = await Promise.all([
      nowRes.text(),
      membersRes.text(),
      taskRes.text(),
      boardRes.text(),
      boardLiteRes.text(),
    ]);

    const allPayloads = [nowText, membersText, taskText, boardText, boardLiteText];
    for (const canary of CANARIES) {
      for (const body of allPayloads) {
        expect(body).not.toContain(canary);
      }
    }

    // Verify now.json business semantics
    const nowData = JSON.parse(nowText) as SpaceNowResponse;
    expect(nowData.contract_version).toBe("space-v1");
    // waiting_on_owner includes root spc00001 (block_waiting_on='user') AND reply spc00002 (to_member='user')
    expect(nowData.waiting_on_owner.map((x) => x.job_id).sort()).toEqual(["spc00001", "spc00002"]);
    expect(nowData.waiting_on_owner[0]?.block_reason).toBe("等待用户确认是否开放访客模式");
    expect(nowData.waiting_on_owner[0]?.type).toBe("task");

    // waiting_on_call for 'azhan': includes queued spc00004 & expired-lease spc00006, excludes healthy in_progress spc00005
    expect(nowData.waiting_on_call.length).toBe(1);
    expect(nowData.waiting_on_call[0]?.member).toBe("azhan");
    expect(nowData.waiting_on_call[0]?.items.map((x) => x.job_id).sort()).toEqual([
      "spc00004",
      "spc00006",
    ]);

    // System alert sanitized: count + HTTP class only
    expect(nowData.alerts.system.length).toBe(1);
    expect(nowData.alerts.system[0]?.summary).toBe(
      "Outbound webhook failed 4 consecutive times (HTTP 5xx)",
    );

    // Today summary
    expect(nowData.today_summary.done.some((x) => x.job_id === "spc00007")).toBe(true);
    expect(nowData.today_summary.due.some((x) => x.job_id === "spc00001")).toBe(true);

    // System heartbeat
    expect(nowData.system.last_patrol_at).toBeTruthy();
    expect(nowData.system.webhook_ok).toBe(false);
    expect(nowData.system.auto_mode).toBe("off");

    // Verify members.json: pure viewer accounts excluded server-side!
    const membersData = JSON.parse(membersText) as SpaceMembersResponse;
    expect(membersData.members.some((m) => m.id === "space_viewer")).toBe(false);
    expect(membersData.members.some((m) => m.id === "paused_viewer")).toBe(false);
    expect(membersData.members.some((m) => m.id === "disabled_viewer")).toBe(false);

    const xiaoman = membersData.members.find((m) => m.id === "xiaoman")!;
    expect(xiaoman.done_7d).toBe(1); // Only spc00007 (closed_by='xiaoman'); excludes delivery spc00008, 10d-old spc00009, and spc00011 (closed_by='zhixia')
    const zhixia = membersData.members.find((m) => m.id === "zhixia")!;
    expect(zhixia.done_7d).toBe(1); // spc00011 closed_by='zhixia' via closed_via='rep00011'

    // Verify waiting_prereq_count & no-project -> "其他"
    expect(nowData.waiting_prereq_count).toBe(1);
    const prereqCardOnBoard = JSON.parse(boardText).projects
      .find((p: { name: string }) => p.name === "其他")
      ?.tasks.find((t: { job_id: string }) => t.job_id === "spc00013");
    expect(prereqCardOnBoard).toBeDefined();
    expect(prereqCardOnBoard.board_color).toBe("orange");
    expect(prereqCardOnBoard.overdue_hours).toBe(0);
    expect(prereqCardOnBoard.milestone).toBe("");
    expect(xiaoman.last_active_at).toBeTruthy();
    expect(xiaoman.current_claims.find((c) => c.job_id === "spc00001")?.lease_state).toBe(
      "expiring",
    );
    expect("can_do" in xiaoman).toBe(false);
    expect("cannot_do" in xiaoman).toBe(false);
    expect("wake_method" in xiaoman).toBe(false);

    const azhan = membersData.members.find((m) => m.id === "azhan")!;
    expect(azhan.current_claims.find((c) => c.job_id === "spc00005")?.lease_state).toBe("ok");
    expect(azhan.current_claims.find((c) => c.job_id === "spc00006")?.lease_state).toBe("expired");

    // Verify task/:id (recursive thread + whitelisted audit + eta_history without reason)
    const taskData = JSON.parse(taskText) as SpaceTaskDetailResponse;
    expect(taskData.task.job_id).toBe("spc00001");
    expect(taskData.task.block_reason).toBe("等待用户确认是否开放访客模式");
    expect(taskData.thread.map((n) => n.job_id)).toEqual(["spc00001", "spc00002", "spc00003"]);
    expect(taskData.eta_history.length).toBe(1);
    expect(Object.keys(taskData.eta_history[0]!).sort()).toEqual([
      "changed_at",
      "changed_by",
      "eta",
    ]);
    // Audit payload whitelist: enum reason kept, free-text reason & close_note/error stripped
    expect(taskData.events.length).toBe(2);
    expect(taskData.events[0]?.payload).toEqual({
      status: "blocked",
      current_step: 1,
      block_reason: "等待用户确认是否开放访客模式",
      block_waiting_on: "user",
    });
    expect(taskData.events[1]?.payload).toEqual({
      reason: "lease_held_by_other",
      via: "manual",
    });

    // Querying grandchild spc00003 also returns full 3-node reply tree
    const grandchildRes = await fetch(`${BASE_URL}/api/space/task/spc00003`, { headers: auth });
    expect(grandchildRes.status).toBe(200);
    const grandchildData = (await grandchildRes.json()) as SpaceTaskDetailResponse;
    expect(grandchildData.thread.map((n) => n.job_id)).toEqual([
      "spc00001",
      "spc00002",
      "spc00003",
    ]);

    // Malformed percent-encoding in task id must be a 400, never a 500
    const malformedRes = await fetch(`${BASE_URL}/api/space/task/%E0%A4%A`, {
      headers: auth,
    });
    expect(malformedRes.status).toBe(400);
    const malformedBody = (await malformedRes.json()) as { error?: string };
    expect(malformedBody.error).toBe("INVALID_INPUT");

    // Verify board.json orphan reply handling + lite=1
    const boardData = JSON.parse(boardText) as BoardResponseV1;
    const allBoardCardIds = boardData.projects.flatMap((p) => p.tasks.map((t) => t.job_id));
    // Replies (spc00002, spc00003, spc00010) must NEVER appear as top-level cards!
    expect(allBoardCardIds).not.toContain("spc00002");
    expect(allBoardCardIds).not.toContain("spc00003");
    expect(allBoardCardIds).not.toContain("spc00010");
    // Orphan reply spc00010 caused its 10d-old root spc00009 to be fetched and attached in thread[]
    const xingtu = boardData.projects.find((p) => p.name === "星图")!;
    const oldRootCard = xingtu.tasks.find((t) => t.job_id === "spc00009")!;
    expect(oldRootCard).toBeDefined();
    expect(oldRootCard.thread?.some((r) => r.job_id === "spc00010")).toBe(true);
    // Full-history milestone pills include v0.1..v0.5 from the 620 historical jobs!
    expect(xingtu.versions.some((v) => v.name === "v0.1" && v.status === "released")).toBe(true);

    // board.json?lite=1 omits thread and timeline_events
    const boardLite = JSON.parse(boardLiteText) as BoardResponseV1;
    const sampleLiteCard = boardLite.projects[0]?.tasks[0]!;
    expect(sampleLiteCard).toBeDefined();
    expect("thread" in sampleLiteCard).toBe(false);
    expect("timeline_events" in sampleLiteCard).toBe(false);
  });

  it("serves static assets with strict CSP headers defaulting to frame-ancestors 'none' when CSP_FRAME_ANCESTORS is unset", async () => {
    const htmlRes = await fetch(`${BASE_URL}/`);
    expect(htmlRes.status).toBe(200);
    const htmlCsp = htmlRes.headers.get("content-security-policy");
    expect(htmlCsp).toContain("default-src 'none'");
    expect(htmlCsp).toContain("script-src 'self'");
    expect(htmlCsp).toContain("frame-ancestors 'none'");

    const cssRes = await fetch(`${BASE_URL}/styles.css`);
    expect(cssRes.status).toBe(200);
    const cssCsp = cssRes.headers.get("content-security-policy");
    expect(cssCsp).toContain("default-src 'none'");
    expect(cssCsp).toContain("frame-ancestors 'none'");

    const apiRes = await fetch(`${BASE_URL}/health`);
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("applies configured CSP_FRAME_ANCESTORS uniformly to static assets and API responses", async () => {
    const customPort = 18796;
    const customUrl = `http://127.0.0.1:${customPort}`;
    const customAncestors = "'self' https://example.com https://*.example.com";
    const customProc = spawn(
      process.execPath,
      [
        WRANGLER_JS,
        "dev",
        "--local",
        "--persist-to",
        persistDir,
        "--port",
        String(customPort),
        "--ip",
        "127.0.0.1",
        "--var",
        `CSP_FRAME_ANCESTORS:${customAncestors}`,
      ],
      { cwd: ROOT, stdio: "ignore" },
    );

    try {
      await waitForHealth(customUrl);

      const htmlRes = await fetch(`${customUrl}/`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("content-security-policy")).toContain(
        `frame-ancestors ${customAncestors}`,
      );

      const cssRes = await fetch(`${customUrl}/styles.css`);
      expect(cssRes.status).toBe(200);
      expect(cssRes.headers.get("content-security-policy")).toContain(
        `frame-ancestors ${customAncestors}`,
      );

      const healthRes = await fetch(`${customUrl}/health`);
      expect(healthRes.status).toBe(200);
      expect(healthRes.headers.get("content-security-policy")).toContain(
        `frame-ancestors ${customAncestors}`,
      );
    } finally {
      killProc(customProc);
    }
  }, 60000);

  it("updates last_patrol_at heartbeat when scheduled patrol runs", async () => {
    const schedRes = await fetch(`${BASE_URL}/cdn-cgi/local/scheduled`);
    expect(schedRes.status).toBe(200);

    const nowRes = await fetch(`${BASE_URL}/api/space/now.json`, {
      headers: { Authorization: `Bearer ${TOKENS.viewer}` },
    });
    expect(nowRes.status).toBe(200);
    const nowData = (await nowRes.json()) as SpaceNowResponse;
    expect(nowData.system.last_patrol_at).toBeTruthy();
    expect(Date.now() - Date.parse(nowData.system.last_patrol_at!)).toBeLessThan(60_000);
  });
});
