export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  LEASE_MINUTES?: string;
  PATROL_QUEUE_HELD_MINUTES?: string;
  PATROL_STUCK_BLOCKED_MINUTES?: string;
  PATROL_APPROVAL_MINUTES?: string;
  PATROL_APPROVAL_TARGETS?: string;
  PATROL_DELIVERY_FAIL_THRESHOLD?: string;
  PATROL_FAILURE_WINDOW_MINUTES?: string;
  NIGHT_START_HOUR?: string;
  NIGHT_END_HOUR?: string;
  TIMEZONE?: string;
  WEBHOOK_URL?: string;
  WEBHOOK_SECRET?: string;
  WEBHOOK_MAX_RETRIES?: string;
  WEBHOOK_RETRY_DELAY_MS?: string;
  WEBHOOK_REPLAY_TOLERANCE_SECONDS?: string;
  AUTO_OK_MEMBERS?: string;
  SHELVE_ALLOWED_MEMBERS?: string;
  AUTO_MODE?: string;
  AUTO_DAILY_LIMIT?: string;
  AUTO_LEASE_MINUTES?: string;
  BOARD_PUBLIC?: string;
  SPACE_OWNER_TARGETS?: string;
  SPACE_ON_DEMAND_MEMBERS?: string;
  SPACE_LEASE_EXPIRING_MINUTES?: string;
  CSP_FRAME_ANCESTORS?: string;
  MAX_IN_PROGRESS_PER_MEMBER?: string;
}

export const PATROL_CATEGORIES = [
  "stuck",
  "queue_held",
  "awaiting_approval",
  "delivery_failing",
  "duplicate_candidate",
] as const;
export type PatrolCategory = (typeof PATROL_CATEGORIES)[number];

export type PatrolStrategyBucket = "needs_decision" | "waiting_too_long" | "stuck";

export interface PatrolStateRow {
  entity_key: string;
  category: PatrolCategory;
  state: "active" | "resolved";
  priority: JobPriority;
  summary: string;
  notified_at: string | null;
  first_detected_at: string;
  last_seen_at: string;
  resolved_at: string | null;
}

export interface WebhookHealthRow {
  id: number;
  consecutive_failures: number;
  last_error: string | null;
  last_failure_at: string | null;
  last_success_at: string | null;
  last_patrol_at?: string | null;
  updated_at: string;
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
  auto_ok: number;
  steps: string | null;
  current_step: number;
  eta: string | null;
  claimed_by: string | null;
  claimed_at: string | null;
  lease_expires_at: string | null;
  block_reason: string | null;
  block_waiting_on: string | null;
  shelved_at?: string | null;
  shelved_reason?: string | null;
  acceptance_criteria?: string | null;
  merged_into?: string | null;
  delivered_by?: string | null;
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

export const JOB_EVENT_TYPES = [
  "reply",
  "delivery",
  "rework",
  "question",
  "forward",
  "comment",
  "receipt",
  "ruling",
  "accept",
  "reopen",
  "reassign",
  "merge",
  "merged_from",
] as const;
export type JobEventType = (typeof JOB_EVENT_TYPES)[number];

export interface JobEventRow {
  id: number;
  job_id: string;
  actor: string;
  event_type: string;
  title: string | null;
  content: string;
  links: string;
  to_member: string | null;
  to_role: string | null;
  meta: string;
  created_at: string;
}

export interface JobEventView {
  id: number;
  job_id: string;
  actor: string;
  event_type: string;
  title: string | null;
  content: string;
  links: string[];
  to_member: string | null;
  to_role: string | null;
  meta: Record<string, unknown>;
  created_at: string;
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
  auto_ok: 0 | 1;
  steps: string[] | null;
  current_step: number;
  eta: string | null;
  eta_history?: EtaHistoryEntry[];
  acceptance_criteria?: string | null;
  merged_into?: string | null;
  delivered_by?: string | null;
  next_actor?: string | null;
  next_action?: string | null;
  my_turn?: boolean;
  events?: JobEventView[];
  claimed_by: string | null;
  claimed_at: string | null;
  lease_expires_at: string | null;
  block_reason: string | null;
  block_waiting_on: string | null;
  shelved_at?: string | null;
  shelved_reason?: string | null;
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
  | "CLAIM_CONFLICT"
  | "WIP_LIMIT_EXCEEDED"
  | "RATE_LIMITED";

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
