import {
  addDaysToYmd,
  computeBoardColor,
  computeNextTurn,
  computeOverdueHours,
  formatLocalDate,
  hoursBetween,
  isQuietNonAlertType,
  isWaitingOnPrereqJob,
  mergeActivePatrolAlerts,
  OPEN_JOB_STATUSES_SQL,
  PUBLIC_JOB_COLUMNS,
  UNCLASSIFIED_MILESTONE,
  UNCLASSIFIED_PROJECT,
  type BoardColor,
  type BoardTimelineEvent,
  type MergedJobAlert,
  type PublicJobRow,
  type SystemPatrolAlert,
} from "./board.ts";
import { parsePatrolConfig } from "./patrol.ts";
import { projectPublicAuditPayload } from "./space-privacy.ts";
import {
  HubError,
  type Env,
  type JobPriority,
  type JobStatus,
  type JobType,
  type MemberStatus,
  type PatrolStateRow,
  type WebhookHealthRow,
} from "./types.ts";
import { nowIso, safeJsonParseStringArray } from "./utils.ts";

export interface SpaceConfig {
  ownerTargets: string[];
  onDemandMembers: string[];
  leaseExpiringMinutes: number;
}

export interface SpaceCardSummary {
  job_id: string;
  title: string;
  type: JobType;
  project: string;
  milestone: string;
  status: JobStatus;
  board_color: BoardColor;
  priority: JobPriority;
  assignee_display: string;
  next_actor: string | null;
  next_actor_display: string | null;
  next_action: string | null;
  from_member: string;
  to_member: string | null;
  claimed_by: string | null;
  current_step: number;
  steps_total: number;
  eta: string | null;
  overdue_hours: number;
  waiting_hours: number;
  block_reason: string | null;
  block_waiting_on: string | null;
  shelved_at: string | null;
  auto_ok: 0 | 1;
  updated_at: string;
}

export interface SpaceWaitingOnCallGroup {
  member: string;
  display_name: string;
  count: number;
  oldest_waiting_hours: number;
  items: SpaceCardSummary[];
}

export interface SpaceJobAlert extends MergedJobAlert {
  title?: string;
  project?: string;
}

export interface SpaceProjectSnapshot {
  name: string;
  current_milestone: string | null;
  progress: { done: number; total: number };
  next_delivery_date: string | null;
  has_waiting_on_owner: boolean;
}

export interface SpaceNowResponse {
  contract_version: "space-v1";
  generated_at: string;
  timezone: string;
  today: string;
  waiting_on_owner: SpaceCardSummary[];
  waiting_on_call: SpaceWaitingOnCallGroup[];
  alerts: {
    jobs: SpaceJobAlert[];
    system: SystemPatrolAlert[];
  };
  shelved_count: number;
  waiting_prereq_count: number;
  projects: SpaceProjectSnapshot[];
  today_summary: {
    done: SpaceCardSummary[];
    due: SpaceCardSummary[];
  };
  /** Alias matching v0.1 spec `today{done[], due[]}` while keeping `today` as YYYY-MM-DD */
  today_items?: {
    done: SpaceCardSummary[];
    due: SpaceCardSummary[];
  };
  system: {
    last_patrol_at: string | null;
    webhook_ok: boolean;
    auto_mode: "on" | "off";
  };
}

export type LeaseState = "ok" | "expiring" | "expired";

export interface SpaceMemberClaim {
  job_id: string;
  title: string;
  project: string;
  status: JobStatus;
  lease_expires_at: string | null;
  lease_state: LeaseState;
}

export interface SpaceMemberItem {
  id: string;
  display_name: string;
  roles: string[];
  status: MemberStatus;
  current_claims: SpaceMemberClaim[];
  done_7d: number;
  last_active_at: string | null;
}

export interface SpaceMembersResponse {
  contract_version: "space-v1";
  generated_at: string;
  timezone: string;
  members: SpaceMemberItem[];
}

export interface SpaceThreadNode {
  job_id: string;
  reply_to: string | null;
  type: JobType;
  title: string;
  from_member: string;
  to_member: string | null;
  status: JobStatus;
  created_at: string;
  depth: number;
}

export interface SpacePublicEtaEntry {
  eta: string;
  changed_at: string;
  changed_by: string;
}

export interface SpacePublicJobEvent {
  id: number;
  actor: string;
  event_type: string;
  title: string | null;
  to_member: string | null;
  to_role: string | null;
  created_at: string;
}

export interface SpaceTaskDetail extends SpaceCardSummary {
  to_role: string | null;
  claimed_at: string | null;
  lease_expires_at: string | null;
  steps: string[];
  merged_into: string | null;
  closed_at: string | null;
  closed_by: string | null;
  closed_via: string | null;
  created_at: string;
  alerts: MergedJobAlert | null;
}

