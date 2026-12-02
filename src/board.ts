import { categoryToStrategyBucket, parsePatrolConfig } from "./patrol.ts";
import type {
  Env,
  JobPriority,
  JobRow,
  JobStatus,
  JobType,
  MemberRow,
  PatrolCategory,
  PatrolStateRow,
  PatrolStrategyBucket,
} from "./types.ts";
import { nowIso, safeJsonParseStringArray } from "./utils.ts";

export type BoardColor = "green" | "blue" | "orange" | "pink";
export type MilestoneStatus = "released" | "in_progress" | "planned";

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
  created_at: string;
  updated_at: string;
  alerts: MergedJobAlert | null;
  thread: BoardThreadItem[];
  timeline_events: BoardTimelineEvent[];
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

const ALERT_SEVERITY_ORDER: readonly PatrolCategory[] = [
  "stuck",
  "delivery_failing",
  "awaiting_approval",
  "queue_held",
];

const UNCLASSIFIED_PROJECT = "未归类项目";
const UNCLASSIFIED_MILESTONE = "未归类";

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

function addDaysToYmd(ymd: string, deltaDays: number): string {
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

    if (row.entity_key === "webhook:outbound" || row.entity_key === "queue:delivery_failures") {
      system.push({
        entity_key: row.entity_key,
        category: row.category,
        strategy_bucket: categoryToStrategyBucket(row.category),
        priority: row.priority,
        summary: row.summary,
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

  return {
    project: trimOrNull("project"),
    milestone: trimOrNull("milestone"),
    status: trimOrNull("status"),
    member: trimOrNull("member"),
    include_done: includeDone,
    days_before: clampDays("days_before", 2),
    days_after: clampDays("days_after", 5),
  };
}

function hoursBetween(earlierIso: string, laterIso: string): number {
  const diffMs = Date.parse(laterIso) - Date.parse(earlierIso);
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 0;
  return Math.round((diffMs / 3_600_000) * 10) / 10;
}

function computeBoardColor(
  job: JobRow,
  mergedAlert: MergedJobAlert | null,
  now: string,
  queueHeldMinutes: number,
): BoardColor {
  if (job.status === "done") return "green";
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
    job.type !== "ruling_request" &&
    waitingMins >= queueHeldMinutes
  ) {
    return "pink";
  }

  if (job.status === "in_progress") return "blue";
  return "orange";
}

function computeOverdueHours(job: JobRow, color: BoardColor, now: string): number {
  if (color !== "pink") return 0;
  if (job.status === "in_progress" && job.lease_expires_at && job.lease_expires_at < now) {
    return Math.max(0.1, hoursBetween(job.lease_expires_at, now));
  }
  if (job.eta && job.eta < now) {
    return Math.max(0.1, hoursBetween(job.eta, now));
  }
  return Math.max(0.1, hoursBetween(job.updated_at, now));
}

function safeParseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed payload
  }
  return {};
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

  const [jobsRes, membersRes, patrolRes, auditRes] = await Promise.all([
    env.DB.prepare("SELECT * FROM jobs ORDER BY created_at ASC, rowid ASC").all<JobRow>(),
    env.DB.prepare("SELECT id, display_name FROM members").all<Pick<MemberRow, "id" | "display_name">>(),
    env.DB.prepare("SELECT * FROM patrol_state WHERE state = 'active'").all<PatrolStateRow>(),
    env.DB.prepare(
      "SELECT job_id, actor, action, payload, at FROM audit_events WHERE job_id IS NOT NULL ORDER BY at ASC, id ASC",
    ).all<AuditRow>(),
  ]);

  const allJobs = jobsRes.results ?? [];
  const memberDisplayMap = new Map<string, string>();
  for (const m of membersRes.results ?? []) {
    memberDisplayMap.set(m.id, m.display_name || m.id);
  }

  const mergedAlerts = mergeActivePatrolAlerts(patrolRes.results ?? []);

  const auditsByJob = new Map<string, BoardTimelineEvent[]>();
  for (const row of auditRes.results ?? []) {
    if (!row.job_id) continue;
    const list = auditsByJob.get(row.job_id) ?? [];
    list.push({
      action: row.action,
      actor: row.actor,
      at: row.at,
      payload: safeParseJsonObject(row.payload),
    });
    auditsByJob.set(row.job_id, list);
  }

  // Group reply threads under their root job so task cards stay uncluttered
  const jobById = new Map<string, JobRow>();
  for (const job of allJobs) jobById.set(job.id, job);

  const repliesByRoot = new Map<string, BoardThreadItem[]>();
  const rootJobs: JobRow[] = [];

  for (const job of allJobs) {
    if (job.reply_to && jobById.has(job.reply_to)) {
      let rootId = job.reply_to;
      const visited = new Set<string>([job.id]);
      while (true) {
        if (visited.has(rootId)) break;
        visited.add(rootId);
        const parent = jobById.get(rootId);
        if (!parent || !parent.reply_to || !jobById.has(parent.reply_to)) break;
        rootId = parent.reply_to;
      }
      const list = repliesByRoot.get(rootId) ?? [];
      list.push({
        job_id: job.id,
        type: job.type,
        title: job.title,
        from_member: job.from_member,
        to_member: job.to_member,
        status: job.status,
        created_at: job.created_at,
      });
      repliesByRoot.set(rootId, list);
    } else {
      rootJobs.push(job);
    }
  }

  const byColor: Record<BoardColor, number> = { green: 0, blue: 0, orange: 0, pink: 0 };
  const projectMap = new Map<string, BoardTaskCard[]>();
  const matchedJobIds = new Set<string>();

  for (const job of rootJobs) {
    const projectName = job.project?.trim() || UNCLASSIFIED_PROJECT;
    const milestoneName = job.milestone?.trim() || UNCLASSIFIED_MILESTONE;
    const mergedAlert = mergedAlerts.byJob.get(job.id) ?? null;
    const boardColor = computeBoardColor(job, mergedAlert, now, config.queueHeldMinutes);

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

    const assigneeId = job.claimed_by ?? job.to_member ?? job.to_role ?? "未指派";
    const assigneeDisplay = memberDisplayMap.get(assigneeId) ?? assigneeId;
    const steps = job.steps ? safeJsonParseStringArray(job.steps) : [];
    const targetIso = job.eta ?? job.closed_at ?? job.updated_at;
    const targetDate = formatLocalDate(targetIso, timeZone);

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
      created_at: job.created_at,
      updated_at: job.updated_at,
      alerts: mergedAlert,
      thread: repliesByRoot.get(job.id) ?? [],
      timeline_events: auditsByJob.get(job.id) ?? [],
    };

    matchedJobIds.add(job.id);
    byColor[boardColor] += 1;
    const list = projectMap.get(projectName) ?? [];
    list.push(card);
    projectMap.set(projectName, list);
  }

  const projects: BoardProjectLane[] = [];
  for (const [projectName, tasks] of projectMap.entries()) {
    const versionGroups = new Map<string, BoardTaskCard[]>();
    for (const task of tasks) {
      const list = versionGroups.get(task.milestone) ?? [];
      list.push(task);
      versionGroups.set(task.milestone, list);
    }

    const versions: BoardVersionPill[] = [];
    for (const [mName, mTasks] of versionGroups.entries()) {
      const done = mTasks.filter((t) => t.status === "done").length;
      const total = mTasks.length;
      const anyActive = mTasks.some(
        (t) => t.status === "in_progress" || t.status === "blocked" || t.status === "acknowledged",
      );
      let status: MilestoneStatus = "planned";
      if (total > 0 && done === total) {
        status = "released";
      } else if (done > 0 || anyActive) {
        status = "in_progress";
      }
      const dates = mTasks
        .map((t) => t.target_date)
        .filter((d) => d.length > 0)
        .sort();
      versions.push({
        name: mName,
        status,
        target_date: dates.length > 0 ? dates[dates.length - 1]! : null,
        done,
        total,
      });
    }

    // Sort versions chronologically by target_date (with 未归类 last)
    versions.sort((a, b) => {
      if (a.name === UNCLASSIFIED_MILESTONE && b.name !== UNCLASSIFIED_MILESTONE) return 1;
      if (b.name === UNCLASSIFIED_MILESTONE && a.name !== UNCLASSIFIED_MILESTONE) return -1;
      return (a.target_date ?? "9999-99-99").localeCompare(b.target_date ?? "9999-99-99");
    });

    const activeVersion =
      versions.find((v) => v.status === "in_progress") ??
      versions.find((v) => v.status === "planned") ??
      versions[versions.length - 1] ??
      null;

    const currentTasks = activeVersion
      ? tasks.filter((t) => t.milestone === activeVersion.name)
      : tasks;
    const progress = {
      done: currentTasks.filter((t) => t.status === "done").length,
      total: currentTasks.length,
    };

    const upcomingDates = tasks
      .filter((t) => t.status !== "done" && t.eta !== null)
      .map((t) => t.target_date)
      .sort();
    const nextDeliveryDate = upcomingDates[0] ?? activeVersion?.target_date ?? null;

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
      current_milestone: activeVersion?.name ?? null,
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
