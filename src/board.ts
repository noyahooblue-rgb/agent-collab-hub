import { categoryToStrategyBucket, parsePatrolConfig } from "./patrol.ts";
import {
  projectPublicAuditPayload,
  sanitizeSystemAlertSummary,
} from "./space-privacy.ts";
import type {
  Env,
  JobPriority,
  JobStatus,
  JobType,
  MemberRow,
  PatrolCategory,
  PatrolStateRow,
  PatrolStrategyBucket,
} from "./types.ts";
import { nowIso, safeJsonParseStringArray } from "./utils.ts";

export type BoardColor = "green" | "blue" | "orange" | "pink" | "gray";
export type MilestoneStatus = "released" | "in_progress" | "planned";

export const OPEN_JOB_STATUSES_SQL = "'queued', 'acknowledged', 'in_progress', 'blocked', 'failed'";

export const PUBLIC_JOB_COLUMNS = [
  "id",
  "title",
  "status",
  "project",
  "milestone",
  "from_member",
  "to_member",
  "to_role",
  "type",
  "reply_to",
  "priority",
  "auto_ok",
  "steps",
  "current_step",
  "eta",
  "claimed_by",
  "claimed_at",
  "lease_expires_at",
  "block_reason",
  "block_waiting_on",
  "shelved_at",
  "merged_into",
  "closed_at",
  "closed_by",
  "closed_via",
  "created_at",
  "updated_at",
].join(", ");

export interface PublicJobRow {
  id: string;
  title: string;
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
  shelved_at: string | null;
  merged_into?: string | null;
  closed_at: string | null;
  closed_by: string | null;
  closed_via: string | null;
  created_at: string;
  updated_at: string;
}

export interface MergedJobAlert {
  job_id: string;
  categories: PatrolCategory[];
  primary_category: PatrolCategory;
  strategy_bucket: PatrolStrategyBucket;
  priority: JobPriority;
  summaries: string[];
  first_detected_at: string;
  last_seen_at: string;
  merged_count: number;
}

export interface SystemPatrolAlert {
  entity_key: string;
  category: PatrolCategory;
  strategy_bucket: PatrolStrategyBucket;
  priority: JobPriority;
  summary: string;
  first_detected_at: string;
  last_seen_at: string;
}

export interface BoardThreadItem {
  job_id: string;
  type: JobType;
  title: string;
  from_member: string;
  to_member: string | null;
  status: JobStatus;
  created_at: string;
}

export interface BoardTimelineEvent {
  action: string;
  actor: string;
  at: string;
  payload: Record<string, unknown>;
}

export interface BoardTaskCard {
  job_id: string;
  title: string;
  type: JobType;
  status: JobStatus;
  board_color: BoardColor;
  priority: JobPriority;
  auto_ok: 0 | 1;
  project: string;
  milestone: string;
  from_member: string;
  to_member: string | null;
  to_role: string | null;
  assignee_display: string;
  next_actor: string | null;
  next_actor_display: string | null;
  next_action: string | null;
  claimed_by: string | null;
  lease_expires_at: string | null;
  steps_total: number;
  current_step: number;
  eta: string | null;
  target_date: string;
  overdue_hours: number;
  waiting_hours: number;
  block_reason: string | null;
  block_waiting_on: string | null;
  shelved_at: string | null;
  merged_into?: string | null;
  created_at: string;
  updated_at: string;
  alerts: MergedJobAlert | null;
  thread?: BoardThreadItem[];
  timeline_events?: BoardTimelineEvent[];
}

export interface BoardVersionPill {
  name: string;
  status: MilestoneStatus;
  target_date: string | null;
  done: number;
  total: number;
}

export interface BoardProjectLane {
  name: string;
  current_milestone: string | null;
  progress: { done: number; total: number };
  next_delivery_date: string | null;
  waiting_on_user: string | null;
  versions: BoardVersionPill[];
  tasks: BoardTaskCard[];
}

export interface BoardFilters {
  project: string | null;
  milestone: string | null;
  status: string | null;
  member: string | null;
  include_done: boolean;
  days_before: number;
  days_after: number;
  lite?: boolean;
}

