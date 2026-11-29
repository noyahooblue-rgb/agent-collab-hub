import { describe, expect, it } from "vitest";
import { extractMemberToken } from "../../src/auth.ts";
import {
  addMinutesIso,
  generateJobId,
  isMemberAddressed,
  parseLeaseMinutes,
  sha256Hex,
} from "../../src/utils.ts";

describe("utils", () => {
  it("generates 8-char lowercase IDs without ambiguous characters", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = generateJobId();
      expect(id).toMatch(/^[23456789abcdefghjkmnpqrstuvwxyz]{8}$/);
      expect(id).not.toMatch(/[0o1li]/);
      seen.add(id);
    }
    expect(seen.size).toBe(200);
  });

  it("computes standard SHA-256 hex digest", async () => {
    const digest = await sha256Hex("hello");
    expect(digest).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  });

  it("parses LEASE_MINUTES with safe default of 30", () => {
    expect(parseLeaseMinutes(undefined)).toBe(30);
    expect(parseLeaseMinutes("")).toBe(30);
    expect(parseLeaseMinutes("0")).toBe(30);
    expect(parseLeaseMinutes("-5")).toBe(30);
    expect(parseLeaseMinutes("abc")).toBe(30);
    expect(parseLeaseMinutes("15")).toBe(15);
  });

  it("adds minutes to UTC ISO timestamps", () => {
    expect(addMinutesIso("2026-01-01T00:00:00.000Z", 30)).toBe("2026-01-01T00:30:00.000Z");
  });

  it("checks member addressing with to_member taking precedence over to_role", () => {
    const devMember = { id: "xiaoman", roles: ["developer"] };
    const otherDev = { id: "azhan", roles: ["developer", "coordinator"] };

    expect(isMemberAddressed({ to_member: "xiaoman", to_role: "coordinator" }, devMember)).toBe(true);
    expect(isMemberAddressed({ to_member: "xiaoman", to_role: "developer" }, otherDev)).toBe(false);
    expect(isMemberAddressed({ to_member: null, to_role: "developer" }, devMember)).toBe(true);
    expect(isMemberAddressed({ to_member: null, to_role: "developer" }, otherDev)).toBe(true);
    expect(isMemberAddressed({ to_member: null, to_role: "reviewer" }, devMember)).toBe(false);
  });

  it("extracts member token from Authorization Bearer header or /mcp/<token> path", () => {
    const headerReq = new Request("https://example.test/mcp", {
      method: "POST",
      headers: { Authorization: "Bearer tok-header-123" },
    });
    expect(extractMemberToken(headerReq, "/mcp")).toBe("tok-header-123");

    const pathReq = new Request("https://example.test/mcp/tok-path-456", {
      method: "POST",
    });
    expect(extractMemberToken(pathReq, "/mcp/tok-path-456")).toBe("tok-path-456");

    const encodedPathReq = new Request("https://example.test/mcp/tok%2Bspecial%3D1", {
      method: "POST",
    });
    expect(extractMemberToken(encodedPathReq, "/mcp/tok%2Bspecial%3D1")).toBe("tok+special=1");

    const nestedReq = new Request("https://example.test/mcp/a/b", { method: "POST" });
    expect(extractMemberToken(nestedReq, "/mcp/a/b")).toBeNull();

    const noTokenReq = new Request("https://example.test/mcp", { method: "POST" });
    expect(extractMemberToken(noTokenReq, "/mcp")).toBeNull();
  });
});
