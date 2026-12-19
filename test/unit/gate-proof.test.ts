import { describe, expect, it } from "vitest";

// 故意失败：验证 main 分支保护门禁（7k96q8pq），勿合入。
describe("gate proof (intentional failure)", () => {
  it("fails on purpose so the required check goes red", () => {
    expect(1).toBe(2);
  });
});
