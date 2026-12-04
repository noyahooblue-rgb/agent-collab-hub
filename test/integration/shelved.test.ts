import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SpaceNowResponse } from "../../src/space.ts";

const ROOT = resolve(process.cwd());
const WRANGLER_JS = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const DB_NAME = "agent-collab-hub-db";

const TOKENS = {
  coordinator: "test-shelved-coord-001",
  developer: "test-shelved-dev-002",
  viewer: "test-shelved-viewer-003",
};

const CANARY_SHELVED_REASON = "CANARY_SHELVED_REASON_DO_NOT_LEAK_777";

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

describe("agent-collab-hub migration 0005 & shelved jobs", () => {
  let persistDir = "";
  let sqlCounter = 0;
  let devProc: ChildProcess | null = null;
  const PORT = 18795;
  const BASE_URL = `http://127.0.0.1:${PORT}`;

  function d1Exec(sql: string): string {
    const sqlFile = join(persistDir, `shelved-q-${++sqlCounter}.sql`);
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
    persistDir = mkdtempSync(join(tmpdir(), "agent-collab-hub-shelved-"));
    runWrangler(["d1", "migrations", "apply", DB_NAME, "--local", "--persist-to", persistDir]);

    const nowIso = new Date().toISOString();
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();

    d1Exec(`
      INSERT INTO members (id, display_name, roles, projects, status, created_at, updated_at) VALUES
        ('azhan', '阿栈', '["coordinator"]', '["星图"]', 'active', '${nowIso}', '${nowIso}'),
        ('xiaoman', '小满', '["developer"]', '["星图"]', 'active', '${nowIso}', '${nowIso}'),
        ('board_viewer', '访客', '["viewer"]', '["星图"]', 'active', '${nowIso}', '${nowIso}');

      INSERT INTO tokens (hash, member_id, label, disabled, created_at) VALUES
        ('${sha256(TOKENS.coordinator)}', 'azhan', 'coord', 0, '${nowIso}'),
        ('${sha256(TOKENS.developer)}', 'xiaoman', 'dev', 0, '${nowIso}'),
        ('${sha256(TOKENS.viewer)}', 'board_viewer', 'viewer', 0, '${nowIso}');

      INSERT INTO jobs (id, title, details, status, project, milestone, from_member, to_member, type, priority, auto_ok, created_at, updated_at) VALUES
        ('shv00001', '可搁置的示例任务', 'internal-body', 'queued', '星图', 'v1.2', 'azhan', 'xiaoman', 'task', 'normal', 1, '${twoHoursAgo}', '${twoHoursAgo}'),
        ('shv00002', '指向用户的搁置单', 'internal-body', 'queued', '星图', 'v1.2', 'azhan', 'user', 'ruling_request', 'urgent', 0, '${twoHoursAgo}', '${twoHoursAgo}');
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
        "AUTO_MODE:on",
        "--var",
        "SHELVE_ALLOWED_MEMBERS:azhan",
        "--var",
        "SPACE_OWNER_TARGETS:user",
        "--var",
        "PATROL_QUEUE_HELD_MINUTES:30",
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

  it("enforces SHELVE_ALLOWED_MEMBERS (403 for unauthorized recipients), hides shelved from alerts/owner, blocks auto-claim, auto-unshelves on manual claim, and leaks zero shelved_reason", async () => {
    // 1. Unauthorized member (even recipient xiaoman!) attempting to shelve -> 403 FORBIDDEN
    const unauthRes = await mcpCall(BASE_URL, TOKENS.developer, "update_task_progress", {
      job_id: "shv00001",
      shelved: true,
      shelved_reason: "should-be-rejected",
    });
    expect(unauthRes.ok).toBe(false);
    expect(unauthRes.data.error).toBe("FORBIDDEN");

    // 2. Authorized member (azhan) shelves both shv00001 (auto_ok=1) and shv00002 (to_member=user)
    const shelve1 = await mcpCall(BASE_URL, TOKENS.coordinator, "update_task_progress", {
      job_id: "shv00001",
      shelved: true,
      shelved_reason: CANARY_SHELVED_REASON,
    });
    expect(shelve1.ok).toBe(true);
    expect(shelve1.data.shelved_at).toBeTruthy();
    expect(shelve1.data.shelved_reason).toBe(CANARY_SHELVED_REASON);

    const shelve2 = await mcpCall(BASE_URL, TOKENS.coordinator, "update_task_progress", {
      job_id: "shv00002",
      shelved: true,
      shelved_reason: CANARY_SHELVED_REASON,
    });
    expect(shelve2.ok).toBe(true);

    // 3. Trigger patrol -> shelved jobs must NOT generate queue_held/stuck alerts
    const sched = await fetch(`${BASE_URL}/cdn-cgi/local/scheduled`);
    expect(sched.status).toBe(200);

    // 4. Verify all space & board endpoints:
    //    - ZERO leakage of CANARY_SHELVED_REASON
    //    - shelved jobs NOT in alerts.jobs and NOT in waiting_on_owner
    //    - now.json shelved_count === 2
    const auth = { Authorization: `Bearer ${TOKENS.viewer}` };
    const [nowRes, membersRes, taskRes, boardRes, boardLiteRes] = await Promise.all([
      fetch(`${BASE_URL}/api/space/now.json`, { headers: auth }),
      fetch(`${BASE_URL}/api/space/members.json`, { headers: auth }),
      fetch(`${BASE_URL}/api/space/task/shv00001`, { headers: auth }),
      fetch(`${BASE_URL}/api/board.json`, { headers: auth }),
      fetch(`${BASE_URL}/api/board.json?lite=1`, { headers: auth }),
    ]);

    const texts = await Promise.all([
      nowRes.text(),
      membersRes.text(),
      taskRes.text(),
      boardRes.text(),
      boardLiteRes.text(),
    ]);
    for (const body of texts) {
      expect(body).not.toContain(CANARY_SHELVED_REASON);
      expect(body).not.toContain("shelved_reason");
    }

    const nowData = JSON.parse(texts[0]!) as SpaceNowResponse;
    expect(nowData.shelved_count).toBe(2);
    expect(nowData.waiting_on_owner).toHaveLength(0);
    expect(nowData.alerts.jobs.some((a) => a.job_id === "shv00001" || a.job_id === "shv00002")).toBe(
      false,
    );

    const taskData = JSON.parse(texts[2]!) as { task: { shelved_at: string | null; board_color: string } };
    expect(taskData.task.shelved_at).toBeTruthy();
    expect(taskData.task.board_color).toBe("gray");

    const boardData = JSON.parse(texts[3]!) as {
      summary: { by_color: Record<string, number> };
      projects: Array<{ tasks: Array<{ job_id: string; board_color: string; shelved_at: string | null }> }>;
    };
    const boardCards = boardData.projects.flatMap((p) => p.tasks);
    const shelvedCard = boardCards.find((t) => t.job_id === "shv00001");
    expect(shelvedCard?.shelved_at).toBeTruthy();
    expect(shelvedCard?.board_color).toBe("gray");
    expect(boardData.summary.by_color.gray).toBe(2);

    // 5. Auto-claim (via=auto) on shelved auto_ok=1 job -> REJECTED (403) + audited
    const autoClaim = await mcpCall(BASE_URL, TOKENS.developer, "start_task", {
      job_id: "shv00001",
      via: "auto",
    });
    expect(autoClaim.ok).toBe(false);
    expect(autoClaim.data.error).toBe("FORBIDDEN");

    // 6. Manual claim (via=manual) on shelved job -> SUCCEEDS, clears shelved_at/shelved_reason, writes unshelve audit
    const manualClaim = await mcpCall(BASE_URL, TOKENS.developer, "start_task", {
      job_id: "shv00001",
      via: "manual",
    });
    expect(manualClaim.ok).toBe(true);
    expect(manualClaim.data.status).toBe("in_progress");
    expect(manualClaim.data.shelved_at).toBeNull();
    expect(manualClaim.data.shelved_reason).toBeNull();

    // Verify audit_events recorded shelve, auto_claim_rejected, and unshelve
    const auditOut = d1Exec(
      "SELECT action FROM audit_events WHERE job_id = 'shv00001' ORDER BY id ASC;",
    );
    expect(auditOut).toContain("shelve");
    expect(auditOut).toContain("auto_claim_rejected");
    expect(auditOut).toContain("unshelve");
  });
});
