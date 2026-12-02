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

  it("fails closed when AUTO_OK_MEMBERS is unset/empty and allows only listed member IDs", () => {
    const unsetEnv = {} as Env;
    expect(canMemberSetAutoOk({ id: "azhan", roles: ["coordinator"] }, unsetEnv)).toBe(false);
    expect(canMemberSetAutoOk({ id: "zhixia", roles: ["reviewer"] }, unsetEnv)).toBe(false);
    expect(canMemberSetAutoOk({ id: "xiaoman", roles: ["developer"] }, unsetEnv)).toBe(false);

    const emptyEnv = { AUTO_OK_MEMBERS: "  ,  " } as Env;
    expect(canMemberSetAutoOk({ id: "azhan", roles: ["coordinator"] }, emptyEnv)).toBe(false);

    const strictEnv = { AUTO_OK_MEMBERS: "azhan, zhixia" } as Env;
    expect(canMemberSetAutoOk({ id: "azhan", roles: ["developer"] }, strictEnv)).toBe(true);
    expect(canMemberSetAutoOk({ id: "zhixia", roles: ["developer"] }, strictEnv)).toBe(true);
    expect(canMemberSetAutoOk({ id: "qinghe", roles: ["coordinator"] }, strictEnv)).toBe(false);
  });
});
