import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd());
const WRANGLER_JS = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");
const DB_NAME = "agent-collab-hub-db";

const TOKENS = {
  coordinator: "test-p3b-coord-001",
  developer: "test-p3b-dev-002",
  pausedDev: "test-p3b-paused-003",
  renewalDev: "test-p3b-renew-004",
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
): Promise<{ httpStatus: number; isError?: boolean; payload?: Record<string, unknown> }> {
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
    error?: string;
    result?: { isError?: boolean; content?: Array<{ type: string; text: string }> };
  };
  const text = raw.result?.content?.[0]?.text;
  return {
    httpStatus: res.status,
    isError: raw.result?.isError,
    payload: text ? (JSON.parse(text) as Record<string, unknown>) : (raw as Record<string, unknown>),
  };
}

describe("agent-collab-hub phase 3 slice B (AUTO_MODE, daily limit, 60m auto lease)", () => {
  let persistDir = "";
  let sqlCounter = 0;
  let autoOnProc: ChildProcess | null = null;
  const ON_PORT = 18795;
  const ON_URL = `http://127.0.0.1:${ON_PORT}`;

  function d1Exec(sql: string): string {
    const sqlFile = join(persistDir, `p3b-query-${++sqlCounter}.sql`);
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
    persistDir = mkdtempSync(join(tmpdir(), "agent-collab-hub-p3b-"));
    runWrangler(["d1", "migrations", "apply", DB_NAME, "--local", "--persist-to", persistDir]);

    const now = new Date().toISOString();
    d1Exec(`
      INSERT INTO members (id, display_name, roles, projects, status, created_at, updated_at) VALUES
        ('azhan', '阿栈', '["coordinator"]', '["星图"]', 'active', '${now}', '${now}'),
        ('xiaoman', '小满', '["developer"]', '["星图"]', 'active', '${now}', '${now}'),
        ('qiushui', '秋水', '["developer"]', '["星图"]', 'paused', '${now}', '${now}'),
        ('qinghe', '青禾', '["developer"]', '["星图"]', 'active', '${now}', '${now}');
      INSERT INTO tokens (hash, member_id, label, disabled, created_at) VALUES
        ('${sha256(TOKENS.coordinator)}', 'azhan', 'coord', 0, '${now}'),
        ('${sha256(TOKENS.developer)}', 'xiaoman', 'dev', 0, '${now}'),
        ('${sha256(TOKENS.pausedDev)}', 'qiushui', 'paused', 0, '${now}'),
        ('${sha256(TOKENS.renewalDev)}', 'qinghe', 'renew', 0, '${now}');
    `);

    autoOnProc = spawn(
      process.execPath,
      [
        WRANGLER_JS,
        "dev",
        "--local",
        "--persist-to",
        persistDir,
        "--port",
        String(ON_PORT),
        "--ip",
        "127.0.0.1",
        "--var",
        "AUTO_OK_MEMBERS:azhan",
        "--var",
        "AUTO_MODE:on",
        "--var",
        "AUTO_DAILY_LIMIT:2",
        "--var",
        "AUTO_LEASE_MINUTES:60",
        "--var",
        "MAX_IN_PROGRESS_PER_MEMBER:5",
      ],
      { cwd: ROOT, stdio: "ignore" },
    );
    await waitForHealth(ON_URL);
  });

  afterAll(async () => {
    killProc(autoOnProc);
    if (persistDir) {
      await new Promise((r) => setTimeout(r, 300));
      rmSync(persistDir, { recursive: true, force: true });
    }
  });

  it("rejects via=auto when AUTO_MODE=off while allowing manual claims", async () => {
    const offPort = 18796;
    const offUrl = `http://127.0.0.1:${offPort}`;
    const offProc = spawn(
      process.execPath,
      [
        WRANGLER_JS,
        "dev",
        "--local",
        "--persist-to",
        persistDir,
        "--port",
        String(offPort),
        "--ip",
        "127.0.0.1",
        "--var",
        "AUTO_OK_MEMBERS:azhan",
        "--var",
        "AUTO_MODE:off",
      ],
      { cwd: ROOT, stdio: "ignore" },
    );

    try {
      await waitForHealth(offUrl);

      const job = await callTool(
        offUrl,
        "submit_task",
        {
          title: "AUTO_MODE=off 测试单",
          details: "auto_ok=1，但全局开关关闭",
          project: "星图",
          to_member: "xiaoman",
          type: "task",
          steps: ["步一"],
          auto_ok: true,
        },
        TOKENS.coordinator,
      );
      expect(job.isError).toBe(false);
      const jobId = String(job.payload?.job_id);

      // via=auto must be rejected when AUTO_MODE=off
      const autoClaim = await callTool(
        offUrl,
        "start_task",
        { job_id: jobId, via: "auto" },
        TOKENS.developer,
      );
      expect(autoClaim.isError).toBe(true);
      expect(autoClaim.payload?.error).toBe("FORBIDDEN");

      // Manual claim still succeeds with default 30-minute lease
      const manualClaim = await callTool(
        offUrl,
        "start_task",
        { job_id: jobId },
        TOKENS.developer,
      );
      expect(manualClaim.isError).toBe(false);
      const claimedMs = Date.parse(String(manualClaim.payload?.claimed_at));
      const leaseMs = Date.parse(String(manualClaim.payload?.lease_expires_at));
      expect(Math.round((leaseMs - claimedMs) / 60_000)).toBe(30);
    } finally {
      killProc(offProc);
    }
  });

  it("grants 60m lease for via=auto, enforces daily limit from audit_events, rejects non-auto_ok and paused members", async () => {
    // Helper to create tasks
    const makeTask = async (title: string, autoOk?: boolean) => {
      const res = await callTool(
        ON_URL,
        "submit_task",
        {
          title,
          details: "切片 B 测试正文",
          project: "星图",
          to_member: "xiaoman",
          type: "task",
          steps: ["步一"],
          ...(autoOk !== undefined ? { auto_ok: autoOk } : {}),
        },
        TOKENS.coordinator,
      );
      expect(res.isError).toBe(false);
      return String(res.payload?.job_id);
    };

    const nonAutoId = await makeTask("非自动单");
    const auto1 = await makeTask("自动单 1", true);
    const auto2 = await makeTask("自动单 2", true);
    const auto3 = await makeTask("自动单 3（超限）", true);

    // 1. Non-auto_ok task cannot be claimed with via=auto
    const nonAutoClaim = await callTool(
      ON_URL,
      "start_task",
      { job_id: nonAutoId, via: "auto" },
      TOKENS.developer,
    );
    expect(nonAutoClaim.isError).toBe(true);
    expect(nonAutoClaim.payload?.error).toBe("FORBIDDEN");

    // 2. 1st via=auto claim succeeds with 60-minute lease
    const claim1 = await callTool(
      ON_URL,
      "start_task",
      { job_id: auto1, via: "auto" },
      TOKENS.developer,
    );
    expect(claim1.isError).toBe(false);
    const c1Start = Date.parse(String(claim1.payload?.claimed_at));
    const c1Lease = Date.parse(String(claim1.payload?.lease_expires_at));
    expect(Math.round((c1Lease - c1Start) / 60_000)).toBe(60);

    // Self-renewal via=auto does not consume daily quota
    const renew1 = await callTool(
      ON_URL,
      "start_task",
      { job_id: auto1, via: "auto" },
      TOKENS.developer,
    );
    expect(renew1.isError).toBe(false);

    // 3. 2nd via=auto claim succeeds (reaches AUTO_DAILY_LIMIT=2)
    const claim2 = await callTool(
      ON_URL,
      "start_task",
      { job_id: auto2, via: "auto" },
      TOKENS.developer,
    );
    expect(claim2.isError).toBe(false);

    // 4. 3rd via=auto claim on same day is rejected with RATE_LIMITED
    const claim3 = await callTool(
      ON_URL,
      "start_task",
      { job_id: auto3, via: "auto" },
      TOKENS.developer,
    );
    expect(claim3.isError).toBe(true);
    expect(claim3.payload?.error).toBe("RATE_LIMITED");
    expect(String(claim3.payload?.message)).toContain("2/2");

    // Manual claim on auto3 is still allowed even after auto daily quota is exhausted (30m lease)
    const manualAfterQuota = await callTool(
      ON_URL,
      "start_task",
      { job_id: auto3 },
      TOKENS.developer,
    );
    expect(manualAfterQuota.isError).toBe(false);
    const mStart = Date.parse(String(manualAfterQuota.payload?.claimed_at));
    const mLease = Date.parse(String(manualAfterQuota.payload?.lease_expires_at));
    expect(Math.round((mLease - mStart) / 60_000)).toBe(30);

    // 5. Paused member claiming (regression check) is rejected with HTTP 403
    const pausedClaim = await callTool(
      ON_URL,
      "start_task",
      { job_id: auto3, via: "auto" },
      TOKENS.pausedDev,
    );
    expect(pausedClaim.httpStatus).toBe(403);
    expect(pausedClaim.payload?.error).toBe("FORBIDDEN");
  });

  it("renews update_task_progress lease using AUTO_LEASE_MINUTES (~60m) for auto-claimed jobs and LEASE_MINUTES (~30m) for manual-claimed jobs", async () => {
    const submitForRenew = async (title: string, autoOk?: boolean) => {
      const res = await callTool(
        ON_URL,
        "submit_task",
        {
          title,
          details: "续租时长按领取方式验证",
          project: "星图",
          to_member: "qinghe",
          type: "task",
          steps: ["步一", "步二"],
          ...(autoOk !== undefined ? { auto_ok: autoOk } : {}),
        },
        TOKENS.coordinator,
      );
      expect(res.isError).toBe(false);
      return String(res.payload?.job_id);
    };

    const autoJobId = await submitForRenew("自动领取续租验证单", true);
    const manualJobId = await submitForRenew("手动领取续租验证单", true);

    // 1. Auto-claimed job -> update_task_progress renews to ~60 minutes
    const autoClaim = await callTool(
      ON_URL,
      "start_task",
      { job_id: autoJobId, via: "auto" },
      TOKENS.renewalDev,
    );
    expect(autoClaim.isError).toBe(false);

    const autoProgress = await callTool(
      ON_URL,
      "update_task_progress",
      { job_id: autoJobId, current_step: 1 },
      TOKENS.renewalDev,
    );
    expect(autoProgress.isError).toBe(false);
    const autoUpdatedMs = Date.parse(String(autoProgress.payload?.updated_at));
    const autoLeaseMs = Date.parse(String(autoProgress.payload?.lease_expires_at));
    expect(Math.round((autoLeaseMs - autoUpdatedMs) / 60_000)).toBe(60);

    // 2. Manual-claimed job -> update_task_progress renews to ~30 minutes
    const manualClaim = await callTool(
      ON_URL,
      "start_task",
      { job_id: manualJobId, via: "manual" },
      TOKENS.renewalDev,
    );
    expect(manualClaim.isError).toBe(false);

    const manualProgress = await callTool(
      ON_URL,
      "update_task_progress",
      { job_id: manualJobId, current_step: 1 },
      TOKENS.renewalDev,
    );
    expect(manualProgress.isError).toBe(false);
    const manualUpdatedMs = Date.parse(String(manualProgress.payload?.updated_at));
    const manualLeaseMs = Date.parse(String(manualProgress.payload?.lease_expires_at));
    expect(Math.round((manualLeaseMs - manualUpdatedMs) / 60_000)).toBe(30);
  });
});