export interface BoardResponseV1 {
  contract_version: "v1";
  generated_at: string;
  timezone: string;
  today: string;
  timeline: {
    start_date: string;
    end_date: string;
    days: string[];
  };
  filters: BoardFilters;
  summary: {
    projects: number;
    tasks_total: number;
    by_color: Record<BoardColor, number>;
    active_alerts: number;
  };
  projects: BoardProjectLane[];
  alerts: {
    jobs: MergedJobAlert[];
    system: SystemPatrolAlert[];
  };
}

interface AuditRow {
  job_id: string | null;
  actor: string;
  action: string;
  payload: string;
  at: string;
}

interface MilestoneAggRow {
  project: string | null;
  milestone: string | null;
  status: JobStatus;
  cnt: number;
  max_target_iso: string | null;
  min_open_eta: string | null;
}

const ALERT_SEVERITY_ORDER: readonly PatrolCategory[] = [
  "stuck",
  "delivery_failing",
  "awaiting_approval",
  "queue_held",
  "duplicate_candidate",
];

export const UNCLASSIFIED_PROJECT = "其他";
export const UNCLASSIFIED_MILESTONE = "";

const QUIET_NON_ALERT_TYPES = new Set<JobType>(["delivery", "receipt", "notice"]);

export function isQuietNonAlertType(type: JobType): boolean {
  return QUIET_NON_ALERT_TYPES.has(type);
}

export function isWaitingOnPrereqJob(
  job: Pick<PublicJobRow, "status" | "block_waiting_on">,
  approvalTargets: readonly string[] = [],
  ownerTargets: readonly string[] = [],
): boolean {
  if (job.status !== "blocked") return false;
  const waitingOn = job.block_waiting_on?.trim();
  if (!waitingOn) return false;
  const lower = waitingOn.toLowerCase();
  if (approvalTargets.includes(lower) || ownerTargets.includes(lower)) return false;
  return true;
}

function severityRank(category: PatrolCategory): number {
  const idx = ALERT_SEVERITY_ORDER.indexOf(category);
  return idx === -1 ? ALERT_SEVERITY_ORDER.length : idx;
}

export function formatLocalDate(isoTimestamp: string, timeZone: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return isoTimestamp.slice(0, 10);
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback to UTC
  }
  return date.toISOString().slice(0, 10);
}

