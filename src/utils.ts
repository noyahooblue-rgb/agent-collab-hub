import type { JobRow, Member } from "./types.ts";

// 8-char lowercase alphanumeric excluding ambiguous characters (0, o, 1, l, i)
const ID_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const ID_LENGTH = 8;

export function generateJobId(): string {
  const bytes = new Uint8Array(ID_LENGTH);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < ID_LENGTH; i++) {
    const byte = bytes[i] ?? 0;
    out += ID_ALPHABET[byte % ID_ALPHABET.length];
  }
  return out;
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = new Uint8Array(hashBuffer);
  let hex = "";
  for (let i = 0; i < hashArray.length; i++) {
    hex += (hashArray[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function addMinutesIso(iso: string, minutes: number): string {
  const baseMs = Date.parse(iso);
  return new Date(baseMs + minutes * 60_000).toISOString();
}

export function parseLeaseMinutes(raw?: string, fallback = 30): number {
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function safeJsonParseStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
    return [];
  } catch {
    return [];
  }
}

export function isMemberAddressed(
  job: Pick<JobRow, "to_member" | "to_role">,
  member: Pick<Member, "id" | "roles">,
): boolean {
  if (job.to_member !== null && job.to_member !== "") {
    return job.to_member === member.id;
  }
  if (job.to_role !== null && job.to_role !== "") {
    return member.roles.includes(job.to_role);
  }
  return false;
}
