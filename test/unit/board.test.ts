import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildTimelineDays,
  mergeActivePatrolAlerts,
  parseBoardFilters,
} from "../../src/board.ts";
import type { PatrolStateRow } from "../../src/types.ts";

describe("board.json helpers & double-alert merging", () => {
  it("merges multiple active patrol alerts on the same job by severity and separates system alerts", () => {
    const rows: PatrolStateRow[] = [
      {
        entity_key: "job00001",
        category: "awaiting_approval",
        state: "active",
        priority: "normal",
        summary: "Job 'job00001' awaiting approval",
        notified_at: "2026-12-01T07:00:00.000Z",
        first_detected_at: "2026-12-01T07:00:00.000Z",
        last_seen_at: "2026-12-01T07:30:00.000Z",
        resolved_at: null,
      },
      {
        entity_key: "job00001",
        category: "stuck",
        state: "active",
        priority: "urgent",
        summary: "Job 'job00001' is blocked",
        notified_at: "2026-12-01T06:50:00.000Z",
        first_detected_at: "2026-12-01T06:50:00.000Z",
        last_seen_at: "2026-12-01T08:00:00.000Z",
        resolved_at: null,
      },
      {
        entity_key: "job00002",
        category: "queue_held",
        state: "resolved",
        priority: "normal",
        summary: "Already resolved",
        notified_at: "2026-12-01T05:00:00.000Z",
        first_detected_at: "2026-12-01T05:00:00.000Z",
        last_seen_at: "2026-12-01T06:00:00.000Z",
        resolved_at: "2026-12-01T06:00:00.000Z",
      },
      {
        entity_key: "webhook:outbound",
        category: "delivery_failing",
        state: "active",
        priority: "urgent",
        summary: "Outbound webhook failed 3 times",
        notified_at: "2026-12-01T07:45:00.000Z",
        first_detected_at: "2026-12-01T07:45:00.000Z",
        last_seen_at: "2026-12-01T08:00:00.000Z",
        resolved_at: null,
      },
    ];

    const merged = mergeActivePatrolAlerts(rows);
    expect(merged.jobs.length).toBe(1);
    expect(merged.jobs[0]).toEqual({
      job_id: "job00001",
      categories: ["stuck", "awaiting_approval"],
      primary_category: "stuck",
      strategy_bucket: "stuck",
      priority: "urgent",
      summaries: ["Job 'job00001' awaiting approval", "Job 'job00001' is blocked"],
      first_detected_at: "2026-12-01T06:50:00.000Z",
      last_seen_at: "2026-12-01T08:00:00.000Z",
      merged_count: 2,
    });
    expect(merged.system.length).toBe(1);
    expect(merged.system[0]?.entity_key).toBe("webhook:outbound");
  });

  it("parses board filters and builds default today-2..+5 timeline", () => {
    const defaults = parseBoardFilters(new URLSearchParams());
    expect(defaults).toEqual({
      project: null,
      milestone: null,
      status: null,
      member: null,
      include_done: true,
      days_before: 2,
      days_after: 5,
    });

    const custom = parseBoardFilters(
      new URLSearchParams(
        "project=星图&milestone=v1.0&status=pink&member=xiaoman&include_done=false&days_before=99&days_after=3",
      ),
    );
    expect(custom).toEqual({
      project: "星图",
      milestone: "v1.0",
      status: "pink",
      member: "xiaoman",
      include_done: false,
      days_before: 30,
      days_after: 3,
    });

    const days = buildTimelineDays("2026-12-01", 2, 5);
    expect(days).toEqual([
      "2026-11-29",
      "2026-11-30",
      "2026-12-01",
      "2026-12-02",
      "2026-12-03",
      "2026-12-04",
      "2026-12-05",
      "2026-12-06",
    ]);
  });

  it("ships valid fictional web/board-data.json and read-only Space v1 web/index.html", () => {
    const root = resolve(process.cwd());
    const html = readFileSync(resolve(root, "web", "index.html"), "utf8");
    expect(html).toContain("协作空间 · agent-collab-hub");
    expect(html).toContain('data-tab="now"');
    expect(html).toContain('data-tab="projects"');
    expect(html).toContain('data-tab="board"');
    expect(html).toContain('data-tab="members"');
    expect(html).toContain('type="module" src="./app.js"');

    const sampleRaw = readFileSync(resolve(root, "web", "board-data.json"), "utf8");
    const sample = JSON.parse(sampleRaw) as {
      contract_version: string;
      projects: Array<{ name: string; tasks: Array<{ job_id: string }> }>;
    };
    expect(sample.contract_version).toBe("v1");
    expect(sample.projects.length).toBeGreaterThanOrEqual(2);
  });
});