export interface SpaceTaskDetailResponse {
  contract_version: "space-v1";
  generated_at: string;
  timezone: string;
  task: SpaceTaskDetail;
  thread: SpaceThreadNode[];
  job_events: SpacePublicJobEvent[];
  events: BoardTimelineEvent[];
  eta_history: SpacePublicEtaEntry[];
}

export interface McpBoardOpenTask {
  job_id: string;
  title: string;
  status: JobStatus;
  priority: JobPriority;
  assignee: string;
  next_actor: string | null;
  next_actor_display: string | null;
  next_action: string | null;
  waiting_on: string | null;
  block_reason: string | null;
  stalled_days: number;
  shelved: boolean;
  alerts: string[];
}

export interface McpBoardProjectSummary {
  project: string;
  current_milestone: string | null;
  progress: { done: number; total: number };
  next_delivery_date: string | null;
  has_waiting_on_owner: boolean;
  open_count: number;
  open_tasks: McpBoardOpenTask[];
}

export interface McpBoardSummaryResponse {
  generated_at: string;
  timezone: string;
  today: string;
  waiting_on_owner_count: number;
  alerts_count: number;
  shelved_count: number;
  system: SpaceNowResponse["system"];
  duplicate_alerts: SystemPatrolAlert[];
  projects: McpBoardProjectSummary[];
}

interface MemberPublicRow {
  id: string;
  display_name: string;
  roles: string;
  status: MemberStatus;
}

interface MilestoneStatusCountRow {
  status: JobStatus;
  cnt: number;
  max_target_iso: string | null;
}

interface Done7dRow {
  member_id: string | null;
  cnt: number;
}

interface LastActiveRow {
  actor: string;
  at: string;
}

interface AuditRow {
  actor: string;
  action: string;
  payload: string;
  at: string;
}

interface ThreadSqlRow {
  id: string;
  reply_to: string | null;
  type: JobType;
  title: string;
  from_member: string;
  to_member: string | null;
  status: JobStatus;
  created_at: string;
  depth: number;
}

function parseCsvLower(raw: string | undefined, fallback: string): string[] {
  const source = raw === undefined ? fallback : raw;
  return source
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
}

export function parseSpaceConfig(env: Env): SpaceConfig {
  const rawMin = env.SPACE_LEASE_EXPIRING_MINUTES?.trim();
  let leaseExpiringMinutes = 5;
  if (rawMin) {
    const parsed = Number(rawMin);
    if (Number.isFinite(parsed) && parsed > 0) {
      leaseExpiringMinutes = parsed;
    }
  }
  return {
    ownerTargets: parseCsvLower(env.SPACE_OWNER_TARGETS, "user"),
    onDemandMembers: parseCsvLower(env.SPACE_ON_DEMAND_MEMBERS, ""),
    leaseExpiringMinutes,
  };
}

function readRowsCount(res: { meta?: { rows_read?: number } } | null | undefined): number {
  const val = res?.meta?.rows_read;
  return typeof val === "number" && Number.isFinite(val) ? val : 0;
}

function toCardSummary(
  job: PublicJobRow,
  memberDisplayMap: Map<string, string>,
  mergedAlert: MergedJobAlert | null,
  now: string,
  queueHeldMinutes: number,
  approvalTargets: readonly string[] = [],
  ownerTargets: readonly string[] = [],
): SpaceCardSummary {
  const projectName = job.project?.trim() || UNCLASSIFIED_PROJECT;
  const milestoneName = job.milestone?.trim() || UNCLASSIFIED_MILESTONE;
  const boardColor = computeBoardColor(
    job,
    mergedAlert,
    now,
    queueHeldMinutes,
    approvalTargets,
    ownerTargets,
  );
  const assigneeId = job.claimed_by ?? job.to_member ?? job.to_role ?? "未指派";
  const assigneeDisplay = memberDisplayMap.get(assigneeId) ?? assigneeId;
  const steps = job.steps ? safeJsonParseStringArray(job.steps) : [];
  const nextTurn = computeNextTurn(job, memberDisplayMap);

  return {
    job_id: job.id,
    title: job.title,
    type: job.type,
    project: projectName,
    milestone: milestoneName,
    status: job.status,
    board_color: boardColor,
    priority: job.priority,
    assignee_display: assigneeDisplay,
    next_actor: nextTurn.next_actor,
    next_actor_display: nextTurn.next_actor_display,
    next_action: nextTurn.next_action,
    from_member: job.from_member,
    to_member: job.to_member,
    claimed_by: job.claimed_by,
    current_step: job.current_step,
    steps_total: steps.length,
    eta: job.eta,
    overdue_hours: computeOverdueHours(job, boardColor, now),
    waiting_hours: hoursBetween(job.updated_at, now),
    block_reason: job.block_reason,
    block_waiting_on: job.block_waiting_on,
    shelved_at: job.shelved_at ?? null,
    auto_ok: job.auto_ok ? 1 : 0,
    updated_at: job.updated_at,
  };
}

