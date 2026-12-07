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

    // 3b. Security: non-participant (qinghe) CANNOT hijack id1 via reply_task(to_member=qinghe), accept_task, or reassign_task
    const hijackReply = await mcpCall(BASE_URL, TOKENS.devB, "reply_task", {
      job_id: id1,
      details: "越权改路由尝试",
      to_member: "qinghe",
    });
    expect(hijackReply.ok).toBe(false);
    expect(hijackReply.data.error).toBe("FORBIDDEN");

    // Non-participant CAN append a pure comment, which must NOT grant reassign/accept permissions
    const pureComment = await mcpCall(BASE_URL, TOKENS.devB, "reply_task", {
      job_id: id1,
      details: "旁观成员纯评论",
      event_type: "comment",
    });
    expect(pureComment.ok).toBe(true);
    expect(pureComment.data.to_member).toBe("xiaoman");

    const unauthAccept = await mcpCall(BASE_URL, TOKENS.devB, "accept_task", { job_id: id1 });
    expect(unauthAccept.ok).toBe(false);
    expect(unauthAccept.data.error).toBe("FORBIDDEN");

    const unauthReassign = await mcpCall(BASE_URL, TOKENS.devB, "reassign_task", {
      job_id: id1,
      to_member: "azhan",
    });
    expect(unauthReassign.ok).toBe(false);
    expect(unauthReassign.data.error).toBe("FORBIDDEN");

    // 4. Single-ticket reply_task(delivery) appends to job_events, routes to azhan, AND releases xiaoman's WIP slot immediately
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
    expect(delivery.data.claimed_by).toBeNull();
    expect(delivery.data.status).toBe("queued");
    expect((delivery.data.events as Array<{ event_type: string }>).length).toBe(2);

    // Because delivery freed xiaoman's WIP slot, xiaoman can now claim id3 immediately BEFORE id1 is accepted!
    const claimId3AfterDelivery = await mcpCall(BASE_URL, TOKENS.devA, "start_task", { job_id: id3 });
    expect(claimId3AfterDelivery.ok).toBe(true);
    // Close id3 so xiaoman returns to 1/2 WIP for subsequent assertions
    expect((await mcpCall(BASE_URL, TOKENS.devA, "close_task", { job_id: id3 })).ok).toBe(true);

    // Verifier azhan sees id1 in list_tasks(mine=true, open=true) with my_turn=true & next_actor=azhan
    const leadTodo = await mcpCall(BASE_URL, TOKENS.lead, "list_tasks", {
      mine: true,
      open: true,
      my_turn: true,
      limit: 20,
    });
    expect(leadTodo.ok).toBe(true);
    const leadItems = leadTodo.data as unknown as Array<{
      job_id: string;
      next_actor: string;
      next_action: string;
      my_turn: boolean;
    }>;
    const deliveredItem = leadItems.find((j) => j.job_id === id1);
    expect(deliveredItem).toBeDefined();
    expect(deliveredItem?.next_actor).toBe("azhan");
    expect(deliveredItem?.next_action).toBe("验收结单");
    expect(deliveredItem?.my_turn).toBe(true);

    // Verify Space task detail exposes job_events metadata WITHOUT leaking CANARY_EVENT_BODY
    // and computes next_actor/next_action ("轮到 阿栈：验收结单")
    const spaceDetailRes = await fetch(`${BASE_URL}/api/space/task/${id1}`, {
      headers: { Authorization: `Bearer ${TOKENS.viewer}` },
    });
    expect(spaceDetailRes.status).toBe(200);
    const spaceDetailText = await spaceDetailRes.text();
    expect(spaceDetailText).not.toContain(CANARY_EVENT_BODY);
    const spaceDetail = JSON.parse(spaceDetailText) as SpaceTaskDetailResponse;
    expect(spaceDetail.job_events).toHaveLength(2);
    expect(spaceDetail.job_events[1]?.event_type).toBe("delivery");
    expect(spaceDetail.task.next_actor).toBe("azhan");
    expect(spaceDetail.task.next_action).toBe("验收结单");

    // 5. Verifier (from_member azhan) accepts id1 -> immediately done (closed_via=accept)
    const accepted = await mcpCall(BASE_URL, TOKENS.lead, "accept_task", {
      job_id: id1,
      note: "全部验收标准满足",
    });
    expect(accepted.ok).toBe(true);
    expect(accepted.data.status).toBe("done");
    expect(accepted.data.closed_by).toBe("azhan");
    expect(accepted.data.closed_via).toBe("accept");

    // Replying to a closed (done) job must be rejected (409 INVALID_STATE; must reopen first)
    const replyClosed = await mcpCall(BASE_URL, TOKENS.lead, "reply_task", {
      job_id: id1,
      details: "已结单不应允许直接回复",
    });
    expect(replyClosed.ok).toBe(false);
    expect(replyClosed.data.error).toBe("INVALID_STATE");

    // open=true now excludes id1
    const afterAccept = await mcpCall(BASE_URL, TOKENS.devA, "list_tasks", {
      mine: true,
      open: true,
      limit: 20,
    });
    const openIds = (afterAccept.data as unknown as Array<{ job_id: string }>).map((j) => j.job_id);
    expect(openIds).not.toContain(id1);

    // 6. Reopen (done -> in_progress) does NOT stamp unclaimed xiaoman as claimed_by;
    //    and reassign rejects unrelated qinghe even though qinghe commented earlier!
    const reopened = await mcpCall(BASE_URL, TOKENS.lead, "reopen_task", {
      job_id: id1,
      reason: "补一例边界测试",
      to_member: "xiaoman",
    });
    expect(reopened.ok).toBe(true);
    expect(reopened.data.status).toBe("in_progress");
    expect(reopened.data.closed_at).toBeNull();
    expect(reopened.data.claimed_by).toBeNull();

    // Arbitrary reassignment to qinghe must STILL be rejected (403 FORBIDDEN) — job_events does NOT expand allowed list
    const badReassign = await mcpCall(BASE_URL, TOKENS.lead, "reassign_task", {
      job_id: id1,
      to_member: "qinghe",
      reason: "禁止随意改派给无关成员",
    });
    expect(badReassign.ok).toBe(false);
    expect(badReassign.data.error).toBe("FORBIDDEN");

    // Switching back to ticket's established verifier (azhan = from_member) succeeds
    const reassigned = await mcpCall(BASE_URL, TOKENS.lead, "reassign_task", {
      job_id: id1,
      to_member: "azhan",
      reason: "交由验收人复核",
    });
    expect(reassigned.ok).toBe(true);
    expect(reassigned.data.to_member).toBe("azhan");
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

    // Unauthorized merge by qinghe (not a participant of targetId) -> 403 FORBIDDEN
    const unauthMerge = await mcpCall(BASE_URL, TOKENS.devB, "merge_task", {
      source_job_id: dupId,
      target_job_id: targetId,
      note: "非目标单参与者越权合并",
    });
    expect(unauthMerge.ok).toBe(false);
    expect(unauthMerge.data.error).toBe("FORBIDDEN");

    // Merge dupId into targetId by azhan (submitter of both) -> succeeds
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

    // Merge chain prevention: merging targetId (which already received dupId) into another job must be rejected
    const d3 = await mcpCall(BASE_URL, TOKENS.lead, "submit_task", {
      title: "第三张无关单",
      details: "测试合并链拦截",
      project: "潮汐",
      to_member: "xiaoman",
      type: "task",
      steps: ["步一"],
    });
    const thirdId = String(d3.data.job_id);
    const chainMerge = await mcpCall(BASE_URL, TOKENS.lead, "merge_task", {
      source_job_id: targetId,
      target_job_id: thirdId,
    });
    expect(chainMerge.ok).toBe(false);
    expect(chainMerge.data.error).toBe("INVALID_STATE");

    // Merging into a closed/merged target (dupId) must also be rejected
    const intoClosedMerge = await mcpCall(BASE_URL, TOKENS.lead, "merge_task", {
      source_job_id: thirdId,
      target_job_id: dupId,
    });
    expect(intoClosedMerge.ok).toBe(false);
    expect(intoClosedMerge.data.error).toBe("INVALID_STATE");
  });

  it("supports full delivery -> rework return -> re-claim -> blocked delivery -> accept cycle and enforces 403 on unauthorized actions", async () => {
    const created = await mcpCall(BASE_URL, TOKENS.lead, "submit_task", {
      title: "交付退回再领闭环验证",
      details: "验证 delivered_by 允许退回执行人、blocked 交付置 queued 与统一 403 越权拦截",
      project: "星图",
      milestone: "v2.1",
      to_member: "xiaoman",
      type: "task",
      steps: ["开发", "返工", "验收"],
      acceptance_criteria: "返工通过后验收结单",
    });
    expect(created.ok).toBe(true);
    const jobId = String(created.data.job_id);

    // 1. xiaoman claims & delivers (records delivered_by=xiaoman, routes to azhan, releases lease)
    expect((await mcpCall(BASE_URL, TOKENS.devA, "start_task", { job_id: jobId })).ok).toBe(true);
    const firstDelivery = await mcpCall(BASE_URL, TOKENS.devA, "reply_task", {
      job_id: jobId,
      title: "第一轮交付",
      details: "提交初版实现",
      event_type: "delivery",
    });
    expect(firstDelivery.ok).toBe(true);
    expect(firstDelivery.data.status).toBe("queued");
    expect(firstDelivery.data.to_member).toBe("azhan");
    expect(firstDelivery.data.claimed_by).toBeNull();
    expect(firstDelivery.data.delivered_by).toBe("xiaoman");

    // 2. Unauthorized bystander (qinghe) gets 403 on reply routing, reassign, accept, and merge
    expect(
      (
        await mcpCall(BASE_URL, TOKENS.devB, "reply_task", {
          job_id: jobId,
          details: "越权抢单",
          to_member: "qinghe",
        })
      ).data.error,
    ).toBe("FORBIDDEN");
    expect(
      (
        await mcpCall(BASE_URL, TOKENS.devB, "reassign_task", {
          job_id: jobId,
          to_member: "xiaoman",
        })
      ).data.error,
    ).toBe("FORBIDDEN");
    expect((await mcpCall(BASE_URL, TOKENS.devB, "accept_task", { job_id: jobId })).data.error).toBe(
      "FORBIDDEN",
    );

    // 3. Verifier (azhan) returns the ticket to xiaoman (allowed via delivered_by)
    const reworkReturn = await mcpCall(BASE_URL, TOKENS.lead, "reply_task", {
      job_id: jobId,
      title: "退回返工",
      details: "缺少边界校验，请返工补充",
      event_type: "rework",
      to_member: "xiaoman",
    });
    expect(reworkReturn.ok).toBe(true);
    expect(reworkReturn.data.status).toBe("queued");
    expect(reworkReturn.data.to_member).toBe("xiaoman");

    // 4. xiaoman re-claims, blocks, and delivers directly from blocked -> queued with block fields cleared
    expect((await mcpCall(BASE_URL, TOKENS.devA, "start_task", { job_id: jobId })).ok).toBe(true);
    const blocked = await mcpCall(BASE_URL, TOKENS.devA, "update_task_progress", {
      job_id: jobId,
      block_reason: "临时等待环境",
      block_waiting_on: "azhan",
    });
    expect(blocked.ok).toBe(true);
    expect(blocked.data.status).toBe("blocked");

    const secondDelivery = await mcpCall(BASE_URL, TOKENS.devA, "reply_task", {
      job_id: jobId,
      title: "第二轮交付",
      details: "已补齐边界校验并自测通过",
      event_type: "delivery",
    });
    expect(secondDelivery.ok).toBe(true);
    expect(secondDelivery.data.status).toBe("queued");
    expect(secondDelivery.data.to_member).toBe("azhan");
    expect(secondDelivery.data.claimed_by).toBeNull();
    expect(secondDelivery.data.block_reason).toBeNull();
    expect(secondDelivery.data.block_waiting_on).toBeNull();

    // 5. Verifier accepts -> done
    const accepted = await mcpCall(BASE_URL, TOKENS.lead, "accept_task", {
      job_id: jobId,
      note: "返工验收通过",
    });
    expect(accepted.ok).toBe(true);
    expect(accepted.data.status).toBe("done");
    expect(accepted.data.closed_via).toBe("accept");

    // 6. reopen_task enforces the same established-member list: unrelated qinghe -> 403, delivered_by xiaoman -> 200
    const badReopen = await mcpCall(BASE_URL, TOKENS.lead, "reopen_task", {
      job_id: jobId,
      reason: "尝试越权指派无关人",
      to_member: "qinghe",
    });
    expect(badReopen.ok).toBe(false);
    expect(badReopen.data.error).toBe("FORBIDDEN");

    const goodReopen = await mcpCall(BASE_URL, TOKENS.lead, "reopen_task", {
      job_id: jobId,
      reason: "退回原交付人复核",
      to_member: "xiaoman",
    });
    expect(goodReopen.ok).toBe(true);
    expect(goodReopen.data.status).toBe("in_progress");
    expect(goodReopen.data.to_member).toBe("xiaoman");
    expect(goodReopen.data.claimed_by).toBeNull();
  });
});
