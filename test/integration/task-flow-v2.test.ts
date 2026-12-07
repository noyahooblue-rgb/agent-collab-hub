import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { McpBoardSummaryResponse, SpaceTaskDetailResponse } from "../../src/space.ts";

const ROOT = resolve(process.cwd());
const WRANGLER_JS = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const DB_NAME = "agent-collab-hub-db";

const TOKENS = {
  lead: "test-tfv2-lead-001",
  devA: "test-tfv2-deva-002",
  devB: "test-tfv2-devb-003",
  viewer: "test-tfv2-viewer-004",
};

const CANARY_EVENT_BODY = "CANARY_PRIVATE_EVENT_CONTENT_999";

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
      // retry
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

async function mcpCall(
  baseUrl: string,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const body = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ text?: string }> };
    error?: Record<string, unknown>;
  };
  const text = body.result?.content?.[0]?.text ?? "{}";
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    parsed = { raw: text };
  }
  return {
    ok: res.ok && !body.result?.isError && !body.error,
    status: res.status,
    data: body.error ?? parsed,
  };
}

describe("agent-collab-hub task flow v2 (migration 0006, single-ticket, WIP limit, accept/reopen/reassign/merge, board MCP, patrol dedup)", () => {
  let persistDir = "";
  let sqlCounter = 0;
  let devProc: ChildProcess | null = null;
  const PORT = 18797;
  const BASE_URL = `http://127.0.0.1:${PORT}`;

  function d1Exec(sql: string): string {
    const sqlFile = join(persistDir, `tfv2-q-${++sqlCounter}.sql`);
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
    persistDir = mkdtempSync(join(tmpdir(), "agent-collab-hub-tfv2-"));
    runWrangler(["d1", "migrations", "apply", DB_NAME, "--local", "--persist-to", persistDir]);

    const now = new Date().toISOString();
    d1Exec(`
      INSERT INTO members (id, display_name, roles, projects, status, created_at, updated_at) VALUES
        ('azhan', '阿栈', '["coordinator","architect"]', '["星图"]', 'active', '${now}', '${now}'),
        ('xiaoman', '小满', '["developer"]', '["星图"]', 'active', '${now}', '${now}'),
        ('qinghe', '青禾', '["developer"]', '["星图"]', 'active', '${now}', '${now}'),
        ('board_viewer', '访客', '["viewer"]', '["星图"]', 'active', '${now}', '${now}');

      INSERT INTO tokens (hash, member_id, label, disabled, created_at) VALUES
        ('${sha256(TOKENS.lead)}', 'azhan', 'lead', 0, '${now}'),
        ('${sha256(TOKENS.devA)}', 'xiaoman', 'deva', 0, '${now}'),
        ('${sha256(TOKENS.devB)}', 'qinghe', 'devb', 0, '${now}'),
        ('${sha256(TOKENS.viewer)}', 'board_viewer', 'viewer', 0, '${now}');
    `);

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
        "--test-scheduled",
        "--var",
        "MAX_IN_PROGRESS_PER_MEMBER:2",
      ],
      { cwd: ROOT, stdio: "ignore" },
    );
    await waitForHealth(BASE_URL);
  }, 60000);

  afterAll(async () => {
    killProc(devProc);
    if (persistDir) {
      await new Promise((r) => setTimeout(r, 300));
      rmSync(persistDir, { recursive: true, force: true });
    }
  });

  it("supports acceptance_criteria, mine/open todo query, WIP limit (2), single-ticket reply_task, accept/reopen/reassign, and zero-leak Space detail", async () => {
    // 1. Submit 3 tasks with acceptance_criteria (2 to xiaoman, 1 to developer role)
    const t1 = await mcpCall(BASE_URL, TOKENS.lead, "submit_task", {
      title: "实现订单导出接口",
      details: "导出 CSV",
      project: "星图",
      milestone: "v2.0",
      to_member: "xiaoman",
      type: "task",
      steps: ["设计", "编码", "测试"],
      acceptance_criteria: "CSV 包含表头且单测全绿",
    });
    expect(t1.ok).toBe(true);
    expect(t1.data.acceptance_criteria).toBe("CSV 包含表头且单测全绿");
    const id1 = String(t1.data.job_id);

    const t2 = await mcpCall(BASE_URL, TOKENS.lead, "submit_task", {
      title: "补充支付回调幂等校验",
      details: "幂等键去重",
      project: "星图",
      milestone: "v2.0",
      to_role: "developer",
      type: "task",
      steps: ["编码", "测试"],
    });
    expect(t2.ok).toBe(true);
    const id2 = String(t2.data.job_id);

    const t3 = await mcpCall(BASE_URL, TOKENS.lead, "submit_task", {
      title: "清理缓存预热脚本",
      details: "移除旧键",
      project: "星图",
      milestone: "v2.0",
      to_member: "xiaoman",
      type: "task",
      steps: ["执行"],
    });
    expect(t3.ok).toBe(true);
    const id3 = String(t3.data.job_id);

    // 2. list_tasks(mine=true, open=true) matches to_member + to_role
    const myTodo = await mcpCall(BASE_URL, TOKENS.devA, "list_tasks", {
      mine: true,
      open: true,
      limit: 20,
    });
    expect(myTodo.ok).toBe(true);
    const todoIds = (myTodo.data as unknown as Array<{ job_id: string }>).map((j) => j.job_id);
    expect(todoIds).toContain(id1);
    expect(todoIds).toContain(id2);
    expect(todoIds).toContain(id3);

    // 3. WIP limit = 2: xiaoman can claim id1 & id2, self-renew id1, but 3rd concurrent claim (id3) fails with WIP_LIMIT_EXCEEDED
    expect((await mcpCall(BASE_URL, TOKENS.devA, "start_task", { job_id: id1 })).ok).toBe(true);
    expect((await mcpCall(BASE_URL, TOKENS.devA, "start_task", { job_id: id2 })).ok).toBe(true);
    expect((await mcpCall(BASE_URL, TOKENS.devA, "start_task", { job_id: id1 })).ok).toBe(true);

    const thirdClaim = await mcpCall(BASE_URL, TOKENS.devA, "start_task", { job_id: id3 });
    expect(thirdClaim.ok).toBe(false);
    expect(thirdClaim.data.error).toBe("WIP_LIMIT_EXCEEDED");

    // 4. Single-ticket reply_task appends to job_events without creating a new job row
    const delivery = await mcpCall(BASE_URL, TOKENS.devA, "reply_task", {
      job_id: id1,
      title: "首次交付",
      details: CANARY_EVENT_BODY,
      event_type: "delivery",
      links: ["https://example.com/pr/1"],
    });
    expect(delivery.ok).toBe(true);
    expect(delivery.data.job_id).toBe(id1);
    expect(delivery.data.to_member).toBe("azhan");
    expect((delivery.data.events as Array<{ event_type: string }>).length).toBe(1);

    // Verify Space task detail exposes job_events metadata WITHOUT leaking CANARY_EVENT_BODY
    // and computes next_actor/next_action ("轮到 阿栈：验收结单")
    const spaceDetailRes = await fetch(`${BASE_URL}/api/space/task/${id1}`, {
      headers: { Authorization: `Bearer ${TOKENS.viewer}` },
    });
    expect(spaceDetailRes.status).toBe(200);
    const spaceDetailText = await spaceDetailRes.text();
    expect(spaceDetailText).not.toContain(CANARY_EVENT_BODY);
    const spaceDetail = JSON.parse(spaceDetailText) as SpaceTaskDetailResponse;
    expect(spaceDetail.job_events).toHaveLength(1);
    expect(spaceDetail.job_events[0]?.event_type).toBe("delivery");
    expect(spaceDetail.task.next_actor).toBe("azhan");
    expect(spaceDetail.task.next_action).toBe("验收结单");

    // 5. Verifier (from_member azhan) accepts id1 -> immediately done (closed_via=accept), freeing WIP slot
    const accepted = await mcpCall(BASE_URL, TOKENS.lead, "accept_task", {
      job_id: id1,
      note: "全部验收标准满足",
    });
    expect(accepted.ok).toBe(true);
    expect(accepted.data.status).toBe("done");
    expect(accepted.data.closed_by).toBe("azhan");
    expect(accepted.data.closed_via).toBe("accept");

    // open=true now excludes id1
    const afterAccept = await mcpCall(BASE_URL, TOKENS.devA, "list_tasks", {
      mine: true,
      open: true,
      limit: 20,
    });
    const openIds = (afterAccept.data as unknown as Array<{ job_id: string }>).map((j) => j.job_id);
    expect(openIds).not.toContain(id1);

    // 6. Reopen (done -> in_progress) and Reassign (rejects arbitrary third party, allows handoff among ticket roles)
    const reopened = await mcpCall(BASE_URL, TOKENS.lead, "reopen_task", {
      job_id: id1,
      reason: "补一例边界测试",
      to_member: "xiaoman",
    });
    expect(reopened.ok).toBe(true);
    expect(reopened.data.status).toBe("in_progress");
    expect(reopened.data.closed_at).toBeNull();

    // Arbitrary reassignment to unrelated member qinghe must be rejected (403 FORBIDDEN)
    const badReassign = await mcpCall(BASE_URL, TOKENS.lead, "reassign_task", {
      job_id: id1,
      to_member: "qinghe",
      reason: "禁止随意改派给无关成员",
    });
    expect(badReassign.ok).toBe(false);
    expect(badReassign.data.error).toBe("FORBIDDEN");

    // Switching back to ticket's established verifier (azhan = from_member) succeeds and releases xiaoman's lease
    const reassigned = await mcpCall(BASE_URL, TOKENS.lead, "reassign_task", {
      job_id: id1,
      to_member: "azhan",
      reason: "交由验收人复核",
    });
    expect(reassigned.ok).toBe(true);
    expect(reassigned.data.to_member).toBe("azhan");
    expect(reassigned.data.status).toBe("queued");
    expect(reassigned.data.claimed_by).toBeNull();

    // 7. Submitter (from_member azhan) can also close_task directly even while xiaoman holds id2
    const closedByLead = await mcpCall(BASE_URL, TOKENS.lead, "close_task", {
      job_id: id2,
      note: "发单人直接结单",
    });
    expect(closedByLead.ok).toBe(true);
    expect(closedByLead.data.status).toBe("done");
    expect(closedByLead.data.closed_by).toBe("azhan");
  });

  it("detects duplicate_candidate via patrol (alert only), supports merge_task, and serves get_board_summary", async () => {
    const d1 = await mcpCall(BASE_URL, TOKENS.lead, "submit_task", {
      title: "修复登录令牌刷新超时问题",
      details: "主单",
      project: "潮汐",
      to_member: "xiaoman",
      type: "task",
      steps: ["定位", "修复"],
    });
    const d2 = await mcpCall(BASE_URL, TOKENS.lead, "submit_task", {
      title: "修复登录令牌刷新超时问题处理",
      details: "疑似重复单",
      project: "潮汐",
      to_member: "qinghe",
      type: "task",
      steps: ["排查"],
    });
    const targetId = String(d1.data.job_id);
    const dupId = String(d2.data.job_id);

    // Run patrol -> detects duplicate_candidate alert, does NOT auto-merge either job
    const patrolRes = await fetch(`${BASE_URL}/cdn-cgi/local/scheduled`);
    expect(patrolRes.status).toBe(200);

    const boardRes = await mcpCall(BASE_URL, TOKENS.lead, "get_board_summary", { project: "潮汐" });
    expect(boardRes.ok).toBe(true);
    const summary = boardRes.data as unknown as McpBoardSummaryResponse;
    expect(summary.duplicate_alerts.some((a) => a.category === "duplicate_candidate")).toBe(true);
    const chaoxi = summary.projects.find((p) => p.project === "潮汐")!;
    expect(chaoxi.open_count).toBe(2);
    expect(chaoxi.open_tasks.every((t) => typeof t.stalled_days === "number")).toBe(true);
    expect(chaoxi.open_tasks.every((t) => Boolean(t.next_actor && t.next_action))).toBe(true);

    // Merge dupId into targetId -> dupId closed (closed_via=merged, merged_into=targetId), targetId still open with merged_from event
    const merged = await mcpCall(BASE_URL, TOKENS.lead, "merge_task", {
      source_job_id: dupId,
      target_job_id: targetId,
      note: "合并重复提交",
    });
    expect(merged.ok).toBe(true);
    const mergePayload = merged.data as unknown as {
      source: { status: string; closed_via: string; merged_into: string };
      target: { status: string; events: Array<{ event_type: string }> };
    };
    expect(mergePayload.source.status).toBe("done");
    expect(mergePayload.source.closed_via).toBe("merged");
    expect(mergePayload.source.merged_into).toBe(targetId);
    expect(mergePayload.target.status).toBe("queued");
    expect(mergePayload.target.events.some((e) => e.event_type === "merged_from")).toBe(true);
  });
});