export function computeLeaseState(
  leaseExpiresAt: string | null,
  now: string,
  expiringMinutes: number,
): LeaseState {
  if (!leaseExpiresAt) return "expired";
  const diffMs = Date.parse(leaseExpiresAt) - Date.parse(now);
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "expired";
  if (diffMs <= expiringMinutes * 60_000) return "expiring";
  return "ok";
}

export async function buildSpaceNowWithMeta(
  env: Env,
  now: string = nowIso(),
): Promise<{ data: SpaceNowResponse; rowsRead: number }> {
  const patrolConfig = parsePatrolConfig(env);
  const spaceConfig = parseSpaceConfig(env);
  const timeZone = patrolConfig.timeZone;
  const today = formatLocalDate(now, timeZone);

  // Yesterday UTC midnight safely covers local "today" across all timezones UTC±14
  const yesterdayYmd = addDaysToYmd(today, -1);
  const recentDoneCutoffIso = `${yesterdayYmd}T00:00:00.000Z`;

  let rowsRead = 0;

  const [openJobsRes, recentDoneRes, membersRes, patrolRes, healthRes] = await Promise.all([
    env.DB.prepare(
      `SELECT ${PUBLIC_JOB_COLUMNS} FROM jobs
       WHERE status IN (${OPEN_JOB_STATUSES_SQL})
       ORDER BY created_at ASC, rowid ASC`,
    ).all<PublicJobRow>(),
    env.DB.prepare(
      `SELECT ${PUBLIC_JOB_COLUMNS} FROM jobs
       WHERE status = 'done' AND updated_at >= ?
       ORDER BY updated_at DESC`,
    )
      .bind(recentDoneCutoffIso)
      .all<PublicJobRow>(),
    env.DB.prepare("SELECT id, display_name FROM members").all<{
      id: string;
      display_name: string;
    }>(),
    env.DB.prepare(
      `SELECT entity_key, category, state, priority, summary, notified_at, first_detected_at, last_seen_at, resolved_at
       FROM patrol_state
       WHERE state = 'active'`,
    ).all<PatrolStateRow>(),
    env.DB.prepare(
      "SELECT id, consecutive_failures, last_patrol_at, updated_at FROM webhook_health WHERE id = 1 LIMIT 1",
    ).all<Pick<WebhookHealthRow, "id" | "consecutive_failures" | "last_patrol_at" | "updated_at">>(),
  ]);

  rowsRead +=
    readRowsCount(openJobsRes) +
    readRowsCount(recentDoneRes) +
    readRowsCount(membersRes) +
    readRowsCount(patrolRes) +
    readRowsCount(healthRes);

  const openJobs = openJobsRes.results ?? [];
  const recentDoneJobs = recentDoneRes.results ?? [];
  const healthRow = healthRes.results?.[0] ?? null;

  const memberDisplayMap = new Map<string, string>();
  for (const m of membersRes.results ?? []) {
    memberDisplayMap.set(m.id, m.display_name || m.id);
  }

  const mergedAlerts = mergeActivePatrolAlerts(patrolRes.results ?? []);
  const openJobById = new Map<string, PublicJobRow>();
  for (const job of openJobs) {
    openJobById.set(job.id, job);
  }

  const ownerTargetSet = new Set(spaceConfig.ownerTargets);
  const waitingOnOwner: SpaceCardSummary[] = [];
  const waitingOnOwnerIds = new Set<string>();
  const ownerProjects = new Set<string>();

  for (const job of openJobs) {
    // Shelved jobs are excluded from waiting_on_owner ("等你")
    if (job.shelved_at) continue;
    const toLower = job.to_member?.trim().toLowerCase() ?? "";
    const waitLower = job.block_waiting_on?.trim().toLowerCase() ?? "";
    if (
      (toLower && ownerTargetSet.has(toLower)) ||
      (waitLower && ownerTargetSet.has(waitLower))
    ) {
      const card = toCardSummary(
        job,
        memberDisplayMap,
        mergedAlerts.byJob.get(job.id) ?? null,
        now,
        patrolConfig.queueHeldMinutes,
      );
      waitingOnOwner.push(card);
      waitingOnOwnerIds.add(job.id);
      ownerProjects.add(card.project);
    }
  }

  waitingOnOwner.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority === "urgent" ? -1 : 1;
    return a.updated_at.localeCompare(b.updated_at);
  });

  // Waiting on call: on-demand members (excluding jobs in waiting_on_owner, quiet types, and waiting-on-prereq)
  const waitingOnCall: SpaceWaitingOnCallGroup[] = [];
  for (const memberId of spaceConfig.onDemandMembers) {
    const items: SpaceCardSummary[] = [];
    for (const job of openJobs) {
      if (job.shelved_at) continue;
      if (waitingOnOwnerIds.has(job.id)) continue;
      if (isQuietNonAlertType(job.type)) continue;
      if (isWaitingOnPrereqJob(job, patrolConfig.approvalTargets, spaceConfig.ownerTargets)) continue;
      const toLower = job.to_member?.trim().toLowerCase() ?? "";
      const claimedLower = job.claimed_by?.trim().toLowerCase() ?? "";
      const waitLower = job.block_waiting_on?.trim().toLowerCase() ?? "";
      const leaseExpired =
        job.status === "in_progress" &&
        (!job.lease_expires_at || job.lease_expires_at < now);

      const matches =
        (toLower === memberId && (job.status === "queued" || job.status === "acknowledged")) ||
        (claimedLower === memberId && leaseExpired) ||
        (job.status === "blocked" && waitLower === memberId);

      if (matches) {
        items.push(
          toCardSummary(
            job,
            memberDisplayMap,
            mergedAlerts.byJob.get(job.id) ?? null,
            now,
            patrolConfig.queueHeldMinutes,
            patrolConfig.approvalTargets,
            spaceConfig.ownerTargets,
          ),
        );
      }
    }

    if (items.length > 0) {
      items.sort((a, b) => b.waiting_hours - a.waiting_hours);
      const oldest = items[0]?.waiting_hours ?? 0;
      waitingOnCall.push({
        member: memberId,
        display_name: memberDisplayMap.get(memberId) ?? memberId,
        count: items.length,
        oldest_waiting_hours: oldest,
        items,
      });
    }
  }
  waitingOnCall.sort((a, b) => b.oldest_waiting_hours - a.oldest_waiting_hours);

  // Today: done today + due today (root & reply open jobs)
  const todayDone: SpaceCardSummary[] = [];
  for (const job of recentDoneJobs) {
    const ts = job.closed_at ?? job.updated_at;
    if (formatLocalDate(ts, timeZone) === today) {
      todayDone.push(
        toCardSummary(job, memberDisplayMap, null, now, patrolConfig.queueHeldMinutes),
      );
    }
  }

  const todayDue: SpaceCardSummary[] = [];
  for (const job of openJobs) {
    if (job.eta && formatLocalDate(job.eta, timeZone) === today) {
      todayDue.push(
        toCardSummary(
          job,
          memberDisplayMap,
          mergedAlerts.byJob.get(job.id) ?? null,
          now,
          patrolConfig.queueHeldMinutes,
        ),
      );
    }
  }

  // Project snapshots: scoped to active projects & their current named milestone
  // Uses covering index idx_jobs_root_project_milestone_agg with exact (reply_to, project, milestone)
  // so 600+ historical done jobs in past milestones are never scanned during now.json!
  const activeProjectOpenRoots = new Map<string, PublicJobRow[]>();
  const activeProjectTodayDoneRoots = new Map<string, PublicJobRow[]>();

  for (const job of openJobs) {
    if (job.reply_to !== null) continue;
    const pName = job.project?.trim() || UNCLASSIFIED_PROJECT;
    const list = activeProjectOpenRoots.get(pName) ?? [];
    list.push(job);
    activeProjectOpenRoots.set(pName, list);
  }
  for (const job of recentDoneJobs) {
    if (job.reply_to !== null) continue;
    const ts = job.closed_at ?? job.updated_at;
    if (formatLocalDate(ts, timeZone) !== today) continue;
    const pName = job.project?.trim() || UNCLASSIFIED_PROJECT;
    const list = activeProjectTodayDoneRoots.get(pName) ?? [];
    list.push(job);
    activeProjectTodayDoneRoots.set(pName, list);
  }

  const activeProjectNames = new Set<string>([
    ...activeProjectOpenRoots.keys(),
    ...activeProjectTodayDoneRoots.keys(),
  ]);

  interface ActiveMilestoneTarget {
    projectDisplay: string;
    rawProject: string;
    rawMilestone: string;
  }

  const milestoneQueries: ActiveMilestoneTarget[] = [];
  const projectSelectedMilestone = new Map<string, string | null>();

  for (const projectName of activeProjectNames) {
    const openRoots = activeProjectOpenRoots.get(projectName) ?? [];
    const doneRoots = activeProjectTodayDoneRoots.get(projectName) ?? [];

    // Prefer named milestone with in_progress/blocked open root jobs, else earliest-ETA named milestone
    const namedOpen = openRoots.filter((j) => j.milestone && j.milestone.trim().length > 0);
    let chosenJob: PublicJobRow | undefined =
      namedOpen.find(
        (j) => j.status === "in_progress" || j.status === "blocked" || j.status === "acknowledged",
      ) ??
      [...namedOpen].sort((a, b) => (a.eta ?? "9999").localeCompare(b.eta ?? "9999"))[0] ??
      doneRoots.find((j) => j.milestone && j.milestone.trim().length > 0);

    if (chosenJob && chosenJob.project && chosenJob.milestone) {
      projectSelectedMilestone.set(projectName, chosenJob.milestone.trim());
      milestoneQueries.push({
        projectDisplay: projectName,
        rawProject: chosenJob.project,
        rawMilestone: chosenJob.milestone,
      });
    } else {
      projectSelectedMilestone.set(projectName, null);
    }
  }

  const milestoneProgressMap = new Map<
    string,
    { done: number; total: number; maxTargetDate: string | null }
  >();

  if (milestoneQueries.length > 0) {
    const stmts = milestoneQueries.map((q) =>
      env.DB.prepare(
        `SELECT status, COUNT(*) AS cnt, MAX(COALESCE(eta, closed_at, updated_at)) AS max_target_iso
         FROM jobs
         WHERE reply_to IS NULL AND project = ? AND milestone = ?
         GROUP BY status`,
      ).bind(q.rawProject, q.rawMilestone),
    );
    const batchResults = await env.DB.batch<MilestoneStatusCountRow>(stmts);
    for (let i = 0; i < milestoneQueries.length; i++) {
      const target = milestoneQueries[i]!;
      const res = batchResults[i];
      rowsRead += readRowsCount(res);
      let done = 0;
      let total = 0;
      let maxTargetDate: string | null = null;
      for (const row of res?.results ?? []) {
        const cnt = Number(row.cnt) || 0;
        total += cnt;
        if (row.status === "done") done += cnt;
        if (row.max_target_iso) {
          const d = formatLocalDate(row.max_target_iso, timeZone);
          if (!maxTargetDate || d > maxTargetDate) maxTargetDate = d;
        }
      }
      milestoneProgressMap.set(target.projectDisplay, { done, total, maxTargetDate });
    }
  }

  const projects: SpaceProjectSnapshot[] = [];
  for (const projectName of [...activeProjectNames].sort()) {
    const openRoots = activeProjectOpenRoots.get(projectName) ?? [];
    const doneRoots = activeProjectTodayDoneRoots.get(projectName) ?? [];
    const currentMilestone = projectSelectedMilestone.get(projectName) ?? null;
    const agg = milestoneProgressMap.get(projectName);

    const progress = agg
      ? { done: agg.done, total: agg.total }
      : { done: doneRoots.length, total: openRoots.length + doneRoots.length };

    const openEtaDates = openRoots
      .filter((j) => j.eta !== null)
      .map((j) => formatLocalDate(j.eta!, timeZone))
      .sort();
    const nextDeliveryDate = openEtaDates[0] ?? agg?.maxTargetDate ?? null;

    projects.push({
      name: projectName,
      current_milestone: currentMilestone,
      progress,
      next_delivery_date: nextDeliveryDate,
      has_waiting_on_owner: ownerProjects.has(projectName),
    });
  }

  const shelvedIds = new Set<string>();
  const waitingPrereqIds = new Set<string>();
  for (const job of openJobs) {
    if (job.shelved_at) {
      shelvedIds.add(job.id);
      continue;
    }
    if (isWaitingOnPrereqJob(job, patrolConfig.approvalTargets, spaceConfig.ownerTargets)) {
      waitingPrereqIds.add(job.id);
    }
  }

  const enrichedJobAlerts: SpaceJobAlert[] = mergedAlerts.jobs
    .filter((alert) => {
      const openJob = openJobById.get(alert.job_id);
      if (!openJob) return true;
      if (shelvedIds.has(openJob.id)) return false;
      if (isQuietNonAlertType(openJob.type)) return false;
      if (waitingPrereqIds.has(openJob.id)) return false;
      return true;
    })
    .map((alert) => {
      const openJob = openJobById.get(alert.job_id);
      return {
        ...alert,
        ...(openJob
          ? {
              title: openJob.title,
              project: openJob.project?.trim() || UNCLASSIFIED_PROJECT,
            }
          : {}),
      };
    });

  const data: SpaceNowResponse = {
    contract_version: "space-v1",
    generated_at: now,
    timezone: timeZone,
    today,
    waiting_on_owner: waitingOnOwner,
    waiting_on_call: waitingOnCall,
    alerts: {
      jobs: enrichedJobAlerts,
      system: mergedAlerts.system,
    },
    shelved_count: shelvedIds.size,
    waiting_prereq_count: waitingPrereqIds.size,
    projects,
    today_summary: {
      done: todayDone,
      due: todayDue,
    },
    system: {
      last_patrol_at: healthRow?.last_patrol_at ?? null,
      webhook_ok: !healthRow || healthRow.consecutive_failures === 0,
      auto_mode: env.AUTO_MODE?.trim().toLowerCase() === "on" ? "on" : "off",
    },
  };

  return { data, rowsRead };
}