export function addDaysToYmd(ymd: string, deltaDays: number): string {
  const ms = Date.parse(`${ymd}T00:00:00.000Z`);
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

export function buildTimelineDays(todayYmd: string, daysBefore: number, daysAfter: number): string[] {
  const days: string[] = [];
  for (let d = -daysBefore; d <= daysAfter; d++) {
    days.push(addDaysToYmd(todayYmd, d));
  }
  return days;
}

/**
 * Merges active patrol_state alerts per job_id (API-layer merge for "巡检双响").
 * System-level alerts (webhook:outbound, queue:delivery_failures) are separated into `system`.
 */
export function mergeActivePatrolAlerts(activeRows: readonly PatrolStateRow[]): {
  byJob: Map<string, MergedJobAlert>;
  jobs: MergedJobAlert[];
  system: SystemPatrolAlert[];
} {
  const byJob = new Map<string, MergedJobAlert>();
  const system: SystemPatrolAlert[] = [];

  for (const row of activeRows) {
    if (row.state !== "active") continue;

    if (
      row.entity_key === "webhook:outbound" ||
      row.entity_key === "queue:delivery_failures" ||
      row.entity_key.startsWith("dup:")
    ) {
      system.push({
        entity_key: row.entity_key,
        category: row.category,
        strategy_bucket: categoryToStrategyBucket(row.category),
        priority: row.priority,
        summary: row.entity_key.startsWith("dup:")
          ? row.summary
          : sanitizeSystemAlertSummary(row.entity_key, row.summary),
        first_detected_at: row.first_detected_at,
        last_seen_at: row.last_seen_at,
      });
      continue;
    }

    const existing = byJob.get(row.entity_key);
    if (!existing) {
      byJob.set(row.entity_key, {
        job_id: row.entity_key,
        categories: [row.category],
        primary_category: row.category,
        strategy_bucket: categoryToStrategyBucket(row.category),
        priority: row.priority,
        summaries: row.summary ? [row.summary] : [],
        first_detected_at: row.first_detected_at,
        last_seen_at: row.last_seen_at,
        merged_count: 1,
      });
      continue;
    }

    if (!existing.categories.includes(row.category)) {
      existing.categories.push(row.category);
      existing.categories.sort((a, b) => severityRank(a) - severityRank(b));
      existing.primary_category = existing.categories[0]!;
      existing.strategy_bucket = categoryToStrategyBucket(existing.primary_category);
      existing.merged_count = existing.categories.length;
    }
    if (row.priority === "urgent") {
      existing.priority = "urgent";
    }
    if (row.summary && !existing.summaries.includes(row.summary)) {
      existing.summaries.push(row.summary);
    }
    if (row.first_detected_at < existing.first_detected_at) {
      existing.first_detected_at = row.first_detected_at;
    }
    if (row.last_seen_at > existing.last_seen_at) {
      existing.last_seen_at = row.last_seen_at;
    }
  }

  const jobs = [...byJob.values()].sort((a, b) => {
    const sevDiff = severityRank(a.primary_category) - severityRank(b.primary_category);
    if (sevDiff !== 0) return sevDiff;
    return a.first_detected_at.localeCompare(b.first_detected_at);
  });

  return { byJob, jobs, system };
}

export function parseBoardFilters(searchParams: URLSearchParams): BoardFilters {
  const trimOrNull = (key: string): string | null => {
    const val = searchParams.get(key)?.trim();
    return val && val.length > 0 ? val : null;
  };

  const clampDays = (key: string, fallback: number): number => {
    const raw = searchParams.get(key);
    if (raw === null || raw.trim() === "") return fallback;
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 0) return fallback;
    return Math.min(parsed, 30);
  };

  const includeDoneRaw = searchParams.get("include_done")?.trim().toLowerCase();
  const includeDone = includeDoneRaw !== "false" && includeDoneRaw !== "0";

  const liteRaw = searchParams.get("lite")?.trim().toLowerCase();
  const lite = liteRaw === "1" || liteRaw === "true";

  const filters: BoardFilters = {
    project: trimOrNull("project"),
    milestone: trimOrNull("milestone"),
    status: trimOrNull("status"),
    member: trimOrNull("member"),
    include_done: includeDone,
    days_before: clampDays("days_before", 2),
    days_after: clampDays("days_after", 5),
  };
  if (lite) {
    filters.lite = true;
  }
  return filters;
}

export function hoursBetween(earlierIso: string, laterIso: string): number {
  const diffMs = Date.parse(laterIso) - Date.parse(earlierIso);
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 0;
  return Math.round((diffMs / 3_600_000) * 10) / 10;
}

export function computeBoardColor(
  job: Pick<
    PublicJobRow,
    | "status"
    | "claimed_by"
    | "lease_expires_at"
    | "eta"
    | "updated_at"
    | "type"
    | "block_waiting_on"
    | "shelved_at"
  >,
  mergedAlert: MergedJobAlert | null,
  now: string,
  queueHeldMinutes: number,
  approvalTargets: readonly string[] = [],
  ownerTargets: readonly string[] = [],
): BoardColor {
  if (job.status === "done") return "green";

  // Shelved jobs are neutral gray ("not pending") and never light red ("pink")
  if (job.shelved_at) return "gray";

  // Noise reduction: delivery, receipt, and notice never light red ("pink")
  if (isQuietNonAlertType(job.type)) {
    return job.status === "in_progress" ? "blue" : "orange";
  }

  // Waiting on prerequisite: blocked with non-empty block_waiting_on (non-owner/non-approval) does not light red
  if (isWaitingOnPrereqJob(job, approvalTargets, ownerTargets)) {
    return "orange";
  }

  if (job.status === "blocked" || job.status === "failed") return "pink";

  const leaseExpired =
    job.status === "in_progress" &&
    (!job.claimed_by || !job.lease_expires_at || job.lease_expires_at < now);
  if (leaseExpired) return "pink";

  const etaPassed = job.eta !== null && job.eta < now;
  if (etaPassed) return "pink";

  if (
    mergedAlert &&
    mergedAlert.categories.some(
      (cat) => cat === "stuck" || cat === "queue_held" || cat === "delivery_failing",
    )
  ) {
    return "pink";
  }

  const waitingMins = (Date.parse(now) - Date.parse(job.updated_at)) / 60_000;
  if (
    (job.status === "queued" || job.status === "acknowledged") &&
    (job.type === "task" || job.type === "ruling_request") &&
    waitingMins >= queueHeldMinutes
  ) {
    return "pink";
  }

  if (job.status === "in_progress") return "blue";
  return "orange";
}

