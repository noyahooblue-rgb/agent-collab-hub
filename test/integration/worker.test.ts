import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const WRANGLER_JS = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");

const DB_NAME = "agent-collab-hub-db";
const PORT = 18787;
const BASE_URL = `http://127.0.0.1:${PORT}`;

// Strictly fictional ephemeral tokens used only inside this local test run
const TOKENS = {
  azhan: "test-token-azhan-fictional-001",
  xiaoman: "test-token-xiaoman-fictional-002",
  zhixia: "test-token-zhixia-fictional-003",
  disabledToken: "test-token-revoked-fictional-004",
  pausedMember: "test-token-paused-fictional-005",
  disabledMember: "test-token-disabled-member-006",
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
      // keep polling until wrangler dev binds the port
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for wrangler dev at ${url}/health`);
}

interface McpCallResponse {
  httpStatus: number;
  raw: Record<string, unknown>;
  isError?: boolean;
  payload?: Record<string, unknown>;
}

async function mcpRequest(
  method: string,
  params: Record<string, unknown> | undefined,
  opts: { bearerToken?: string; pathToken?: string } = {},
): Promise<McpCallResponse> {
  const path = opts.pathToken ? `/mcp/${encodeURIComponent(opts.pathToken)}` : "/mcp";
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.bearerToken) {
    headers["authorization"] = `Bearer ${opts.bearerToken}`;
  }
  const res = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      ...(params ? { params } : {}),
    }),
  });
  const raw = (await res.json()) as Record<string, unknown>;
  const result = raw.result as
    | { isError?: boolean; content?: Array<{ type: string; text: string }> }
    | undefined;
  let payload: Record<string, unknown> | undefined;
  if (result?.content?.[0]?.text) {
    payload = JSON.parse(result.content[0].text) as Record<string, unknown>;
  }
  return {
    httpStatus: res.status,
    raw,
    isError: result?.isError,
    payload,
  };
}

async function callTool(
  toolName: string,
  args: Record<string, unknown>,
  bearerToken: string,
): Promise<McpCallResponse> {
  return mcpRequest("tools/call", { name: toolName, arguments: args }, { bearerToken });
}

describe("agent-collab-hub slice 1 (wrangler dev + D1)", () => {
  let persistDir = "";
  let devProc: ChildProcess | null = null;

  let sqlCounter = 0;
  function d1Exec(sql: string): string {
    const sqlFile = join(persistDir, `query-${++sqlCounter}.sql`);
    writeFileSync(sqlFile, sql, "utf8");
    return runWrangler([
      "d1",
      "execute",
      DB_NAME,
      "--local",
      "--persist-to",
      persistDir,
      "--file",
      sqlFile,
      "--json",
    ]);
  }

  beforeAll(async () => {
    persistDir = mkdtempSync(join(tmpdir(), "agent-collab-hub-test-"));

    // 1. Apply D1 migrations locally
    runWrangler([
      "d1",
      "migrations",
      "apply",
      DB_NAME,
      "--local",
      "--persist-to",
      persistDir,
    ]);

    // 2. Seed fictional members and SHA-256 hashed tokens
    const now = "2026-01-01T00:00:00.000Z";
    const seedSql = `
      INSERT INTO members (id, display_name, roles, projects, status, created_at, updated_at) VALUES
        ('azhan', '阿栈', '["coordinator","developer"]', '["星图","潮汐"]', 'active', '${now}', '${now}'),
        ('xiaoman', '小满', '["developer"]', '["星图"]', 'trial', '${now}', '${now}'),
        ('zhixia', '知夏', '["reviewer","architect"]', '["星图","潮汐"]', 'active', '${now}', '${now}'),
        ('qiushui', '秋水', '["developer"]', '["星图"]', 'paused', '${now}', '${now}'),
        ('dongqing', '冬青', '["developer"]', '["星图"]', 'disabled', '${now}', '${now}');
      INSERT INTO tokens (hash, member_id, label, disabled, created_at) VALUES
        ('${sha256(TOKENS.azhan)}', 'azhan', 'dev-azhan', 0, '${now}'),
        ('${sha256(TOKENS.xiaoman)}', 'xiaoman', 'dev-xiaoman', 0, '${now}'),
        ('${sha256(TOKENS.zhixia)}', 'zhixia', 'dev-zhixia', 0, '${now}'),
        ('${sha256(TOKENS.disabledToken)}', 'azhan', 'revoked', 1, '${now}'),
        ('${sha256(TOKENS.pausedMember)}', 'qiushui', 'paused', 0, '${now}'),
        ('${sha256(TOKENS.disabledMember)}', 'dongqing', 'disabled', 0, '${now}');
    `;
    d1Exec(seedSql);

    // 3. Start wrangler dev against the same persisted local D1
    devProc = spawn(
      process.execPath,
      [
        WRANGLER_JS,
        "dev",
        "--local",
        "--persist-to",
        persistDir,
        "--port",
        String(PORT),
        "--ip",
        "127.0.0.1",
      ],
      {
        cwd: ROOT,
        stdio: "ignore",
      },
    );

    await waitForHealth(BASE_URL);
  });

  afterAll(async () => {
    if (devProc && !devProc.killed) {
      if (process.platform === "win32" && devProc.pid) {
        try {
          execFileSync("taskkill", ["/PID", String(devProc.pid), "/T", "/F"], {
            stdio: "ignore",
          });
        } catch {
          devProc.kill();
        }
      } else {
        devProc.kill("SIGTERM");
      }
    }
    if (persistDir) {
      // Give workerd a brief moment to release SQLite file handles on Windows
      await new Promise((r) => setTimeout(r, 300));
      rmSync(persistDir, { recursive: true, force: true });
    }
  });

  it("enforces member token auth (header & path-form) and member status", async () => {
    const health = await fetch(`${BASE_URL}/health`);
    expect(health.status).toBe(200);

    // Missing token -> 401
    const noAuth = await mcpRequest("initialize", {});
    expect(noAuth.httpStatus).toBe(401);

    // Unknown token -> 401
    const badAuth = await mcpRequest("initialize", {}, { bearerToken: "unknown-token" });
    expect(badAuth.httpStatus).toBe(401);

    // Disabled token -> 401
    const revokedAuth = await mcpRequest("initialize", {}, { bearerToken: TOKENS.disabledToken });
    expect(revokedAuth.httpStatus).toBe(401);

    // Paused member -> 403
    const pausedAuth = await mcpRequest("initialize", {}, { bearerToken: TOKENS.pausedMember });
    expect(pausedAuth.httpStatus).toBe(403);

    // Disabled member -> 403
    const disabledAuth = await mcpRequest("initialize", {}, { bearerToken: TOKENS.disabledMember });
    expect(disabledAuth.httpStatus).toBe(403);

    // Valid Bearer header -> 200
    const bearerOk = await mcpRequest("initialize", {}, { bearerToken: TOKENS.xiaoman });
    expect(bearerOk.httpStatus).toBe(200);
    expect((bearerOk.raw.result as { member: { id: string } }).member.id).toBe("xiaoman");

    // Valid path-form /mcp/<token> -> 200
    const pathOk = await mcpRequest("initialize", {}, { pathToken: TOKENS.azhan });
    expect(pathOk.httpStatus).toBe(200);
    expect((pathOk.raw.result as { member: { id: string } }).member.id).toBe("azhan");

    // tools/list exposes all 8 member tools
    const toolsRes = await mcpRequest("tools/list", {}, { bearerToken: TOKENS.azhan });
    const tools = (toolsRes.raw.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name).sort()).toEqual([
      "acknowledge_task",
      "close_task",
      "get_task_result",
      "list_tasks",
      "reply_task",
      "start_task",
      "submit_task",
      "update_task_progress",
    ]);
  });

  it("stamps from_member from token, validates task steps, and supports list/get", async () => {
    // type=task without steps must fail
    const missingSteps = await callTool(
      "submit_task",
      { title: "无步骤任务", details: "缺少 steps", to_member: "xiaoman" },
      TOKENS.zhixia,
    );
    expect(missingSteps.isError).toBe(true);
    expect(missingSteps.payload?.error).toBe("INVALID_INPUT");

    // Spoofed from_member is ignored; server stamps zhixia
    const created = await callTool(
      "submit_task",
      {
        title: "星图核心模块开发",
        details: "这是任务正文，不应泄露进审计日志 payload",
        project: "星图",
        milestone: "1.0",
        to_member: "xiaoman",
        from_member: "azhan",
        type: "task",
        steps: ["建表", "写接口", "跑测试"],
      },
      TOKENS.zhixia,
    );
    expect(created.isError).toBe(false);
    expect(created.payload?.from_member).toBe("zhixia");
    expect(created.payload?.status).toBe("queued");
    expect(created.payload?.milestone).toBe("1.0");
    const jobId = String(created.payload?.job_id);

    const listed = await callTool(
      "list_tasks",
      { project: "星图", milestone: "1.0", to_member: "xiaoman" },
      TOKENS.xiaoman,
    );
    expect(listed.isError).toBe(false);
    const items = listed.payload as unknown as Array<{ job_id: string }>;
    expect(items.some((j) => j.job_id === jobId)).toBe(true);

    const fetched = await callTool("get_task_result", { job_id: jobId }, TOKENS.xiaoman);
    expect(fetched.isError).toBe(false);
    expect(fetched.payload?.details).toBe("这是任务正文，不应泄露进审计日志 payload");
    expect(fetched.payload?.eta_history).toEqual([]);
  });

  it("allows only one winner when two members concurrently claim the same task", async () => {
    // Role-addressed task: both azhan and xiaoman hold the 'developer' role
    const submitted = await callTool(
      "submit_task",
      {
        title: "并发抢单测试任务",
        details: "两位开发成员同时调用 start_task，只能有一位成功",
        project: "星图",
        milestone: "1.0",
        to_role: "developer",
        type: "task",
        steps: ["领取任务", "执行测试"],
      },
      TOKENS.zhixia,
    );
    expect(submitted.isError).toBe(false);
    const jobId = String(submitted.payload?.job_id);

    // Fire both start_task calls simultaneously
    const [resA, resB] = await Promise.all([
      callTool("start_task", { job_id: jobId }, TOKENS.azhan),
      callTool("start_task", { job_id: jobId }, TOKENS.xiaoman),
    ]);

    const successes = [resA, resB].filter((r) => r.isError === false);
    const failures = [resA, resB].filter((r) => r.isError === true);

    expect(successes.length).toBe(1);
    expect(failures.length).toBe(1);

    const winner = successes[0]!;
    const loser = failures[0]!;
    const winnerId = String(winner.payload?.claimed_by);
    expect(["azhan", "xiaoman"]).toContain(winnerId);
    expect(winner.payload?.status).toBe("in_progress");
    expect(winner.payload?.lease_expires_at).toBeTruthy();

    expect(loser.payload?.error).toBe("CLAIM_CONFLICT");
    expect(String(loser.payload?.message)).toContain(winnerId);

    // Winner can renew their own lease by calling start_task again (claimed_at preserved)
    const winnerToken = winnerId === "azhan" ? TOKENS.azhan : TOKENS.xiaoman;
    const loserToken = winnerId === "azhan" ? TOKENS.xiaoman : TOKENS.azhan;
    const loserId = winnerId === "azhan" ? "xiaoman" : "azhan";
    const originalClaimedAt = String(winner.payload?.claimed_at);

    await new Promise((r) => setTimeout(r, 20));
    const renewed = await callTool("start_task", { job_id: jobId }, winnerToken);
    expect(renewed.isError).toBe(false);
    expect(renewed.payload?.claimed_by).toBe(winnerId);
    expect(renewed.payload?.claimed_at).toBe(originalClaimedAt);

    // Expire the lease in D1 and verify the other member can take over and refresh claimed_at (Fix A)
    d1Exec(`UPDATE jobs SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = '${jobId}';`);
    await new Promise((r) => setTimeout(r, 20));

    const takeover = await callTool("start_task", { job_id: jobId }, loserToken);
    expect(takeover.isError).toBe(false);
    expect(takeover.payload?.claimed_by).toBe(loserId);
    expect(takeover.payload?.status).toBe("in_progress");
    expect(takeover.payload?.claimed_at).not.toBe(originalClaimedAt);
    expect(Date.parse(String(takeover.payload?.claimed_at))).toBeGreaterThan(
      Date.parse(originalClaimedAt),
    );
    expect(Date.parse(String(takeover.payload?.lease_expires_at))).toBeGreaterThan(Date.now());

    // Orphaned in_progress row with NULL claimed_by/lease_expires_at can also be taken over
    d1Exec(`UPDATE jobs SET claimed_by = NULL, lease_expires_at = NULL WHERE id = '${jobId}';`);
    const orphanTakeover = await callTool("start_task", { job_id: jobId }, winnerToken);
    expect(orphanTakeover.isError).toBe(false);
    expect(orphanTakeover.payload?.claimed_by).toBe(winnerId);
  });

  it("enforces active lease holder on progress/block/unblock/close/reply and enforces reply close permission (Fixes B & C)", async () => {
    // Role-addressed task: both azhan and xiaoman are recipients ('developer'), zhixia is NOT
    const submitted = await callTool(
      "submit_task",
      {
        title: "租约持有人与回复关单权限测试",
        details: "验证租约期内只有持有人能修改或关闭，且无权限者回复不关原单",
        project: "星图",
        to_role: "developer",
        type: "task",
        steps: ["步骤一", "步骤二"],
        eta: "2026-01-03T10:00:00.000Z",
      },
      TOKENS.zhixia,
    );
    expect(submitted.isError).toBe(false);
    const jobId = String(submitted.payload?.job_id);

    // Non-recipient cannot acknowledge or start (403 FORBIDDEN)
    const nonRecipientAck = await callTool("acknowledge_task", { job_id: jobId }, TOKENS.zhixia);
    expect(nonRecipientAck.isError).toBe(true);
    expect(nonRecipientAck.payload?.error).toBe("FORBIDDEN");

    const nonRecipientStart = await callTool("start_task", { job_id: jobId }, TOKENS.zhixia);
    expect(nonRecipientStart.isError).toBe(true);
    expect(nonRecipientStart.payload?.error).toBe("FORBIDDEN");

    // In queued state (unclaimed), a recipient may still fill milestone
    const milestoneInQueued = await callTool(
      "update_task_progress",
      { job_id: jobId, milestone: "1.1" },
      TOKENS.xiaoman,
    );
    expect(milestoneInQueued.isError).toBe(false);
    expect(milestoneInQueued.payload?.milestone).toBe("1.1");

    // azhan claims the task -> active lease
    const claimed = await callTool("start_task", { job_id: jobId }, TOKENS.azhan);
    expect(claimed.isError).toBe(false);
    const azhanClaimedAt = String(claimed.payload?.claimed_at);

    // Fix B (in_progress): non-holder xiaoman is rejected with CLAIM_CONFLICT for progress/eta/milestone/block/close/reply
    const nonHolderStep = await callTool(
      "update_task_progress",
      { job_id: jobId, current_step: 1 },
      TOKENS.xiaoman,
    );
    expect(nonHolderStep.isError).toBe(true);
    expect(nonHolderStep.payload?.error).toBe("CLAIM_CONFLICT");
    expect(String(nonHolderStep.payload?.message)).toContain("azhan");

    const nonHolderEta = await callTool(
      "update_task_progress",
      { job_id: jobId, eta: "2026-01-03T12:00:00.000Z", eta_reason: "非持有人尝试改 ETA" },
      TOKENS.xiaoman,
    );
    expect(nonHolderEta.isError).toBe(true);
    expect(nonHolderEta.payload?.error).toBe("CLAIM_CONFLICT");

    const nonHolderMilestone = await callTool(
      "update_task_progress",
      { job_id: jobId, milestone: "1.2" },
      TOKENS.xiaoman,
    );
    expect(nonHolderMilestone.isError).toBe(true);
    expect(nonHolderMilestone.payload?.error).toBe("CLAIM_CONFLICT");

    const nonHolderBlock = await callTool(
      "update_task_progress",
      { job_id: jobId, block_reason: "非持有人尝试挂起", block_waiting_on: "zhixia" },
      TOKENS.xiaoman,
    );
    expect(nonHolderBlock.isError).toBe(true);
    expect(nonHolderBlock.payload?.error).toBe("CLAIM_CONFLICT");

    const nonHolderClose = await callTool(
      "close_task",
      { job_id: jobId, note: "非持有人尝试关闭" },
      TOKENS.xiaoman,
    );
    expect(nonHolderClose.isError).toBe(true);
    expect(nonHolderClose.payload?.error).toBe("CLAIM_CONFLICT");

    const nonHolderReply = await callTool(
      "reply_task",
      { job_id: jobId, title: "非持有人回复（原单有活动租约）", details: "回复照常创建，但不应关闭原单" },
      TOKENS.xiaoman,
    );
    expect(nonHolderReply.isError).toBe(false);
    expect(nonHolderReply.payload?.reply_to).toBe(jobId);
    const nonHolderReplyId = String(nonHolderReply.payload?.job_id);

    const nonHolderSubmitReply = await callTool(
      "submit_task",
      {
        title: "非持有人带 reply_to 提交（原单有活动租约）",
        details: "回复照常创建，但不应关闭原单",
        type: "notice",
        reply_to: jobId,
      },
      TOKENS.xiaoman,
    );
    expect(nonHolderSubmitReply.isError).toBe(false);
    expect(nonHolderSubmitReply.payload?.reply_to).toBe(jobId);
    const nonHolderSubmitReplyId = String(nonHolderSubmitReply.payload?.job_id);

    // Parent must remain in_progress and unclosed; audit must record reply_close_skipped (reason=lease_held_by_other)
    const parentAfterNonHolderReplies = await callTool("get_task_result", { job_id: jobId }, TOKENS.azhan);
    expect(parentAfterNonHolderReplies.payload?.status).toBe("in_progress");
    expect(parentAfterNonHolderReplies.payload?.closed_via).toBeNull();

    const leaseSkipAuditRaw = d1Exec(
      `SELECT actor, action, payload FROM audit_events WHERE job_id = '${jobId}' AND action = 'reply_close_skipped' ORDER BY id ASC;`,
    );
    const leaseSkipAuditRows =
      (JSON.parse(leaseSkipAuditRaw) as Array<{
        results: Array<{ actor: string; action: string; payload: string }>;
      }>)[0]?.results ?? [];
    expect(leaseSkipAuditRows.length).toBe(2);
    expect(JSON.parse(leaseSkipAuditRows[0]!.payload)).toMatchObject({
      reply_job_id: nonHolderReplyId,
      reason: "lease_held_by_other",
      claimed_by: "azhan",
    });
    expect(JSON.parse(leaseSkipAuditRows[1]!.payload)).toMatchObject({
      reply_job_id: nonHolderSubmitReplyId,
      reason: "lease_held_by_other",
      claimed_by: "azhan",
    });

    // Holder azhan blocks the task -> status=blocked while lease is still active
    const holderBlock = await callTool(
      "update_task_progress",
      { job_id: jobId, block_reason: "等待外部接口确认", block_waiting_on: "zhixia" },
      TOKENS.azhan,
    );
    expect(holderBlock.isError).toBe(false);
    expect(holderBlock.payload?.status).toBe("blocked");

    // start_task on a blocked task with active lease: holder gets INVALID_STATE, non-holder gets CLAIM_CONFLICT
    const startBlockedByHolder = await callTool("start_task", { job_id: jobId }, TOKENS.azhan);
    expect(startBlockedByHolder.isError).toBe(true);
    expect(startBlockedByHolder.payload?.error).toBe("INVALID_STATE");

    const startBlockedByOther = await callTool("start_task", { job_id: jobId }, TOKENS.xiaoman);
    expect(startBlockedByOther.isError).toBe(true);
    expect(startBlockedByOther.payload?.error).toBe("CLAIM_CONFLICT");
    expect(String(startBlockedByOther.payload?.message)).toContain("azhan");

    // Fix B (blocked): non-holder xiaoman cannot unblock or close during active lease
    const nonHolderUnblock = await callTool(
      "update_task_progress",
      { job_id: jobId, unblock: true },
      TOKENS.xiaoman,
    );
    expect(nonHolderUnblock.isError).toBe(true);
    expect(nonHolderUnblock.payload?.error).toBe("CLAIM_CONFLICT");

    const nonHolderCloseBlocked = await callTool(
      "close_task",
      { job_id: jobId, note: "挂起中非持有人尝试关闭" },
      TOKENS.xiaoman,
    );
    expect(nonHolderCloseBlocked.isError).toBe(true);
    expect(nonHolderCloseBlocked.payload?.error).toBe("CLAIM_CONFLICT");

    // Holder azhan unblocks -> claimed_by and claimed_at unchanged, lease renewed
    const holderUnblock = await callTool(
      "update_task_progress",
      { job_id: jobId, unblock: true },
      TOKENS.azhan,
    );
    expect(holderUnblock.isError).toBe(false);
    expect(holderUnblock.payload?.status).toBe("in_progress");
    expect(holderUnblock.payload?.claimed_by).toBe("azhan");
    expect(holderUnblock.payload?.claimed_at).toBe(azhanClaimedAt);

    // Fix C: unauthorized member (zhixia is neither recipient nor holder) replies -> reply created, parent NOT closed, audit records reason=reply_without_close_permission
    const unauthReply = await callTool(
      "reply_task",
      {
        job_id: jobId,
        title: "旁观成员补充说明",
        details: "无关闭权限，仅附加回复，不应关闭原单",
      },
      TOKENS.zhixia,
    );
    expect(unauthReply.isError).toBe(false);
    expect(unauthReply.payload?.reply_to).toBe(jobId);

    const parentAfterUnauthReply = await callTool("get_task_result", { job_id: jobId }, TOKENS.azhan);
    expect(parentAfterUnauthReply.payload?.status).toBe("in_progress");
    expect(parentAfterUnauthReply.payload?.closed_via).toBeNull();

    const skipAuditRaw = d1Exec(
      `SELECT action, payload FROM audit_events WHERE job_id = '${jobId}' AND action = 'reply_close_skipped' AND actor = 'zhixia';`,
    );
    const skipAuditRows =
      (JSON.parse(skipAuditRaw) as Array<{ results: Array<{ action: string; payload: string }> }>)[0]
        ?.results ?? [];
    expect(skipAuditRows.length).toBe(1);
    expect(JSON.parse(skipAuditRows[0]!.payload)).toMatchObject({
      reason: "reply_without_close_permission",
    });

    // Slice 2 Item 2: blocked task with EXPIRED lease can be taken over via start_task, refreshing claimed_at, lease_expires_at, and clearing block fields
    const reblock = await callTool(
      "update_task_progress",
      { job_id: jobId, block_reason: "挂起后租约过期测试", block_waiting_on: "zhixia" },
      TOKENS.azhan,
    );
    expect(reblock.isError).toBe(false);
    expect(reblock.payload?.status).toBe("blocked");

    d1Exec(`UPDATE jobs SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = '${jobId}';`);
    await new Promise((r) => setTimeout(r, 20));

    const blockedTakeover = await callTool("start_task", { job_id: jobId }, TOKENS.xiaoman);
    expect(blockedTakeover.isError).toBe(false);
    expect(blockedTakeover.payload?.status).toBe("in_progress");
    expect(blockedTakeover.payload?.claimed_by).toBe("xiaoman");
    expect(blockedTakeover.payload?.claimed_at).not.toBe(azhanClaimedAt);
    expect(Date.parse(String(blockedTakeover.payload?.claimed_at))).toBeGreaterThan(
      Date.parse(azhanClaimedAt),
    );
    expect(Date.parse(String(blockedTakeover.payload?.lease_expires_at))).toBeGreaterThan(Date.now());
    expect(blockedTakeover.payload?.block_reason).toBeNull();
    expect(blockedTakeover.payload?.block_waiting_on).toBeNull();

    // New holder xiaoman can reply and auto-close the task
    const holderReply = await callTool(
      "reply_task",
      { job_id: jobId, title: "新持有人正式交付", details: "接管后的持有人回复应自动关闭原单" },
      TOKENS.xiaoman,
    );
    expect(holderReply.isError).toBe(false);
    const parentAfterHolderReply = await callTool("get_task_result", { job_id: jobId }, TOKENS.xiaoman);
    expect(parentAfterHolderReply.payload?.status).toBe("done");
    expect(parentAfterHolderReply.payload?.closed_by).toBe("xiaoman");
  });

  it("tracks acknowledge, progress, ETA history, block/unblock, reply auto-close, and close", async () => {
    const submitted = await callTool(
      "submit_task",
      {
        title: "全生命周期流转测试",
        details: "验证回执、开始、进度、ETA 留痕、卡住恢复、回复自动关闭",
        project: "潮汐",
        milestone: "0.2",
        to_member: "xiaoman",
        type: "task",
        steps: ["步一", "步二"],
        eta: "2026-01-02T10:00:00.000Z",
      },
      TOKENS.zhixia,
    );
    const jobId = String(submitted.payload?.job_id);

    // queued -> acknowledged
    const ack = await callTool("acknowledge_task", { job_id: jobId }, TOKENS.xiaoman);
    expect(ack.isError).toBe(false);
    expect(ack.payload?.status).toBe("acknowledged");

    // acknowledged -> in_progress
    const started = await callTool("start_task", { job_id: jobId }, TOKENS.xiaoman);
    expect(started.isError).toBe(false);
    expect(started.payload?.status).toBe("in_progress");

    // Changing existing ETA without eta_reason fails
    const badEta = await callTool(
      "update_task_progress",
      { job_id: jobId, eta: "2026-01-02T12:00:00.000Z" },
      TOKENS.xiaoman,
    );
    expect(badEta.isError).toBe(true);
    expect(badEta.payload?.error).toBe("INVALID_INPUT");

    // Changing ETA with reason succeeds and appends old value to eta_history
    const goodEta = await callTool(
      "update_task_progress",
      {
        job_id: jobId,
        current_step: 1,
        eta: "2026-01-02T12:00:00.000Z",
        eta_reason: "补充边界测试用例",
      },
      TOKENS.xiaoman,
    );
    expect(goodEta.isError).toBe(false);
    expect(goodEta.payload?.current_step).toBe(1);
    expect(goodEta.payload?.eta).toBe("2026-01-02T12:00:00.000Z");
    expect(goodEta.payload?.eta_history).toEqual([
      expect.objectContaining({
        eta: "2026-01-02T10:00:00.000Z",
        reason: "补充边界测试用例",
        changed_by: "xiaoman",
      }),
    ]);

    // Block requires both block_reason and block_waiting_on
    const badBlock = await callTool(
      "update_task_progress",
      { job_id: jobId, block_reason: "等接口确认" },
      TOKENS.xiaoman,
    );
    expect(badBlock.isError).toBe(true);

    const blocked = await callTool(
      "update_task_progress",
      { job_id: jobId, block_reason: "等接口确认", block_waiting_on: "zhixia" },
      TOKENS.xiaoman,
    );
    expect(blocked.isError).toBe(false);
    expect(blocked.payload?.status).toBe("blocked");

    const unblocked = await callTool(
      "update_task_progress",
      { job_id: jobId, unblock: true },
      TOKENS.xiaoman,
    );
    expect(unblocked.isError).toBe(false);
    expect(unblocked.payload?.status).toBe("in_progress");

    // reply_task inherits project/milestone and auto-closes original job
    const reply = await callTool(
      "reply_task",
      {
        job_id: jobId,
        title: "交付结果",
        details: "已完成全部步骤并附测试报告",
      },
      TOKENS.xiaoman,
    );
    expect(reply.isError).toBe(false);
    expect(reply.payload?.project).toBe("潮汐");
    expect(reply.payload?.milestone).toBe("0.2");
    expect(reply.payload?.to_member).toBe("zhixia");
    const replyId = String(reply.payload?.job_id);

    const originalAfterReply = await callTool("get_task_result", { job_id: jobId }, TOKENS.zhixia);
    expect(originalAfterReply.payload?.status).toBe("done");
    expect(originalAfterReply.payload?.closed_by).toBe("xiaoman");
    expect(originalAfterReply.payload?.closed_via).toBe(replyId);

    // zhixia closes the reply
    const closedReply = await callTool(
      "close_task",
      { job_id: replyId, note: "验收通过" },
      TOKENS.zhixia,
    );
    expect(closedReply.isError).toBe(false);
    expect(closedReply.payload?.status).toBe("done");
    expect(closedReply.payload?.close_note).toBe("验收通过");

    // Re-closing a done job fails
    const reclose = await callTool("close_task", { job_id: replyId }, TOKENS.zhixia);
    expect(reclose.isError).toBe(true);
    expect(reclose.payload?.error).toBe("INVALID_STATE");
  });

  it("enforces append-only audit_events and eta_history and omits full details from audit payload", () => {
    const auditRaw = d1Exec("SELECT action, payload FROM audit_events;");
    const parsed = JSON.parse(auditRaw) as Array<{
      results: Array<{ action: string; payload: string }>;
    }>;
    const rows = parsed[0]?.results ?? [];
    const actions = new Set(rows.map((r) => r.action));
    expect(actions.has("submit")).toBe(true);
    expect(actions.has("acknowledge")).toBe(true);
    expect(actions.has("start")).toBe(true);
    expect(actions.has("renew_lease")).toBe(true);
    expect(actions.has("takeover")).toBe(true);
    expect(actions.has("block")).toBe(true);
    expect(actions.has("unblock")).toBe(true);
    expect(actions.has("close")).toBe(true);

    // Audit payloads must never contain full details body text
    for (const row of rows) {
      expect(row.payload).not.toContain("不应泄露进审计日志");
    }

    // Append-only triggers block UPDATE and DELETE on audit_events and eta_history
    expect(() => d1Exec("UPDATE audit_events SET action = 'tampered';")).toThrow();
    expect(() => d1Exec("DELETE FROM audit_events;")).toThrow();
    expect(() => d1Exec("UPDATE eta_history SET reason = 'tampered';")).toThrow();
    expect(() => d1Exec("DELETE FROM eta_history;")).toThrow();
  });
});
