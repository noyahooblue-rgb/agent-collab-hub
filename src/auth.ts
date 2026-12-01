import { HubError, type Member, type MemberRow } from "./types.ts";
import { safeJsonParseStringArray, sha256Hex } from "./utils.ts";

interface AuthLookupRow extends MemberRow {
  token_disabled: number;
}

export function extractBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization") ?? request.headers.get("Authorization");
  if (!authHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (match && match[1]) {
    const token = match[1].trim();
    if (token.length > 0) return token;
  }
  return null;
}

/**
 * Extracts a member token from either:
 * 1. `Authorization: Bearer <token>` header (preferred)
 * 2. Path-form `/mcp/<token>` (officially supported per design.md §7)
 */
export function extractMemberToken(request: Request, pathname: string): string | null {
  const bearer = extractBearerToken(request);
  if (bearer) return bearer;

  if (pathname.startsWith("/mcp/")) {
    const segment = pathname.slice("/mcp/".length);
    if (segment.length > 0 && !segment.includes("/")) {
      try {
        const decoded = decodeURIComponent(segment).trim();
        if (decoded.length > 0) return decoded;
      } catch {
        return null;
      }
    }
  }

  return null;
}

export function isViewerOnlyMember(member: Pick<Member, "roles">): boolean {
  return member.roles.length > 0 && member.roles.every((role) => role === "viewer");
}

export async function authenticateBoardViewer(db: D1Database, rawToken: string): Promise<Member> {
  const member = await authenticateMember(db, rawToken);
  if (!member.roles.includes("viewer")) {
    throw new HubError(
      "FORBIDDEN",
      `Member '${member.id}' does not hold the 'viewer' role required for /api/board.json`,
      403,
      { member_id: member.id, required_role: "viewer" },
    );
  }
  return member;
}

export async function authenticateMember(db: D1Database, rawToken: string): Promise<Member> {
  const tokenHash = await sha256Hex(rawToken);
  const row = await db
    .prepare(
      `SELECT m.id, m.display_name, m.roles, m.projects, m.can_do, m.cannot_do,
              m.wake_method, m.status, m.created_at, m.updated_at,
              t.disabled AS token_disabled
       FROM tokens t
       INNER JOIN members m ON m.id = t.member_id
       WHERE t.hash = ?
       LIMIT 1`,
    )
    .bind(tokenHash)
    .first<AuthLookupRow>();

  if (!row || row.token_disabled !== 0) {
    throw new HubError("UNAUTHORIZED", "Invalid or disabled member token", 401);
  }

  if (row.status === "paused") {
    throw new HubError(
      "FORBIDDEN",
      `Member '${row.id}' is currently paused and cannot access the queue until restored to active`,
      403,
      { member_id: row.id, status: "paused", recoverable: true },
    );
  }

  if (row.status !== "active" && row.status !== "trial") {
    throw new HubError(
      "FORBIDDEN",
      `Member '${row.id}' is not permitted to access the queue (status: ${row.status})`,
      403,
      { member_id: row.id, status: row.status, recoverable: false },
    );
  }

  return {
    id: row.id,
    display_name: row.display_name,
    roles: safeJsonParseStringArray(row.roles),
    projects: safeJsonParseStringArray(row.projects),
    status: row.status,
  };
}