export function computeNextTurn(
  job: Pick<
    PublicJobRow,
    | "status"
    | "type"
    | "from_member"
    | "to_member"
    | "to_role"
    | "claimed_by"
    | "block_reason"
    | "block_waiting_on"
    | "shelved_at"
  >,
  memberDisplayMap: ReadonlyMap<string, string>,
): { next_actor: string | null; next_actor_display: string | null; next_action: string | null } {
  if (job.status === "done" || job.status === "failed") {
    return { next_actor: null, next_actor_display: null, next_action: null };
  }
  const displayOf = (id: string | null): string | null =>
    id ? (memberDisplayMap.get(id) ?? id) : null;

  if (job.shelved_at) {
    const actor = job.from_member;
    return { next_actor: actor, next_actor_display: displayOf(actor), next_action: "已搁置，待恢复" };
  }
  if (job.status === "blocked") {
    const actor = job.block_waiting_on?.trim() || job.from_member;
    const action = job.block_reason ? `处理卡点：${job.block_reason}` : "解除阻塞";
    return { next_actor: actor, next_actor_display: displayOf(actor), next_action: action };
  }
  if (job.type === "ruling_request") {
    const actor = job.to_member ?? job.to_role ?? "architect";
    return { next_actor: actor, next_actor_display: displayOf(actor), next_action: "给出裁定" };
  }
  if (job.status === "in_progress") {
    if (job.to_member === job.from_member && job.claimed_by && job.claimed_by !== job.from_member) {
      return {
        next_actor: job.from_member,
        next_actor_display: displayOf(job.from_member),
        next_action: "验收结单",
      };
    }
    const actor = job.claimed_by ?? job.to_member ?? job.to_role ?? job.from_member;
    return { next_actor: actor, next_actor_display: displayOf(actor), next_action: "继续推进" };
  }
  if (job.status === "acknowledged") {
    const actor = job.to_member ?? job.to_role ?? job.from_member;
    return { next_actor: actor, next_actor_display: displayOf(actor), next_action: "开始执行" };
  }
  // queued
  if (job.to_member && job.to_member === job.from_member) {
    return {
      next_actor: job.from_member,
      next_actor_display: displayOf(job.from_member),
      next_action: "验收结单",
    };
  }
  const actor = job.to_member ?? job.to_role ?? job.from_member;
  return { next_actor: actor, next_actor_display: displayOf(actor), next_action: "领取开工" };
}

export function computeOverdueHours(
  job: Pick<PublicJobRow, "status" | "lease_expires_at" | "eta" | "updated_at">,
  color: BoardColor,
  now: string,
): number {
  if (color !== "pink") return 0;
  if (job.status === "in_progress" && job.lease_expires_at && job.lease_expires_at < now) {
    return Math.max(0.1, hoursBetween(job.lease_expires_at, now));
  }
  if (job.eta && job.eta < now) {
    return Math.max(0.1, hoursBetween(job.eta, now));
  }
  return Math.max(0.1, hoursBetween(job.updated_at, now));
}