export async function buildSpaceMembers(
  env: Env,
  now: string = nowIso(),
): Promise<SpaceMembersResponse> {
  const patrolConfig = parsePatrolConfig(env);
  const spaceConfig = parseSpaceConfig(env);
  const sevenDaysAgoIso = new Date(Date.parse(now) - 7 * 86_400_000).toISOString();

  const [membersRes, claimedOpenRes, done7dRes] = await Promise.all([
    env.DB.prepare("SELECT id, display_name, roles, status FROM members ORDER BY id ASC").all<
      MemberPublicRow
    >(),
    env.DB.prepare(
      `SELECT id, title, project, status, claimed_by, lease_expires_at
       FROM jobs
       WHERE status IN ('in_progress', 'blocked') AND claimed_by IS NOT NULL
       ORDER BY updated_at DESC`,
    ).all<
      Pick<PublicJobRow, "id" | "title" | "project" | "status" | "claimed_by" | "lease_expires_at">
    >(),
    env.DB.prepare(
      `SELECT COALESCE(closed_by, claimed_by, to_member) AS member_id, COUNT(*) AS cnt
       FROM jobs
       WHERE status = 'done' AND closed_at >= ? AND type = 'task'
       GROUP BY member_id`,
    )
      .bind(sevenDaysAgoIso)
      .all<Done7dRow>(),
  ]);

  // Server-side exclusion of pure viewer-only accounts from /api/space/members.json
  const memberRows = (membersRes.results ?? []).filter((m) => {
    const roles = safeJsonParseStringArray(m.roles).map((r) => r.toLowerCase());
    return !(roles.length > 0 && roles.every((r) => r === "viewer"));
  });

  // Per-member last_active_at using idx_audit_events_actor_at (1 index row per member)
  const lastActiveMap = new Map<string, string | null>();
  if (memberRows.length > 0) {
    const stmts = memberRows.map((m) =>
      env.DB.prepare(
        "SELECT actor, at FROM audit_events WHERE actor = ? ORDER BY at DESC LIMIT 1",
      ).bind(m.id),
    );
    const batchRes = await env.DB.batch<LastActiveRow>(stmts);
    for (let i = 0; i < memberRows.length; i++) {
      const m = memberRows[i]!;
      const row = batchRes[i]?.results?.[0];
      lastActiveMap.set(m.id, row?.at ?? null);
    }
  }

  const claimsByMember = new Map<string, SpaceMemberClaim[]>();
  for (const job of claimedOpenRes.results ?? []) {
    if (!job.claimed_by) continue;
    const list = claimsByMember.get(job.claimed_by) ?? [];
    list.push({
      job_id: job.id,
      title: job.title,
      project: job.project?.trim() || UNCLASSIFIED_PROJECT,
      status: job.status,
      lease_expires_at: job.lease_expires_at,
      lease_state: computeLeaseState(job.lease_expires_at, now, spaceConfig.leaseExpiringMinutes),
    });
    claimsByMember.set(job.claimed_by, list);
  }

  const done7dMap = new Map<string, number>();
  for (const row of done7dRes.results ?? []) {
    if (row.member_id) {
      done7dMap.set(row.member_id, Number(row.cnt) || 0);
    }
  }

  const members: SpaceMemberItem[] = memberRows.map((m) => ({
    id: m.id,
    display_name: m.display_name || m.id,
    roles: safeJsonParseStringArray(m.roles),
    status: m.status,
    current_claims: claimsByMember.get(m.id) ?? [],
    done_7d: done7dMap.get(m.id) ?? 0,
    last_active_at: lastActiveMap.get(m.id) ?? null,
  }));

  return {
    contract_version: "space-v1",
    generated_at: now,
    timezone: patrolConfig.timeZone,
    members,
  };
}

