export interface Env {
  DB: D1Database;
  LEASE_MINUTES?: string;
  PATROL_QUEUE_HELD_MINUTES?: string;
  TIMEZONE?: string;
  BOARD_PUBLIC?: string;
}

export const JOB_STATUSES = [
  "queued",
  "acknowledged",
  "in_progress",
  "blocked",
  "done",
  "failed",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export const JOB_TYPES = [
  "task",
  "receipt",
  "delivery",
  "ruling_request",
  "ruling",
  "stuck",
  "notice",
] as const;
export type JobType = (typeof JOB_TYPES)[number];

export const JOB_PRIORITIES = ["normal", "urgent"] as const;
export type JobPriority = (typeof JOB_PRIORITIES)[number];

export const MEMBER_STATUSES = ["active", "trial", "paused", "disabled"] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export interface MemberRow {
  id: string;
  display_name: string;
  roles: string;
  projects: string;
  can_do: string;
  cannot_do: string;
  wake_method: string;
  status: MemberStatus;
  created_at: string;
  updated_at: string;
}

export interface Member {
  id: string;
  display_name: string;
  roles: string[];
  projects: string[];
  status: MemberStatus;
}

export interface JobRow {
  id: string;
  title: string;
  details: string;
  links: string;
  status: JobStatus;
  project: string | null;
  milestone: string | null;
  from_member: string;
  to_member: string | null;
  to_role: string | null;
  type: JobType;
  reply_to: string | null;
  priority: JobPriority;
  steps: string | null;
  current_step: number;
  eta: string | null;
  claimed_by: string | null;
  claimed_at: string | null;
  lease_expires_at: string | null;
  block_reason: string | null;
  block_waiting_on: string | null;
  result_text: string | null;
  result_links: string | null;
  result_revisions: number;
  closed_at: string | null;
  closed_by: string | null;
  closed_via: string | null;
  close_note: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface EtaHistoryEntry {
  eta: string;
  reason: string;
  changed_at: string;
  changed_by: string;
}

export interface JobView {
  job_id: string;
  title: string;
  details: string;
  links: string[];
  status: JobStatus;
  project: string | null;
  milestone: string | null;
  from_member: string;
  to_member: string | null;
  to_role: string | null;
  type: JobType;
  reply_to: string | null;
  priority: JobPriority;
  steps: string[] | null;
  current_step: number;
  eta: string | null;
  eta_history?: EtaHistoryEntry[];
  claimed_by: string | null;
  claimed_at: string | null;
  lease_expires_at: string | null;
  block_reason: string | null;
  block_waiting_on: string | null;
  result_text: string | null;
  result_links: string[] | null;
  result_revisions: number;
  closed_at: string | null;
  closed_by: string | null;
  closed_via: string | null;
  close_note: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export type HubErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "INVALID_STATE"
  | "CLAIM_CONFLICT";

export class HubError extends Error {
  readonly code: HubErrorCode;
  readonly httpStatus: number;
  readonly meta?: Record<string, unknown>;

  constructor(
    code: HubErrorCode,
    message: string,
    httpStatus = 400,
    meta?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "HubError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.meta = meta;
  }
}