async function fetchPublicJobsByIds(db: D1Database, ids: readonly string[]): Promise<PublicJobRow[]> {
  if (ids.length === 0) return [];
  const results: PublicJobRow[] = [];
  const chunkSize = 80;
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => "?").join(", ");
    const res = await db
      .prepare(`SELECT ${PUBLIC_JOB_COLUMNS} FROM jobs WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .all<PublicJobRow>();
    if (res.results) results.push(...res.results);
  }
  return results;
}

async function fetchAuditsForJobs(
  db: D1Database,
  jobIds: readonly string[],
): Promise<Map<string, BoardTimelineEvent[]>> {
  const auditsByJob = new Map<string, BoardTimelineEvent[]>();
  if (jobIds.length === 0) return auditsByJob;

  const chunkSize = 80;
  for (let i = 0; i < jobIds.length; i += chunkSize) {
    const chunk = jobIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => "?").join(", ");
    const res = await db
      .prepare(
        `SELECT job_id, actor, action, payload, at
         FROM audit_events
         WHERE job_id IN (${placeholders})
         ORDER BY at ASC, id ASC`,
      )
      .bind(...chunk)
      .all<AuditRow>();

    for (const row of res.results ?? []) {
      if (!row.job_id) continue;
      const list = auditsByJob.get(row.job_id) ?? [];
      list.push({
        action: row.action,
        actor: row.actor,
        at: row.at,
        payload: projectPublicAuditPayload(row.payload),
      });
      auditsByJob.set(row.job_id, list);
    }
  }
  return auditsByJob;
}

interface ProjectAggSummary {
  versions: BoardVersionPill[];
  currentMilestone: string | null;
  progress: { done: number; total: number };
  nextDeliveryDate: string | null;
}

function buildProjectAggregations(
  rows: readonly MilestoneAggRow[],
  timeZone: string,
): Map<string, ProjectAggSummary> {
  interface Bucket {
    done: number;
    total: number;
    anyActive: boolean;
    maxTargetDate: string | null;
    minOpenEtaDate: string | null;
  }
  const byProject = new Map<string, Map<string, Bucket>>();

  for (const row of rows) {
    const projectName = row.project?.trim() || UNCLASSIFIED_PROJECT;
    const milestoneName = row.milestone?.trim() || UNCLASSIFIED_MILESTONE;
    let mMap = byProject.get(projectName);
    if (!mMap) {
      mMap = new Map<string, Bucket>();
      byProject.set(projectName, mMap);
    }
    let bucket = mMap.get(milestoneName);
    if (!bucket) {
      bucket = {
        done: 0,
        total: 0,
        anyActive: false,
        maxTargetDate: null,
        minOpenEtaDate: null,
      };
      mMap.set(milestoneName, bucket);
    }
    const cnt = Number(row.cnt) || 0;
    bucket.total += cnt;
    if (row.status === "done") {
      bucket.done += cnt;
    }
    if (row.status === "in_progress" || row.status === "blocked" || row.status === "acknowledged") {
      bucket.anyActive = true;
    }
    if (row.max_target_iso) {
      const d = formatLocalDate(row.max_target_iso, timeZone);
      if (!bucket.maxTargetDate || d > bucket.maxTargetDate) {
        bucket.maxTargetDate = d;
      }
    }
    if (row.min_open_eta) {
      const d = formatLocalDate(row.min_open_eta, timeZone);
      if (!bucket.minOpenEtaDate || d < bucket.minOpenEtaDate) {
        bucket.minOpenEtaDate = d;
      }
    }
  }

  const summaries = new Map<string, ProjectAggSummary>();
  for (const [projectName, mMap] of byProject.entries()) {
    const versions: BoardVersionPill[] = [];
    let earliestOpenEta: string | null = null;
    let totalDoneAll = 0;
    let totalCountAll = 0;

    for (const [mName, bucket] of mMap.entries()) {
      totalDoneAll += bucket.done;
      totalCountAll += bucket.total;
      if (bucket.minOpenEtaDate && (!earliestOpenEta || bucket.minOpenEtaDate < earliestOpenEta)) {
        earliestOpenEta = bucket.minOpenEtaDate;
      }
      // Omit empty/unnamed milestone from milestone pills (no "未归类" pill)
      if (!mName) continue;

      let status: MilestoneStatus = "planned";
      if (bucket.total > 0 && bucket.done === bucket.total) {
        status = "released";
      } else if (bucket.done > 0 || bucket.anyActive) {
        status = "in_progress";
      }
      versions.push({
        name: mName,
        status,
        target_date: bucket.maxTargetDate,
        done: bucket.done,
        total: bucket.total,
      });
    }

    versions.sort((a, b) => {
      return (a.target_date ?? "9999-99-99").localeCompare(b.target_date ?? "9999-99-99");
    });

    const activeVersion =
      versions.find((v) => v.status === "in_progress") ??
      versions.find((v) => v.status === "planned") ??
      versions[versions.length - 1] ??
      null;

    summaries.set(projectName, {
      versions,
      currentMilestone: activeVersion?.name ?? null,
      progress: activeVersion
        ? { done: activeVersion.done, total: activeVersion.total }
        : { done: totalDoneAll, total: totalCountAll },
      nextDeliveryDate: earliestOpenEta ?? activeVersion?.target_date ?? null,
    });
  }

  return summaries;
}

export async function buildBoardData(
  env: Env,
  filters: BoardFilters,
  now: string = nowIso(),
): Promise<BoardResponseV1> {
  const config = parsePatrolConfig(env);
  const timeZone = config.timeZone;
  const today = formatLocalDate(now, timeZone);
  const days = buildTimelineDays(today, filters.days_before, filters.days_after);
  const lite = Boolean(filters.lite);

  // Buffer -1 day from timeline start to cover UTC±14 timezone offsets
  const windowStartYmd = addDaysToYmd(days[0] ?? today, -1);
  const windowStartIso = `${windowStartYmd}T00:00:00.000Z`;

  const [openJobsRes, doneJobsRes, membersRes, patrolRes, milestoneAggRes] = await Promise.all([
    env.DB.prepare(
      `SELECT ${PUBLIC_JOB_COLUMNS} FROM jobs
       WHERE status IN (${OPEN_JOB_STATUSES_SQL})
       ORDER BY created_at ASC, rowid ASC`,
    ).all<PublicJobRow>(),
    filters.include_done
      ? env.DB.prepare(
          `SELECT ${PUBLIC_JOB_COLUMNS} FROM jobs
           WHERE status = 'done' AND updated_at >= ?
           ORDER BY updated_at DESC`,
        )
          .bind(windowStartIso)
          .all<PublicJobRow>()
      : Promise.resolve({ results: [] as PublicJobRow[] }),
    env.DB.prepare("SELECT id, display_name, roles FROM members").all<
      Pick<MemberRow, "id" | "display_name" | "roles">
    >(),
    env.DB.prepare(
      `SELECT entity_key, category, state, priority, summary, notified_at, first_detected_at, last_seen_at, resolved_at
       FROM patrol_state
       WHERE state = 'active'`,
    ).all<PatrolStateRow>(),
    env.DB.prepare(
      `SELECT
         project,
         milestone,
         status,
         COUNT(*) AS cnt,
         MAX(COALESCE(eta, closed_at, updated_at)) AS max_target_iso,
         MIN(CASE WHEN status IN (${OPEN_JOB_STATUSES_SQL}) AND eta IS NOT NULL THEN eta END) AS min_open_eta
       FROM jobs
       WHERE reply_to IS NULL
       GROUP BY project, milestone, status`,
    ).all<MilestoneAggRow>(),
  ]);

  const jobById = new Map<string, PublicJobRow>();
  for (const job of openJobsRes.results ?? []) {
    jobById.set(job.id, job);
  }
  for (const job of doneJobsRes.results ?? []) {
    if (!jobById.has(job.id)) {
      jobById.set(job.id, job);
    }
  }

  const memberDisplayMap = new Map<string, string>();
  for (const m of membersRes.results ?? []) {
    const roles = safeJsonParseStringArray(m.roles).map((r) => r.toLowerCase());
    if (roles.length > 0 && roles.every((r) => r === "viewer")) continue;
    memberDisplayMap.set(m.id, m.display_name || m.id);
  }

  const mergedAlerts = mergeActivePatrolAlerts(patrolRes.results ?? []);
  const projectAggs = buildProjectAggregations(milestoneAggRes.results ?? [], timeZone);

  // Root-only cards (reply_to IS NULL); resolve orphan replies by fetching their missing ancestors
  const repliesByRoot = new Map<string, BoardThreadItem[]>();
  const loadedJobs = [...jobById.values()];
  const replyJobs = loadedJobs.filter((j) => j.reply_to !== null);

  if (!lite && replyJobs.length > 0) {
    // Walk up missing parents (max depth 20) so orphan replies attach to their true root card
    for (let depth = 0; depth < 20; depth++) {
      const missingIds = new Set<string>();
      for (const job of jobById.values()) {
        if (job.reply_to && !jobById.has(job.reply_to)) {
          missingIds.add(job.reply_to);
        }
      }
      if (missingIds.size === 0) break;
      const fetched = await fetchPublicJobsByIds(env.DB, [...missingIds]);
      if (fetched.length === 0) break;
      for (const row of fetched) {
        jobById.set(row.id, row);
      }
    }

    for (const job of replyJobs) {
      let rootId = job.reply_to!;
      const visited = new Set<string>([job.id]);
      for (let depth = 0; depth < 20; depth++) {
        if (visited.has(rootId)) break;
        visited.add(rootId);
        const parent = jobById.get(rootId);
        if (!parent || !parent.reply_to) break;
        rootId = parent.reply_to;
      }
      const rootJob = jobById.get(rootId);
      if (rootJob && rootJob.reply_to === null) {
        const list = repliesByRoot.get(rootJob.id) ?? [];
        list.push({
          job_id: job.id,
          type: job.type,
          title: job.title,
          from_member: job.from_member,
          to_member: job.to_member,
          status: job.status,
          created_at: job.created_at,
        });
        repliesByRoot.set(rootJob.id, list);
      }
    }
  }

  const rootJobs = [...jobById.values()]
    .filter((j) => j.reply_to === null)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));

  // Filter root jobs first so we only fetch audit_events for matched cards
  const matchedRootJobs: Array<{
    job: PublicJobRow;
    projectName: string;
    milestoneName: string;
    mergedAlert: MergedJobAlert | null;
    boardColor: BoardColor;
  }> = [];

  for (const job of rootJobs) {
    const projectName = job.project?.trim() || UNCLASSIFIED_PROJECT;
    const milestoneName = job.milestone?.trim() || UNCLASSIFIED_MILESTONE;
    const mergedAlert = mergedAlerts.byJob.get(job.id) ?? null;
    const boardColor = computeBoardColor(
      job,
      mergedAlert,
      now,
      config.queueHeldMinutes,
      config.approvalTargets,
    );

    if (filters.project && projectName !== filters.project) continue;
    if (filters.milestone && milestoneName !== filters.milestone) continue;
    if (!filters.include_done && job.status === "done") continue;
    if (filters.status) {
      const f = filters.status.toLowerCase();
      if (job.status !== f && boardColor !== f) continue;
    }
    if (filters.member) {
      const m = filters.member;
      if (job.to_member !== m && job.claimed_by !== m) continue;
    }

    matchedRootJobs.push({ job, projectName, milestoneName, mergedAlert, boardColor });
  }

  const auditsByJob = lite
    ? new Map<string, BoardTimelineEvent[]>()
    : await fetchAuditsForJobs(
        env.DB,
        matchedRootJobs.map((m) => m.job.id),
      );

  const byColor: Record<BoardColor, number> = {
    green: 0,
    blue: 0,
    orange: 0,
    pink: 0,
    gray: 0,
  };
  const projectMap = new Map<string, BoardTaskCard[]>();
  const matchedJobIds = new Set<string>();

  for (const { job, projectName, milestoneName, mergedAlert, boardColor } of matchedRootJobs) {
    const assigneeId = job.claimed_by ?? job.to_member ?? job.to_role ?? "未指派";
    const assigneeDisplay = memberDisplayMap.get(assigneeId) ?? assigneeId;
    const steps = job.steps ? safeJsonParseStringArray(job.steps) : [];
    const targetIso = job.eta ?? job.closed_at ?? job.updated_at;
    const targetDate = formatLocalDate(targetIso, timeZone);
    const nextTurn = computeNextTurn(job, memberDisplayMap);

    const card: BoardTaskCard = {
      job_id: job.id,
      title: job.title,
      type: job.type,
      status: job.status,
      board_color: boardColor,
      priority: job.priority,
      auto_ok: job.auto_ok ? 1 : 0,
      project: projectName,
      milestone: milestoneName,
      from_member: job.from_member,
      to_member: job.to_member,
      to_role: job.to_role,
      assignee_display: assigneeDisplay,
      next_actor: nextTurn.next_actor,
      next_actor_display: nextTurn.next_actor_display,
      next_action: nextTurn.next_action,
      claimed_by: job.claimed_by,
      lease_expires_at: job.lease_expires_at,
      steps_total: steps.length,
      current_step: job.current_step,
      eta: job.eta,
      target_date: targetDate,
      overdue_hours: computeOverdueHours(job, boardColor, now),
      waiting_hours: hoursBetween(job.updated_at, now),
      block_reason: job.block_reason,
      block_waiting_on: job.block_waiting_on,
      shelved_at: job.shelved_at ?? null,
      merged_into: job.merged_into ?? null,
      created_at: job.created_at,
      updated_at: job.updated_at,
      alerts: mergedAlert,
      ...(lite
        ? {}
        : {
            thread: (repliesByRoot.get(job.id) ?? []).sort((a, b) =>
              a.created_at.localeCompare(b.created_at),
            ),
            timeline_events: auditsByJob.get(job.id) ?? [],
          }),
    };

    matchedJobIds.add(job.id);
    byColor[boardColor] += 1;
    const list = projectMap.get(projectName) ?? [];
    list.push(card);
    projectMap.set(projectName, list);
  }

  const projects: BoardProjectLane[] = [];
  for (const [projectName, tasks] of projectMap.entries()) {
    const agg = projectAggs.get(projectName);
    const versions = agg?.versions ?? [];
    const currentMilestone = agg?.currentMilestone ?? null;
    const progress = agg?.progress ?? {
      done: tasks.filter((t) => t.status === "done").length,
      total: tasks.length,
    };
    const nextDeliveryDate = agg?.nextDeliveryDate ?? null;

    const approvalTask = tasks.find(
      (t) =>
        t.status !== "done" &&
        (t.type === "ruling_request" ||
          t.alerts?.categories.includes("awaiting_approval") ||
          (t.block_waiting_on !== null &&
            config.approvalTargets.includes(t.block_waiting_on.toLowerCase()))),
    );

    projects.push({
      name: projectName,
      current_milestone: currentMilestone,
      progress,
      next_delivery_date: nextDeliveryDate,
      waiting_on_user: approvalTask ? approvalTask.title : null,
      versions,
      tasks,
    });
  }

  const filteredJobAlerts =
    filters.project || filters.milestone || filters.status || filters.member
      ? mergedAlerts.jobs.filter((a) => matchedJobIds.has(a.job_id))
      : mergedAlerts.jobs;

  return {
    contract_version: "v1",
    generated_at: now,
    timezone: timeZone,
    today,
    timeline: {
      start_date: days[0] ?? today,
      end_date: days[days.length - 1] ?? today,
      days,
    },
    filters,
    summary: {
      projects: projects.length,
      tasks_total: matchedJobIds.size,
      by_color: byColor,
      active_alerts: filteredJobAlerts.length + mergedAlerts.system.length,
    },
    projects,
    alerts: {
      jobs: filteredJobAlerts,
      system: mergedAlerts.system,
    },
  };
}