export async function buildSpaceTaskDetail(
  env: Env,
  jobId: string,
  now: string = nowIso(),
): Promise<SpaceTaskDetailResponse> {
  const cleanId = jobId.trim();
  if (!cleanId || !/^[a-zA-Z0-9_-]{1,64}$/.test(cleanId)) {
    throw new HubError("INVALID_INPUT", "Invalid task id", 400);
  }

  const patrolConfig = parsePatrolConfig(env);
  const spaceConfig = parseSpaceConfig(env);

  const jobRow = await env.DB.prepare(
    `SELECT ${PUBLIC_JOB_COLUMNS} FROM jobs WHERE id = ? LIMIT 1`,
  )
    .bind(cleanId)
    .first<PublicJobRow>();

  if (!jobRow) {
    throw new HubError("NOT_FOUND", `Task '${cleanId}' not found`, 404);
  }

  const [membersRes, patrolRes, threadRes, jobEventsRes, auditRes, etaRes] = await Promise.all([
    env.DB.prepare("SELECT id, display_name FROM members").all<{
      id: string;
      display_name: string;
    }>(),
    env.DB.prepare(
      `SELECT entity_key, category, state, priority, summary, notified_at, first_detected_at, last_seen_at, resolved_at
       FROM patrol_state
       WHERE state = 'active' AND entity_key = ?`,
    )
      .bind(cleanId)
      .all<PatrolStateRow>(),
    env.DB.prepare(
      `WITH RECURSIVE
         ancestors(id, reply_to, depth) AS (
           SELECT id, reply_to, 0 FROM jobs WHERE id = ?
           UNION ALL
           SELECT j.id, j.reply_to, a.depth + 1
           FROM jobs j
           JOIN ancestors a ON j.id = a.reply_to
           WHERE a.reply_to IS NOT NULL AND a.depth < 20
         ),
         root_node(id) AS (
           SELECT id FROM ancestors ORDER BY depth DESC LIMIT 1
         ),
         tree(id, reply_to, depth) AS (
           SELECT j.id, j.reply_to, 0
           FROM jobs j
           JOIN root_node r ON j.id = r.id
           UNION ALL
           SELECT c.id, c.reply_to, t.depth + 1
           FROM jobs c
           JOIN tree t ON c.reply_to = t.id
           WHERE t.depth < 20
         )
       SELECT DISTINCT
         j.id, j.reply_to, j.type, j.title, j.from_member, j.to_member, j.status, j.created_at, t.depth
       FROM tree t
       JOIN jobs j ON j.id = t.id
       ORDER BY j.created_at ASC, j.rowid ASC`,
    )
      .bind(cleanId)
      .all<ThreadSqlRow>(),
    env.DB.prepare(
      `SELECT id, actor, event_type, title, to_member, to_role, created_at
       FROM job_events
       WHERE job_id = ?
       ORDER BY created_at ASC, id ASC`,
    )
      .bind(cleanId)
      .all<SpacePublicJobEvent>(),
    env.DB.prepare(
      `SELECT actor, action, payload, at
       FROM audit_events
       WHERE job_id = ?
       ORDER BY at ASC, id ASC`,
    )
      .bind(cleanId)
      .all<AuditRow>(),
    env.DB.prepare(
      `SELECT eta, changed_at, changed_by
       FROM eta_history
       WHERE job_id = ?
       ORDER BY changed_at ASC, id ASC`,
    )
      .bind(cleanId)
      .all<SpacePublicEtaEntry>(),
  ]);

  const memberDisplayMap = new Map<string, string>();
  for (const m of membersRes.results ?? []) {
    memberDisplayMap.set(m.id, m.display_name || m.id);
  }

  const mergedAlerts = mergeActivePatrolAlerts(patrolRes.results ?? []);
  const jobAlert = mergedAlerts.byJob.get(cleanId) ?? null;
  const summary = toCardSummary(
    jobRow,
    memberDisplayMap,
    jobAlert,
    now,
    patrolConfig.queueHeldMinutes,
    patrolConfig.approvalTargets,
    spaceConfig.ownerTargets,
  );
  const steps = jobRow.steps ? safeJsonParseStringArray(jobRow.steps) : [];

  const task: SpaceTaskDetail = {
    ...summary,
    to_role: jobRow.to_role,
    claimed_at: jobRow.claimed_at,
    lease_expires_at: jobRow.lease_expires_at,
    steps,
    merged_into: jobRow.merged_into ?? null,
    closed_at: jobRow.closed_at,
    closed_by: jobRow.closed_by,
    closed_via: jobRow.closed_via,
    created_at: jobRow.created_at,
    alerts: jobAlert,
  };

  const thread: SpaceThreadNode[] = (threadRes.results ?? []).map((row) => ({
    job_id: row.id,
    reply_to: row.reply_to,
    type: row.type,
    title: row.title,
    from_member: row.from_member,
    to_member: row.to_member,
    status: row.status,
    created_at: row.created_at,
    depth: row.depth,
  }));

  const jobEvents: SpacePublicJobEvent[] = (jobEventsRes.results ?? []).map((row) => ({
    id: row.id,
    actor: row.actor,
    event_type: row.event_type,
    title: row.title,
    to_member: row.to_member,
    to_role: row.to_role,
    created_at: row.created_at,
  }));

  const events: BoardTimelineEvent[] = (auditRes.results ?? []).map((row) => ({
    action: row.action,
    actor: row.actor,
    at: row.at,
    payload: projectPublicAuditPayload(row.payload),
  }));

  const etaHistory: SpacePublicEtaEntry[] = (etaRes.results ?? []).map((row) => ({
    eta: row.eta,
    changed_at: row.changed_at,
    changed_by: row.changed_by,
  }));

  return {
    contract_version: "space-v1",
    generated_at: now,
    timezone: patrolConfig.timeZone,
    task,
    thread,
    job_events: jobEvents,
    events,
    eta_history: etaHistory,
  };
}

