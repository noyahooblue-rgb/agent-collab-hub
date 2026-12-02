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
  coordinator: "test-p3a-coordinator-001",
  reviewer: "test-p3a-reviewer-002",
  developer: "test-p3a-developer-003",
  viewer: "test-p3a-viewer-004",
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

async function callTool(
  baseUrl: string,
  toolName: string,
  args: Record<string, unknown>,
  bearerToken: string,
): Promise<{ isError?: boolean; payload?: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${bearerToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    }),
  });
  const raw = (await res.json()) as {
    result?: { isError?: boolean; content?: Array<{ type: string; text: string }> };
  };
  const text = raw.result?.content?.[0]?.text;
  return {
    isError: raw.result?.isError,
    payload: text ? (JSON.parse(text) as Record<string, unknown>) : undefined,
  };
}

describe("agent-collab-hub phase 3 slice A (auto_ok server-enforced flag)", () => {
  let persistDir = "";
  let sqlCounter = 0;
  let devProc: ChildProcess | null = null;
  const PORT = 18793;
  const BASE_URL = `http://127.0.0.1:${PORT}`;

  function d1Exec(sql: string): string {
    const sqlFile = join(persistDir, `p3a-query-${++sqlCounter}.sql`);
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
    persistDir = mkdtempSync(join(tmpdir(), "agent-collab-hub-p3a-"));
    runWrangler(["d1", "migrations", "apply", DB_NAME, "--local", "--persist-to", persistDir]);

    const now = new Date().toISOString();
    d1Exec(`
      INSERT INTO members (id, display_name, roles, projects, status, created_at, updated_at) VALUES
        ('azhan', '阿栈', '["coordinator"]', '["星图"]', 'active', '${now}', '${now}'),
        ('zhixia', '知夏', '["reviewer"]', '["星图"]', 'active', '${now}', '${now}'),
        ('xiaoman', '小满', '["developer"]', '["星图"]', 'active', '${now}', '${now}'),
        ('board_viewer', '白板访客', '["viewer"]', '["星图"]', 'active', '${now}', '${now}');
      INSERT INTO tokens (hash, member_id, label, disabled, created_at) VALUES
        ('${sha256(TOKENS.coordinator)}', 'azhan', 'coord', 0, '${now}'),
        ('${sha256(TOKENS.reviewer)}', 'zhixia', 'rev', 0, '${now}'),
        ('${sha256(TOKENS.developer)}', 'xiaoman', 'dev', 0, '${now}'),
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
        "--var",
        "AUTO_OK_MEMBERS:azhan,zhixia",
        "--var",
        "BOARD_PUBLIC:false",
      ],
      { cwd: ROOT, stdio: "ignore" },
    );
    await waitForHealth(BASE_URL);
  });

  afterAll(async () => {
    killProc(devProc);
    if (persistDir) {
      await new Promise((r) => setTimeout(r, 300));
      rmSync(persistDir, { recursive: true, force: true });
    }
  });

  it("rejects unauthorized member setting auto_ok (never silently ignores) and blocks post-submit mutation", async () => {
    // Developer trying to submit with auto_ok=true -> FORBIDDEN
    const devTrue = await callTool(
      BASE_URL,
      "submit_task",
      {
        title: "越权自打 auto_ok=true",
        details: "应被服务端拒绝",
        project: "星图",
        to_member: "xiaoman",
        type: "task",
        steps: ["步骤一"],
        auto_ok: true,
      },
      TOKENS.developer,
    );
    expect(devTrue.isError).toBe(true);
    expect(devTrue.payload?.error).toBe("FORBIDDEN");

    // Developer trying to submit even with auto_ok=false -> FORBIDDEN (never silently ignore)
    const devFalse = await callTool(
      BASE_URL,
      "submit_task",
      {
        title: "越权带 auto_ok=false",
        details: "应被服务端拒绝",
        project: "星图",
        to_member: "xiaoman",
        type: "task",
        steps: ["步骤一"],
        auto_ok: false,
      },
      TOKENS.developer,
    );
    expect(devFalse.isError).toBe(true);
    expect(devFalse.payload?.error).toBe("FORBIDDEN");

    // Normal submission without auto_ok succeeds and defaults to auto_ok = 0
    const normalJob = await callTool(
      BASE_URL,
      "submit_task",
      {
        title: "普通任务默认 auto_ok=0",
        details: "无标记单",
        project: "星图",
        milestone: "v1.0",
        to_member: "xiaoman",
        type: "task",
        steps: ["步骤一"],
      },
      TOKENS.developer,
    );
    expect(normalJob.isError).toBe(false);
    expect(normalJob.payload?.auto_ok).toBe(0);
    const normalJobId = String(normalJob.payload?.job_id);

    // Attempting to patch auto_ok via update_task_progress or start_task is rejected
    const patchProgress = await callTool(
      BASE_URL,
      "update_task_progress",
      { job_id: normalJobId, auto_ok: 1 },
      TOKENS.developer,
    );
    expect(patchProgress.isError).toBe(true);
    expect(patchProgress.payload?.error).toBe("FORBIDDEN");

    const patchStart = await callTool(
      BASE_URL,
      "start_task",
      { job_id: normalJobId, auto_ok: true },
      TOKENS.developer,
    );
    expect(patchStart.isError).toBe(true);
    expect(patchStart.payload?.error).toBe("FORBIDDEN");
  });

  it("allows authorized members to set auto_ok and exposes auto_ok in list_tasks, get_task_result, and board.json", async () => {
    const autoByCoord = await callTool(
      BASE_URL,
      "submit_task",
      {
        title: "协调者授权自动单",
        details: "由授权成员打标",
        project: "星图",
        milestone: "v1.0",
        to_member: "xiaoman",
        type: "task",
        steps: ["步骤一"],
        auto_ok: true,
      },
      TOKENS.coordinator,
    );
    expect(autoByCoord.isError).toBe(false);
    expect(autoByCoord.payload?.auto_ok).toBe(1);
    const autoJobId1 = String(autoByCoord.payload?.job_id);

    const autoByReviewer = await callTool(
      BASE_URL,
      "submit_task",
      {
        title: "评审者授权自动单",
        details: "由另一授权成员打标",
        project: "星图",
        milestone: "v1.0",
        to_member: "xiaoman",
        type: "task",
        steps: ["步骤一"],
        auto_ok: 1,
      },
      TOKENS.reviewer,
    );
    expect(autoByReviewer.isError).toBe(false);
    expect(autoByReviewer.payload?.auto_ok).toBe(1);
    const autoJobId2 = String(autoByReviewer.payload?.job_id);

    // get_task_result includes auto_ok
    const fetched = await callTool(
      BASE_URL,
      "get_task_result",
      { job_id: autoJobId1 },
      TOKENS.developer,
    );
    expect(fetched.isError).toBe(false);
    expect(fetched.payload?.auto_ok).toBe(1);

    // list_tasks includes auto_ok and supports filtering by auto_ok=1
    const listedAuto = await callTool(
      BASE_URL,
      "list_tasks",
      { to_member: "xiaoman", auto_ok: 1 },
      TOKENS.developer,
    );
    expect(listedAuto.isError).toBe(false);
    const autoItems = listedAuto.payload as unknown as Array<{ job_id: string; auto_ok: number }>;
    expect(autoItems.map((j) => j.job_id).sort()).toEqual([autoJobId1, autoJobId2].sort());
    expect(autoItems.every((j) => j.auto_ok === 1)).toBe(true);

    // board.json exposes auto_ok (0 for unmarked, 1 for marked)
    const boardRes = await fetch(`${BASE_URL}/api/board.json`, {
      headers: { Authorization: `Bearer ${TOKENS.viewer}` },
    });
    expect(boardRes.status).toBe(200);
    const board = (await boardRes.json()) as BoardResponseV1;
    const tasks = board.projects.flatMap((p) => p.tasks);
    const marked1 = tasks.find((t) => t.job_id === autoJobId1);
    const marked2 = tasks.find((t) => t.job_id === autoJobId2);
    const unmarked = tasks.find((t) => t.title === "普通任务默认 auto_ok=0");

    expect(marked1?.auto_ok).toBe(1);
    expect(marked2?.auto_ok).toBe(1);
    expect(unmarked?.auto_ok).toBe(0);
  });

  it("fails closed (403 FORBIDDEN for everyone) when AUTO_OK_MEMBERS is unset", async () => {
    const closedPort = 18794;
    const closedBaseUrl = `http://127.0.0.1:${closedPort}`;
    const closedProc = spawn(
      process.execPath,
      [
        WRANGLER_JS,
        "dev",
        "--local",
        "--persist-to",
        persistDir,
        "--port",
        String(closedPort),
        "--ip",
        "127.0.0.1",
      ],
      { cwd: ROOT, stdio: "ignore" },
    );

    try {
      await waitForHealth(closedBaseUrl);

      // Even coordinator & reviewer members are rejected with 403 when AUTO_OK_MEMBERS is not configured
      const coordAttempt = await callTool(
        closedBaseUrl,
        "submit_task",
        {
          title: "未配置白名单时尝试打标",
          details: "应 fail-closed 返回 403",
          project: "星图",
          to_member: "xiaoman",
          type: "task",
          steps: ["步骤一"],
          auto_ok: true,
        },
        TOKENS.coordinator,
      );
      expect(coordAttempt.isError).toBe(true);
      expect(coordAttempt.payload?.error).toBe("FORBIDDEN");

      const reviewerAttempt = await callTool(
        closedBaseUrl,
        "submit_task",
        {
          title: "未配置白名单时评审尝试打标",
          details: "应 fail-closed 返回 403",
          project: "星图",
          to_member: "xiaoman",
          type: "task",
          steps: ["步骤一"],
          auto_ok: 1,
        },
        TOKENS.reviewer,
      );
      expect(reviewerAttempt.isError).toBe(true);
      expect(reviewerAttempt.payload?.error).toBe("FORBIDDEN");
    } finally {
      killProc(closedProc);
    }
  });
});
