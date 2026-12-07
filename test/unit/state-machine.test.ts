import { describe, expect, it } from "vitest";
import {
  ALLOWED_STATUS_TRANSITIONS,
  assertValidStatusTransition,
  canTransitionStatus,
} from "../../src/state-machine.ts";
import { computeTitleSimilarity } from "../../src/patrol.ts";
import { HubError } from "../../src/types.ts";

describe("centralized status transition table", () => {
  it("allows valid lifecycle transitions including done -> in_progress reopen", () => {
    expect(canTransitionStatus("queued", "acknowledged")).toBe(true);
    expect(canTransitionStatus("queued", "in_progress")).toBe(true);
    expect(canTransitionStatus("acknowledged", "in_progress")).toBe(true);
    expect(canTransitionStatus("in_progress", "blocked")).toBe(true);
    expect(canTransitionStatus("blocked", "in_progress")).toBe(true);
    expect(canTransitionStatus("in_progress", "done")).toBe(true);
    expect(canTransitionStatus("done", "in_progress")).toBe(true);
    expect(canTransitionStatus("failed", "in_progress")).toBe(true);
  });

  it("rejects disallowed transitions with HubError INVALID_STATE", () => {
    expect(canTransitionStatus("in_progress", "acknowledged")).toBe(false);
    expect(canTransitionStatus("done", "done")).toBe(false);
    expect(canTransitionStatus("done", "acknowledged")).toBe(false);
    expect(canTransitionStatus("done", "blocked")).toBe(false);
    expect(canTransitionStatus("done", "queued")).toBe(false);

    expect(() => assertValidStatusTransition("job1", "done", "done", "close")).toThrowError(
      HubError,
    );
    expect(() => assertValidStatusTransition("job1", "in_progress", "acknowledged")).toThrowError(
      /Invalid status transition/,
    );
    expect(Object.keys(ALLOWED_STATUS_TRANSITIONS).sort()).toEqual([
      "acknowledged",
      "blocked",
      "done",
      "failed",
      "in_progress",
      "queued",
    ]);
  });
});

describe("title similarity for duplicate_candidate patrol", () => {
  it("detects near-duplicate CJK and Latin titles while ignoring distinct titles", () => {
    expect(computeTitleSimilarity("协作中心任务流转改造", "协作中心任务流转改造方案")).toBeGreaterThanOrEqual(
      0.65,
    );
    expect(
      computeTitleSimilarity("Fix login token refresh bug", "Fix login token refresh bug v2"),
    ).toBeGreaterThanOrEqual(0.65);
    expect(computeTitleSimilarity("星图首页样式调整", "数据库备份脚本优化")).toBeLessThan(0.3);
  });
});