export async function buildMcpBoardSummary(
  env: Env,
  input: Record<string, unknown> = {},
  now: string = nowIso(),
): Promise<McpBoardSummaryResponse> {
  const projectFilter =
    typeof input.project === "string" && input.project.trim().length > 0
      ? input.project.trim()
      : null;

  const [{ data: spaceNow }, openJobsRes, membersRes] = await Promise.all([
    buildSpaceNowWithMeta(env, now),
    env.DB.prepare(
      `SELECT ${PUBLIC_JOB_COLUMNS} FROM jobs
       WHERE status NOT IN ('done', 'failed')
         AND reply_to IS NULL
       ORDER BY updated_at ASC`,
    ).all<PublicJobRow>(),
    env.DB.prepare("SELECT id, display_name FROM members").all<{
      id: string;
      display_name: string;
    }>(),
  ]);

  const memberDisplayMap = new Map<string, string>();
  for (const m of membersRes.results ?? []) {
    memberDisplayMap.set(m.id, m.display_name || m.id);
  }

  const alertByJob = new Map<string, string[]>();
  for (const alert of spaceNow.alerts.jobs) {
    alertByJob.set(alert.job_id, alert.categories);
  }

  const openByProject = new Map<string, McpBoardOpenTask[]>();
  for (const job of openJobsRes.results ?? []) {
    const proj = job.project?.trim() || UNCLASSIFIED_PROJECT;
    if (projectFilter && proj !== projectFilter) continue;
    const stalledDays = Math.round((hoursBetween(job.updated_at, now) / 24) * 10) / 10;
    const nextTurn = computeNextTurn(job, memberDisplayMap);
    const list = openByProject.get(proj) ?? [];
    list.push({
      job_id: job.id,
      title: job.title,
      status: job.status,
      priority: job.priority,
      assignee: job.claimed_by ?? job.to_member ?? job.to_role ?? "unassigned",
      next_actor: nextTurn.next_actor,
      next_actor_display: nextTurn.next_actor_display,
      next_action: nextTurn.next_action,
      waiting_on: job.block_waiting_on ?? job.to_member ?? job.to_role ?? null,
      block_reason: job.block_reason,
      stalled_days: stalledDays,
      shelved: Boolean(job.shelved_at),
      alerts: alertByJob.get(job.id) ?? [],
    });
    openByProject.set(proj, list);
  }

  const projectSnapMap = new Map<string, SpaceProjectSnapshot>();
  for (const p of spaceNow.projects) {
    projectSnapMap.set(p.name, p);
  }

  const projectNames = new Set<string>([...projectSnapMap.keys(), ...openByProject.keys()]);
  const projects: McpBoardProjectSummary[] = [];
  for (const name of [...projectNames].sort()) {
    if (projectFilter && name !== projectFilter) continue;
    const snap = projectSnapMap.get(name);
    const openTasks = openByProject.get(name) ?? [];
    projects.push({
      project: name,
      current_milestone: snap?.current_milestone ?? null,
      progress: snap?.progress ?? { done: 0, total: openTasks.length },
      next_delivery_date: snap?.next_delivery_date ?? null,
      has_waiting_on_owner: snap?.has_waiting_on_owner ?? false,
      open_count: openTasks.length,
      open_tasks: openTasks,
    });
  }

  return {
    generated_at: spaceNow.generated_at,
    timezone: spaceNow.timezone,
    today: spaceNow.today,
    waiting_on_owner_count: spaceNow.waiting_on_owner.length,
    alerts_count: spaceNow.alerts.jobs.length + spaceNow.alerts.system.length,
    shelved_count: spaceNow.shelved_count,
    system: spaceNow.system,
    duplicate_alerts: spaceNow.alerts.system.filter((a) => a.category === "duplicate_candidate"),
    projects,
  };
}
