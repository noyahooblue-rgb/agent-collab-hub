import { describe, expect, it } from "vitest";
import { canMemberSetAutoOk, parseAutoOkInput } from "../../src/jobs.ts";
import type { Env } from "../../src/types.ts";

describe("auto_ok permission & input validation", () => {
  it("parses boolean and 0/1 inputs and rejects invalid types", () => {
    expect(parseAutoOkInput(true)).toBe(1);
    expect(parseAutoOkInput(false)).toBe(0);
    expect(parseAutoOkInput(1)).toBe(1);
    expect(parseAutoOkInput(0)).toBe(0);
    expect(() => parseAutoOkInput(2)).toThrow(/boolean or 0\/1/);
    expect(() => parseAutoOkInput("1")).toThrow(/boolean or 0\/1/);
  });

  it("enforces role-based default and optional AUTO_OK_MEMBERS allowlist", () => {
    const defaultEnv = {} as Env;
    expect(canMemberSetAutoOk({ id: "azhan", roles: ["coordinator"] }, defaultEnv)).toBe(true);
    expect(canMemberSetAutoOk({ id: "zhixia", roles: ["reviewer"] }, defaultEnv)).toBe(true);
    expect(canMemberSetAutoOk({ id: "xiaoman", roles: ["developer"] }, defaultEnv)).toBe(false);

    const strictEnv = { AUTO_OK_MEMBERS: "azhan,zhixia" } as Env;
    expect(canMemberSetAutoOk({ id: "azhan", roles: ["developer"] }, strictEnv)).toBe(true);
    expect(canMemberSetAutoOk({ id: "zhixia", roles: ["developer"] }, strictEnv)).toBe(true);
    expect(canMemberSetAutoOk({ id: "qinghe", roles: ["coordinator"] }, strictEnv)).toBe(false);
  });
});
