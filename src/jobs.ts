import { buildAuditEventStatement, buildEtaHistoryStatement } from "./audit.ts";
import { computeNextTurn } from "./board.ts";
import { assertValidStatusTransition } from "./state-machine.ts";
import {
  HubError,
  JOB_EVENT_TYPES,
  JOB_PRIORITIES,
  JOB_STATUSES,
  JOB_TYPES,
  type Env,
  type EtaHistoryEntry,
  type JobEventRow,
  type JobEventView,
  type JobPriority,
  type JobRow,
  type JobStatus,
  type JobType,
  type JobView,
  type Member,
} from "./types.ts";
import {
  addMinutesIso,
  generateJobId,
  isMemberAddressed,
  nowIso,
  parseLeaseMinutes,
  safeJsonParseStringArray,
} from "./utils.ts";

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseOptionalString(value: unknown, fieldName: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new HubError("INVALID_INPUT", `'${fieldName}' must be a string`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseStringArray(value: unknown, fieldName: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new HubError("INVALID_INPUT", `'${fieldName}' must be an array of strings`);
  }
  return value;
}

function parseEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
  fieldName: string,
): T {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new HubError(
      "INVALID_INPUT",
      `'${fieldName}' must be one of: ${allowed.join(", ")}`,
    );
  }
  return value as T;
}

function isActiveLease(
  job: Pick<JobRow, "status" | "claimed_by" | "lease_expires_at">,
  now: string,
): boolean {
  return (
    (job.status === "in_progress" || job.status === "blocked") &&
    job.claimed_by !== null &&
    job.claimed_by !== "" &&
    job.lease_expires_at !== null &&
    job.lease_expires_at > now
  );
}

function assertLeaseHolder(
  job: Pick<JobRow, "id" | "status" | "claimed_by" | "lease_expires_at">,
  actor: Member,
  now: string,
): void {
  if (isActiveLease(job, now) && job.claimed_by !== actor.id) {
    throw new HubError(
      "CLAIM_CONFLICT",
      `Job '${job.id}' is currently claimed by '${job.claimed_by}' until ${job.lease_expires_at}`,
      409,
      {
        job_id: job.id,
        claimed_by: job.claimed_by,
        lease_expires_at: job.lease_expires_at,
      },
    );
  }
}

export function parseAutoOkInput(raw: unknown): 0 | 1 {
  if (typeof raw === "boolean") return raw ? 1 : 0;
  if (raw === 0 || raw === 1) return raw;
  throw new HubError("INVALID_INPUT", "'auto_ok' must be a boolean or 0/1");
}

export function canMemberSetAutoOk(actor: Pick<Member, "id" | "roles">, env: Env): boolean {
  const explicitMembersRaw = env.AUTO_OK_MEMBERS?.trim() ?? "";
  if (explicitMembersRaw.length === 0) {
    // Fail-closed: if AUTO_OK_MEMBERS is unset or empty, nobody may set auto_ok
    return false;
  }
  const allowedMembers = explicitMembersRaw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return allowedMembers.includes(actor.id);
}

export function canMemberShelve(actor: Pick<Member, "id" | "roles">, env: Env): boolean {
  const raw = env.SHELVE_ALLOWED_MEMBERS?.trim() ?? "";
  if (raw.length === 0) {
    // Fail-closed: if SHELVE_ALLOWED_MEMBERS is unset or empty, nobody may shelve/unshelve
    return false;
  }
  const allowedMembers = raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return allowedMembers.includes(actor.id);
}

export function isAutoModeEnabled(env: Env): boolean {
  return env.AUTO_MODE?.trim().toLowerCase() === "on";
}

export function parseAutoDailyLimit(raw?: string): number {
  if (raw === undefined || raw.trim() === "") return 5;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return 5;
  return parsed;
}

export function parseMaxInProgressPerMember(raw?: string): number {
  if (raw === undefined || raw.trim() === "") return 2;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return 2;
  return parsed;
}

export function parseClaimVia(raw: unknown): "manual" | "auto" {
  if (raw === undefined || raw === null) return "manual";
  if (raw === "manual" || raw === "auto") return raw;
  throw new HubError("INVALID_INPUT", "'via' must be 'manual' or 'auto'");
}

export function utcDayStartIso(isoTimestamp: string): string {
  return `${isoTimestamp.slice(0, 10)}T00:00:00.000Z`;
}

export function formatJobRow(
  row: JobRow,
  etaHistory?: EtaHistoryEntry[],
  events?: JobEventView[],
): JobView {
  const view: JobView = {
    job_id: row.id,
    title: row.title,
    details: row.details,
    links: safeJsonParseStringArray(row.links),
    status: row.status,
    project: row.project,
    milestone: row.milestone,
    from_member: row.from_member,
    to_member: row.to_member,
    to_role: row.to_role,
    type: row.type,
    reply_to: row.reply_to,
    priority: row.priority,
    auto_ok: row.auto_ok ? 1 : 0,
    steps: row.steps !== null ? safeJsonParseStringArray(row.steps) : null,
    current_step: row.current_step,
    eta: row.eta,
    acceptance_criteria: row.acceptance_criteria ?? null,
    merged_into: row.merged_into ?? null,
    delivered_by: row.delivered_by ?? null,
    claimed_by: row.claimed_by,
    claimed_at: row.claimed_at,
    lease_expires_at: row.lease_expires_at,
    block_reason: row.block_reason,
    block_waiting_on: row.block_waiting_on,
    shelved_at: row.shelved_at ?? null,
    shelved_reason: row.shelved_reason ?? null,
    result_text: row.result_text,
    result_links: row.result_links !== null ? safeJsonParseStringArray(row.result_links) : null,
    result_revisions: row.result_revisions,
    closed_at: row.closed_at,
    closed_by: row.closed_by,
    closed_via: row.closed_via,
    close_note: row.close_note,
    error: row.error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (etaHistory !== undefined) {
    view.eta_history = etaHistory;
  }
  if (events !== undefined) {
    view.events = events;
  }
  return view;
}

function safeParseMetaObject(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore
  }
  return {};
}

async function getJobEvents(db: D1Database, jobId: string): Promise<JobEventView[]> {
  const res = await db
    .prepare(
      `SELECT id, job_id, actor, event_type, title, content, links, to_member, to_role, meta, created_at
       FROM job_events
       WHERE job_id = ?
       ORDER BY created_at ASC, id ASC`,
    )
    .bind(jobId)
    .all<JobEventRow>();
  return (res.results ?? []).map((row) => ({
    id: row.id,
    job_id: row.job_id,
    actor: row.actor,
    event_type: row.event_type,
    title: row.title,
    content: row.content,
    links: safeJsonParseStringArray(row.links),
    to_member: row.to_member,
    to_role: row.to_role,
    meta: safeParseMetaObject(row.meta),
    created_at: row.created_at,
  }));
}

function buildJobEventStatement(
  db: D1Database,
  params: {
    jobId: string;
    actor: string;
    eventType: string;
    title?: string | null;
    content: string;
    links?: string[];
    toMember?: string | null;
    toRole?: string | null;
    meta?: Record<string, unknown>;
    createdAt: string;
  },
  onlyIfPreviousChanged = false,
): D1PreparedStatement {
  const linksJson = JSON.stringify(params.links ?? []);
  const metaJson = JSON.stringify(params.meta ?? {});
  if (onlyIfPreviousChanged) {
    return db
      .prepare(
        `INSERT INTO job_events (job_id, actor, event_type, title, content, links, to_member, to_role, meta, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE changes() > 0`,
      )
      .bind(
        params.jobId,
        params.actor,
        params.eventType,
        params.title ?? null,
        params.content,
        linksJson,
        params.toMember ?? null,
        params.toRole ?? null,
        metaJson,
        params.createdAt,
      );
  }
  return db
    .prepare(
      `INSERT INTO job_events (job_id, actor, event_type, title, content, links, to_member, to_role, meta, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      params.jobId,
      params.actor,
      params.eventType,
      params.title ?? null,
      params.content,
      linksJson,
      params.toMember ?? null,
      params.toRole ?? null,
      metaJson,
      params.createdAt,
    );
}

async function getJobRowOrThrow(db: D1Database, jobId: string): Promise<JobRow> {
  if (!isNonEmptyString(jobId)) {
    throw new HubError("INVALID_INPUT", "'job_id' is required");
  }
  const row = await db
    .prepare("SELECT * FROM jobs WHERE id = ? LIMIT 1")
    .bind(jobId.trim())
    .first<JobRow>();
  if (!row) {
    throw new HubError("NOT_FOUND", `Job '${jobId}' not found`, 404);
  }
  return row;
}

async function getEtaHistory(db: D1Database, jobId: string): Promise<EtaHistoryEntry[]> {
  const res = await db
    .prepare(
      `SELECT eta, reason, changed_at, changed_by
       FROM eta_history
       WHERE job_id = ?
       ORDER BY changed_at ASC, id ASC`,
    )
    .bind(jobId)
    .all<EtaHistoryEntry>();
  return res.results ?? [];
}

export async function submitTask(
  db: D1Database,
  env: Env,
  actor: Member,
  input: Record<string, unknown>,
): Promise<JobView> {
  if (!isNonEmptyString(input.title)) {
    throw new HubError("INVALID_INPUT", "'title' is required and must be non-empty");
  }
  if (!isNonEmptyString(input.details)) {
    throw new HubError("INVALID_INPUT", "'details' is required and must be non-empty");
  }

  let autoOk: 0 | 1 = 0;
  if (input.auto_ok !== undefined && input.auto_ok !== null) {
    if (!canMemberSetAutoOk(actor, env)) {
      throw new HubError(
        "FORBIDDEN",
        `Member '${actor.id}' is not permitted to set 'auto_ok'`,
        403,
      );
    }
    autoOk = parseAutoOkInput(input.auto_ok);
  }

  const title = input.title.trim();
  const details = input.details;
  const type: JobType = parseEnum(input.type, JOB_TYPES, "task", "type");
  const priority: JobPriority = parseEnum(input.priority, JOB_PRIORITIES, "normal", "priority");
  const links = parseStringArray(input.links, "links");
  let project = parseOptionalString(input.project, "project");
  let milestone = parseOptionalString(input.milestone, "milestone");
  const toMember = parseOptionalString(input.to_member, "to_member");
  const toRole = parseOptionalString(input.to_role, "to_role");
  const replyTo = parseOptionalString(input.reply_to, "reply_to");
  const eta = parseOptionalString(input.eta, "eta");
  const acceptanceCriteria = parseOptionalString(
    input.acceptance_criteria,
    "acceptance_criteria",
  );

  let stepsJson: string | null = null;
  if (input.steps !== undefined && input.steps !== null) {
    const steps = parseStringArray(input.steps, "steps");
    if (steps.some((s) => s.trim().length === 0)) {
      throw new HubError("INVALID_INPUT", "'steps' entries must be non-empty strings");
    }
    if (steps.length > 0) {
      stepsJson = JSON.stringify(steps);
    }
  }
  if (type === "task" && stepsJson === null) {
    throw new HubError("INVALID_INPUT", "'steps' is required and must be non-empty when type is 'task'");
  }

  let currentStep = 0;
  if (input.current_step !== undefined && input.current_step !== null) {
    if (
      typeof input.current_step !== "number" ||
      !Number.isInteger(input.current_step) ||
      input.current_step < 0
    ) {
      throw new HubError("INVALID_INPUT", "'current_step' must be a non-negative integer");
    }
    currentStep = input.current_step;
  }

  const now = nowIso();
  let parentJob: JobRow | null = null;
  let parentOpen = false;
  let canCloseParent = false;
  let parentHeldByOther = false;

  if (replyTo !== null) {
    parentJob = await getJobRowOrThrow(db, replyTo);
    if (project === null) project = parentJob.project;
    if (milestone === null) milestone = parentJob.milestone;
    parentOpen = parentJob.status !== "done" && parentJob.status !== "failed";
    if (parentOpen) {
      canCloseParent =
        isMemberAddressed(parentJob, actor) ||
        parentJob.claimed_by === actor.id ||
        parentJob.from_member === actor.id;
      parentHeldByOther =
        parentJob.from_member !== actor.id &&
        isActiveLease(parentJob, now) &&
        parentJob.claimed_by !== actor.id;
    }
  }

  const jobId = generateJobId();

  // from_member is always stamped by the server from the authenticated token
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO jobs (
          id, title, details, links, status, project, milestone,
          from_member, to_member, to_role, type, reply_to, priority, auto_ok,
          steps, current_step, eta, acceptance_criteria, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        jobId,
        title,
        details,
        JSON.stringify(links),
        project,
        milestone,
        actor.id,
        toMember,
        toRole,
        type,
        replyTo,
        priority,
        autoOk,
        stepsJson,
        currentStep,
        eta,
        acceptanceCriteria,
        now,
        now,
      ),
    buildAuditEventStatement(db, {
      jobId,
      actor: actor.id,
      action: "submit",
      payload: {
        type,
        priority,
        auto_ok: autoOk,
        project,
        milestone,
        to_member: toMember,
        to_role: toRole,
        reply_to: replyTo,
      },
      at: now,
    }),
  ];

  const attemptedAutoClose = parentJob !== null && parentOpen && canCloseParent && !parentHeldByOther;

  if (parentJob !== null && parentOpen) {
    if (!canCloseParent) {
      statements.push(
        buildAuditEventStatement(db, {
          jobId: parentJob.id,
          actor: actor.id,
          action: "reply_close_skipped",
          payload: {
            reply_job_id: jobId,
            reason: "reply_without_close_permission",
          },
          at: now,
        }),
      );
    } else if (parentHeldByOther) {
      // Reply is communication and must not be lost; keep parent open and record skip reason
      statements.push(
        buildAuditEventStatement(db, {
          jobId: parentJob.id,
          actor: actor.id,
          action: "reply_close_skipped",
          payload: {
            reply_job_id: jobId,
            reason: "lease_held_by_other",
            claimed_by: parentJob.claimed_by,
            lease_expires_at: parentJob.lease_expires_at,
          },
          at: now,
        }),
      );
    } else {
      statements.push(
        db
          .prepare(
            `UPDATE jobs
             SET status = 'done',
                 closed_at = ?,
                 closed_by = ?,
                 closed_via = ?,
                 updated_at = ?
             WHERE id = ?
               AND status NOT IN ('done', 'failed')
               AND NOT (
                 status IN ('in_progress', 'blocked')
                 AND claimed_by IS NOT NULL
                 AND claimed_by != ''
                 AND claimed_by != ?
                 AND lease_expires_at IS NOT NULL
                 AND lease_expires_at > ?
               )`,
          )
          .bind(now, actor.id, jobId, now, parentJob.id, actor.id, now),
        buildAuditEventStatement(
          db,
          {
            jobId: parentJob.id,
            actor: actor.id,
            action: "close",
            payload: {
              closed_via: jobId,
              reason: "auto_close_on_reply",
            },
            at: now,
          },
          true,
        ),
      );
    }
  }

  const batchRes = await db.batch(statements);

  if (attemptedAutoClose && parentJob !== null && (batchRes[2]?.meta.changes ?? 0) === 0) {
    const latestParent = await getJobRowOrThrow(db, parentJob.id);
    if (isActiveLease(latestParent, now) && latestParent.claimed_by !== actor.id) {
      await buildAuditEventStatement(db, {
        jobId: parentJob.id,
        actor: actor.id,
        action: "reply_close_skipped",
        payload: {
          reply_job_id: jobId,
          reason: "lease_held_by_other",
          claimed_by: latestParent.claimed_by,
          lease_expires_at: latestParent.lease_expires_at,
        },
        at: now,
      }).run();
    }
  }

  const created = await getJobRowOrThrow(db, jobId);
  return formatJobRow(created);
}

function isJobParticipant(
  job: Pick<JobRow, "from_member" | "to_member" | "to_role" | "claimed_by">,
  actor: Pick<Member, "id" | "roles">,
): boolean {
  return (
    job.from_member === actor.id ||
    isMemberAddressed(job, actor) ||
    job.claimed_by === actor.id
  );
}

function getEstablishedTicketMembers(
  job: Pick<JobRow, "from_member" | "to_member" | "claimed_by" | "delivered_by">,
): Set<string> {
  const allowed = new Set<string>([job.from_member]);
  if (job.to_member) allowed.add(job.to_member);
  if (job.claimed_by) allowed.add(job.claimed_by);
  if (job.delivered_by) allowed.add(job.delivered_by);
  return allowed;
}

export async function replyTask(
  db: D1Database,
  _env: Env,
  actor: Member,
  input: Record<string, unknown>,
): Promise<JobView> {
  if (!isNonEmptyString(input.job_id)) {
    throw new HubError("INVALID_INPUT", "'job_id' is required");
  }
  if (!isNonEmptyString(input.details)) {
    throw new HubError("INVALID_INPUT", "'details' is required and must be non-empty");
  }

  const target = await getJobRowOrThrow(db, input.job_id);
  if (target.status === "done" || target.status === "failed") {
    throw new HubError(
      "INVALID_STATE",
      `Cannot reply to closed job '${target.id}' (status: '${target.status}'); call reopen_task first`,
      409,
    );
  }

  const title = parseOptionalString(input.title, "title");
  const details = input.details;
  const links = parseStringArray(input.links, "links");
  const toMember = parseOptionalString(input.to_member, "to_member");
  const toRole = parseOptionalString(input.to_role, "to_role");
  const rawEventType =
    input.event_type !== undefined && input.event_type !== null
      ? input.event_type
      : input.type !== undefined && input.type !== null
        ? input.type
        : "reply";
  const eventType = parseEnum(rawEventType, JOB_EVENT_TYPES, "reply", "event_type");

  const participant = isJobParticipant(target, actor);
  const wantsRouting = toMember !== null || toRole !== null || eventType === "delivery";
  if (!participant && wantsRouting) {
    throw new HubError(
      "FORBIDDEN",
      `Only the submitter, current recipient, or lease holder may route or deliver job '${target.id}'`,
      403,
    );
  }

  if (toMember !== null) {
    const allowedMembers = getEstablishedTicketMembers(target);
    if (!allowedMembers.has(toMember)) {
      throw new HubError(
        "FORBIDDEN",
        `reply_task may only route to established participants of job '${target.id}'`,
        403,
        { job_id: target.id, requested_to_member: toMember, allowed_members: [...allowedMembers] },
      );
    }
  }

  const now = nowIso();

  // Single-ticket flow (一事一单): append event to original job instead of spawning a new job row.
  // Delivery routes back to from_member and releases claimed_by/lease (entering pending acceptance)
  // so the developer's WIP slot is freed immediately.
  let nextToMember = target.to_member;
  let nextToRole = target.to_role;
  let nextStatus: JobStatus = target.status;
  let nextClaimedBy = target.claimed_by;
  let nextClaimedAt = target.claimed_at;
  let nextLeaseExpiresAt = target.lease_expires_at;
  let nextBlockReason = target.block_reason;
  let nextBlockWaitingOn = target.block_waiting_on;
  let nextDeliveredBy = target.delivered_by ?? null;
  let routed = false;

  if (participant && (toMember !== null || toRole !== null)) {
    nextToMember = toMember;
    nextToRole = toRole;
    routed = true;
    if (eventType === "delivery") {
      nextDeliveredBy = actor.id;
      if (nextStatus === "in_progress" || nextStatus === "blocked") {
        assertValidStatusTransition(target.id, target.status, "queued", "delivery");
        nextStatus = "queued";
      }
      nextClaimedBy = null;
      nextClaimedAt = null;
      nextLeaseExpiresAt = null;
      nextBlockReason = null;
      nextBlockWaitingOn = null;
    } else if (nextClaimedBy !== null && (nextToMember === null || nextToMember !== nextClaimedBy)) {
      if (nextStatus === "in_progress") {
        assertValidStatusTransition(target.id, target.status, "queued", "reply_route");
        nextStatus = "queued";
      }
      nextClaimedBy = null;
      nextClaimedAt = null;
      nextLeaseExpiresAt = null;
    }
  } else if (participant && eventType === "delivery") {
    nextDeliveredBy = actor.id;
    if (target.from_member !== actor.id) {
      nextToMember = target.from_member;
      nextToRole = null;
      routed = true;
    }
    if (nextStatus === "in_progress" || nextStatus === "blocked") {
      assertValidStatusTransition(target.id, target.status, "queued", "delivery");
      nextStatus = "queued";
    }
    nextClaimedBy = null;
    nextClaimedAt = null;
    nextLeaseExpiresAt = null;
    nextBlockReason = null;
    nextBlockWaitingOn = null;
  }

  await db.batch([
    db
      .prepare(
        `UPDATE jobs
         SET status = ?,
             to_member = ?,
             to_role = ?,
             claimed_by = ?,
             claimed_at = ?,
             lease_expires_at = ?,
             block_reason = ?,
             block_waiting_on = ?,
             delivered_by = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        nextStatus,
        nextToMember,
        nextToRole,
        nextClaimedBy,
        nextClaimedAt,
        nextLeaseExpiresAt,
        nextBlockReason,
        nextBlockWaitingOn,
        nextDeliveredBy,
        now,
        target.id,
      ),
    buildJobEventStatement(db, {
      jobId: target.id,
      actor: actor.id,
      eventType,
      title,
      content: details,
      links,
      toMember: routed ? nextToMember : null,
      toRole: routed ? nextToRole : null,
      createdAt: now,
    }),
    buildAuditEventStatement(db, {
      jobId: target.id,
      actor: actor.id,
      action: "job_event",
      payload: {
        event_type: eventType,
        ...(nextStatus !== target.status ? { from_status: target.status, to_status: nextStatus } : {}),
        ...(routed ? { to_member: nextToMember, to_role: nextToRole } : {}),
      },
      at: now,
    }),
  ]);

  const updated = await getJobRowOrThrow(db, target.id);
  const [etaHistory, events] = await Promise.all([
    getEtaHistory(db, target.id),
    getJobEvents(db, target.id),
  ]);
  return formatJobRow(updated, etaHistory, events);
}

export async function listTasks(
  db: D1Database,
  actor: Member,
  input: Record<string, unknown>,
): Promise<JobView[]> {
  const whereClauses: string[] = [];
  const binds: unknown[] = [];

  if (input.mine !== undefined && input.mine !== null) {
    if (typeof input.mine !== "boolean") {
      throw new HubError("INVALID_INPUT", "'mine' must be a boolean");
    }
    if (input.mine) {
      const roles = actor.roles.filter((r) => r.trim().length > 0);
      if (roles.length > 0) {
        const placeholders = roles.map(() => "?").join(", ");
        whereClauses.push(
          `(to_member = ? OR claimed_by = ? OR (to_role IS NOT NULL AND to_role IN (${placeholders})))`,
        );
        binds.push(actor.id, actor.id, ...roles);
      } else {
        whereClauses.push("(to_member = ? OR claimed_by = ?)");
        binds.push(actor.id, actor.id);
      }
    }
  }

  if (input.open !== undefined && input.open !== null) {
    if (typeof input.open !== "boolean") {
      throw new HubError("INVALID_INPUT", "'open' must be a boolean");
    }
    if (input.open) {
      whereClauses.push("status NOT IN ('done', 'failed')");
    }
  }

  if (input.status !== undefined && input.status !== null) {
    const status: JobStatus = parseEnum(input.status, JOB_STATUSES, "queued", "status");
    whereClauses.push("status = ?");
    binds.push(status);
  }
  if (input.type !== undefined && input.type !== null) {
    const type: JobType = parseEnum(input.type, JOB_TYPES, "task", "type");
    whereClauses.push("type = ?");
    binds.push(type);
  }
  if (input.auto_ok !== undefined && input.auto_ok !== null) {
    const autoOk = parseAutoOkInput(input.auto_ok);
    whereClauses.push("auto_ok = ?");
    binds.push(autoOk);
  }

  const stringFilters = ["project", "milestone", "from_member", "to_member", "to_role"] as const;
  for (const field of stringFilters) {
    const val = parseOptionalString(input[field], field);
    if (val !== null) {
      whereClauses.push(`${field} = ?`);
      binds.push(val);
    }
  }

  let limit = 10;
  if (input.limit !== undefined && input.limit !== null) {
    if (typeof input.limit !== "number" || !Number.isInteger(input.limit) || input.limit < 1) {
      throw new HubError("INVALID_INPUT", "'limit' must be an integer between 1 and 50");
    }
    limit = Math.min(input.limit, 50);
  }

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
  const sql = `SELECT * FROM jobs ${whereSql} ORDER BY created_at DESC, rowid DESC LIMIT ?`;
  binds.push(limit);

  const res = await db
    .prepare(sql)
    .bind(...binds)
    .all<JobRow>();

  const emptyDisplayMap = new Map<string, string>();
  const myTurnOnly = input.my_turn === true;
  if (input.my_turn !== undefined && input.my_turn !== null && typeof input.my_turn !== "boolean") {
    throw new HubError("INVALID_INPUT", "'my_turn' must be a boolean");
  }

  const views = (res.results ?? []).map((row) => {
    const view = formatJobRow(row);
    const turn = computeNextTurn(
      {
        status: row.status,
        type: row.type,
        from_member: row.from_member,
        to_member: row.to_member,
        to_role: row.to_role,
        claimed_by: row.claimed_by,
        block_reason: row.block_reason,
        block_waiting_on: row.block_waiting_on,
        shelved_at: row.shelved_at ?? null,
      },
      emptyDisplayMap,
    );
    view.next_actor = turn.next_actor;
    view.next_action = turn.next_action;
    view.my_turn =
      turn.next_actor !== null &&
      (turn.next_actor === actor.id || actor.roles.includes(turn.next_actor));
    return view;
  });

  return myTurnOnly ? views.filter((v) => v.my_turn === true) : views;
}

export async function getTaskResult(
  db: D1Database,
  input: Record<string, unknown>,
): Promise<JobView> {
  if (!isNonEmptyString(input.job_id)) {
    throw new HubError("INVALID_INPUT", "'job_id' is required");
  }
  const row = await getJobRowOrThrow(db, input.job_id);
  const [etaHistory, events] = await Promise.all([
    getEtaHistory(db, row.id),
    getJobEvents(db, row.id),
  ]);
  return formatJobRow(row, etaHistory, events);
}

export async function acknowledgeTask(
  db: D1Database,
  actor: Member,
  input: Record<string, unknown>,
): Promise<JobView> {
  if (!isNonEmptyString(input.job_id)) {
    throw new HubError("INVALID_INPUT", "'job_id' is required");
  }
  const job = await getJobRowOrThrow(db, input.job_id);
  if (!isMemberAddressed(job, actor)) {
    throw new HubError(
      "FORBIDDEN",
      `Job '${job.id}' is not addressed to member '${actor.id}'`,
      403,
    );
  }
  assertValidStatusTransition(job.id, job.status, "acknowledged", "acknowledge");

  const now = nowIso();
  const [updateRes] = await db.batch([
    db
      .prepare(
        `UPDATE jobs
         SET status = 'acknowledged',
             updated_at = ?
         WHERE id = ?
           AND status = 'queued'`,
      )
      .bind(now, job.id),
    buildAuditEventStatement(
      db,
      {
        jobId: job.id,
        actor: actor.id,
        action: "acknowledge",
        payload: { previous_status: job.status },
        at: now,
      },
      true,
    ),
  ]);

  if ((updateRes?.meta.changes ?? 0) === 0) {
    const latest = await getJobRowOrThrow(db, job.id);
    throw new HubError(
      "INVALID_STATE",
      `Job '${job.id}' cannot be acknowledged in status '${latest.status}'`,
      409,
    );
  }

  const updated = await getJobRowOrThrow(db, job.id);
  return formatJobRow(updated);
}

export async function startTask(
  db: D1Database,
  env: Env,
  actor: Member,
  input: Record<string, unknown>,
): Promise<JobView> {
  if (input.auto_ok !== undefined && input.auto_ok !== null) {
    throw new HubError("FORBIDDEN", "'auto_ok' cannot be modified after task creation", 403);
  }
  const via = parseClaimVia(input.via);
  if (via === "auto" && !isAutoModeEnabled(env)) {
    throw new HubError(
      "FORBIDDEN",
      "Unattended auto-claim is disabled (AUTO_MODE is off)",
      403,
      { auto_mode: "off" },
    );
  }
  if (!isNonEmptyString(input.job_id)) {
    throw new HubError("INVALID_INPUT", "'job_id' is required");
  }
  const milestone = parseOptionalString(input.milestone, "milestone");
  const job = await getJobRowOrThrow(db, input.job_id);

  if (!isMemberAddressed(job, actor) && job.claimed_by !== actor.id) {
    throw new HubError(
      "FORBIDDEN",
      `Job '${job.id}' is not addressed to member '${actor.id}'`,
      403,
    );
  }

  const now = nowIso();
  if (job.status === "done" || job.status === "failed") {
    throw new HubError(
      "INVALID_STATE",
      `Job '${job.id}' is in terminal status '${job.status}'; use reopen_task to reopen`,
      409,
    );
  }
  assertValidStatusTransition(job.id, job.status, "in_progress", "start");

  const isSelfRenewal = job.status === "in_progress" && job.claimed_by === actor.id;

  if (!isSelfRenewal) {
    const maxInProgress = parseMaxInProgressPerMember(env.MAX_IN_PROGRESS_PER_MEMBER);
    const activeRow = await db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM jobs
         WHERE status = 'in_progress'
           AND claimed_by = ?
           AND id != ?`,
      )
      .bind(actor.id, job.id)
      .first<{ cnt: number }>();
    const activeCount = Number(activeRow?.cnt ?? 0);
    if (activeCount >= maxInProgress) {
      throw new HubError(
        "WIP_LIMIT_EXCEEDED",
        `Member '${actor.id}' already has ${activeCount} in-progress tasks (limit: ${maxInProgress})`,
        409,
        {
          member_id: actor.id,
          active_in_progress: activeCount,
          max_in_progress: maxInProgress,
        },
      );
    }
  }

  if (via === "auto") {
    if (job.shelved_at) {
      await buildAuditEventStatement(db, {
        jobId: job.id,
        actor: actor.id,
        action: "auto_claim_rejected",
        payload: { via: "auto", reason: "shelved" },
        at: now,
      }).run();
      throw new HubError(
        "FORBIDDEN",
        `Job '${job.id}' is shelved and skipped by unattended auto-claim`,
        403,
        { job_id: job.id, shelved: true },
      );
    }

    if (!job.auto_ok) {
      throw new HubError(
        "FORBIDDEN",
        `Job '${job.id}' is not marked auto_ok for unattended claiming`,
        403,
        { job_id: job.id, auto_ok: 0 },
      );
    }

    if (!isSelfRenewal) {
      const dailyLimit = parseAutoDailyLimit(env.AUTO_DAILY_LIMIT);
      const dayStart = utcDayStartIso(now);
      const countRow = await db
        .prepare(
          `SELECT COUNT(*) AS cnt
           FROM audit_events
           WHERE actor = ?
             AND action IN ('start', 'takeover')
             AND json_extract(payload, '$.via') = 'auto'
             AND at >= ?`,
        )
        .bind(actor.id, dayStart)
        .first<{ cnt: number }>();
      const usedToday = Number(countRow?.cnt ?? 0);
      if (usedToday >= dailyLimit) {
        throw new HubError(
          "RATE_LIMITED",
          `Daily auto-claim limit reached for member '${actor.id}' (${usedToday}/${dailyLimit})`,
          429,
          { member_id: actor.id, used_today: usedToday, daily_limit: dailyLimit },
        );
      }
    }
  }

  const leaseMinutes =
    via === "auto"
      ? parseLeaseMinutes(env.AUTO_LEASE_MINUTES, 60)
      : parseLeaseMinutes(env.LEASE_MINUTES, 30);
  const expiry = addMinutesIso(now, leaseMinutes);

  let action = "start";
  if (isSelfRenewal) {
    action = "renew_lease";
  } else if (job.status === "in_progress" || job.status === "blocked") {
    action = "takeover";
  }

  // Atomic conditional UPDATE per design.md §5:
  // - Claim if queued or acknowledged
  // - Renew lease if already held by the same member in in_progress (preserve claimed_at)
  // - Take over if in_progress or blocked with an expired lease (or NULL claimed_by/lease_expires_at), refreshing claimed_at and clearing block fields
  const wasShelved = Boolean(job.shelved_at);
  const startStatements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE jobs
         SET status = 'in_progress',
             claimed_by = ?,
             claimed_at = CASE
               WHEN status = 'in_progress' AND claimed_by = ? THEN COALESCE(claimed_at, ?)
               ELSE ?
             END,
             lease_expires_at = ?,
             block_reason = NULL,
             block_waiting_on = NULL,
             shelved_at = NULL,
             shelved_reason = NULL,
             milestone = COALESCE(?, milestone),
             updated_at = ?
         WHERE id = ?
           AND (
             status IN ('queued', 'acknowledged')
             OR (status = 'in_progress' AND claimed_by = ?)
             OR (status IN ('in_progress', 'blocked') AND (claimed_by IS NULL OR lease_expires_at IS NULL OR lease_expires_at < ?))
           )`,
      )
      .bind(actor.id, actor.id, now, now, expiry, milestone, now, job.id, actor.id, now),
    buildAuditEventStatement(
      db,
      {
        jobId: job.id,
        actor: actor.id,
        action,
        payload: {
          claimed_by: actor.id,
          lease_expires_at: expiry,
          lease_minutes: leaseMinutes,
          via,
          previous_status: job.status,
          previous_claimed_by: job.claimed_by,
          milestone,
        },
        at: now,
      },
      true,
    ),
  ];

  if (wasShelved) {
    startStatements.push(
      buildAuditEventStatement(
        db,
        {
          jobId: job.id,
          actor: actor.id,
          action: "unshelve",
          payload: { shelved: false, via, reason: "manual_claim" },
          at: now,
        },
        true,
      ),
    );
  }

  const [updateRes] = await db.batch(startStatements);

  if ((updateRes?.meta.changes ?? 0) === 0) {
    const current = await getJobRowOrThrow(db, job.id);
    if (
      current.status === "in_progress" ||
      (current.status === "blocked" && isActiveLease(current, now) && current.claimed_by !== actor.id)
    ) {
      throw new HubError(
        "CLAIM_CONFLICT",
        `Job '${current.id}' is currently claimed by '${current.claimed_by}' until ${current.lease_expires_at}`,
        409,
        {
          job_id: current.id,
          claimed_by: current.claimed_by,
          lease_expires_at: current.lease_expires_at,
        },
      );
    }
    throw new HubError(
      "INVALID_STATE",
      `Job '${current.id}' cannot be started in status '${current.status}'`,
      409,
    );
  }

  const updated = await getJobRowOrThrow(db, job.id);
  return formatJobRow(updated);
}

export async function updateTaskProgress(
  db: D1Database,
  env: Env,
  actor: Member,
  input: Record<string, unknown>,
): Promise<JobView> {
  if (input.auto_ok !== undefined && input.auto_ok !== null) {
    throw new HubError("FORBIDDEN", "'auto_ok' cannot be modified after task creation", 403);
  }
  if (!isNonEmptyString(input.job_id)) {
    throw new HubError("INVALID_INPUT", "'job_id' is required");
  }
  const hasShelvedParam = input.shelved !== undefined && input.shelved !== null;
  const hasShelvedReasonParam =
    input.shelved_reason !== undefined && input.shelved_reason !== null;
  if (hasShelvedParam && typeof input.shelved !== "boolean") {
    throw new HubError("INVALID_INPUT", "'shelved' must be a boolean");
  }
  const shelvedReasonInput = parseOptionalString(input.shelved_reason, "shelved_reason");
  if (hasShelvedReasonParam && !hasShelvedParam) {
    throw new HubError("INVALID_INPUT", "'shelved' (true/false) is required when setting 'shelved_reason'");
  }
  if (hasShelvedParam && !canMemberShelve(actor, env)) {
    throw new HubError(
      "FORBIDDEN",
      `Member '${actor.id}' is not authorized to shelve or unshelve tasks`,
      403,
      { member_id: actor.id },
    );
  }

  const job = await getJobRowOrThrow(db, input.job_id);

  // Authorized shelvers may shelve/unshelve any open job; otherwise require addressee or claim holder
  const isPureShelveOp =
    hasShelvedParam &&
    input.current_step === undefined &&
    input.eta === undefined &&
    input.block_reason === undefined &&
    input.block_waiting_on === undefined &&
    input.unblock === undefined;

  if (!isPureShelveOp && !isMemberAddressed(job, actor) && job.claimed_by !== actor.id) {
    throw new HubError(
      "FORBIDDEN",
      `Job '${job.id}' is not addressed to member '${actor.id}'`,
      403,
    );
  }

  if (job.status === "done" || job.status === "failed") {
    throw new HubError(
      "INVALID_STATE",
      `Job '${job.id}' cannot be updated in terminal status '${job.status}'`,
      409,
    );
  }

  const now = nowIso();

  // Active lease holder check: during an active lease (in_progress or blocked), only claimed_by may modify (except authorized pure shelve/unshelve)
  if (!isPureShelveOp) {
    assertLeaseHolder(job, actor, now);
  }

  const blockReason = parseOptionalString(input.block_reason, "block_reason");
  const blockWaitingOn = parseOptionalString(input.block_waiting_on, "block_waiting_on");
  const unblock = input.unblock === true;
  const newEta = parseOptionalString(input.eta, "eta");
  const etaReason = parseOptionalString(input.eta_reason, "eta_reason");
  const milestone = parseOptionalString(input.milestone, "milestone");

  if (blockReason !== null && unblock) {
    throw new HubError("INVALID_INPUT", "Cannot set both 'block_reason' and 'unblock'");
  }
  if (blockReason !== null && blockWaitingOn === null) {
    throw new HubError("INVALID_INPUT", "'block_waiting_on' is required when setting 'block_reason'");
  }
  if (blockWaitingOn !== null && blockReason === null) {
    throw new HubError("INVALID_INPUT", "'block_reason' is required when setting 'block_waiting_on'");
  }

  let currentStep = job.current_step;
  if (input.current_step !== undefined && input.current_step !== null) {
    if (
      typeof input.current_step !== "number" ||
      !Number.isInteger(input.current_step) ||
      input.current_step < 0
    ) {
      throw new HubError("INVALID_INPUT", "'current_step' must be a non-negative integer");
    }
    currentStep = input.current_step;
  }

  const etaChanged = newEta !== null && job.eta !== null && newEta !== job.eta;
  if (etaChanged && etaReason === null) {
    throw new HubError("INVALID_INPUT", "'eta_reason' is required when changing an existing ETA");
  }

  const willRenewLease =
    (unblock && job.claimed_by === actor.id) ||
    (blockReason === null && !unblock && job.status === "in_progress" && job.claimed_by === actor.id);

  let leaseMinutes = parseLeaseMinutes(env.LEASE_MINUTES, 30);
  if (willRenewLease) {
    const lastClaimRow = await db
      .prepare(
        `SELECT json_extract(payload, '$.via') AS via
         FROM audit_events
         WHERE job_id = ?
           AND actor = ?
           AND action IN ('start', 'takeover', 'renew_lease')
         ORDER BY id DESC
         LIMIT 1`,
      )
      .bind(job.id, actor.id)
      .first<{ via: string | null }>();
    if (lastClaimRow?.via === "auto") {
      leaseMinutes = parseLeaseMinutes(env.AUTO_LEASE_MINUTES, 60);
    }
  }
  const renewedExpiry = addMinutesIso(now, leaseMinutes);

  let nextStatus: JobStatus = job.status;
  let nextBlockReason = job.block_reason;
  let nextBlockWaitingOn = job.block_waiting_on;
  const nextClaimedBy = job.claimed_by;
  const nextClaimedAt = job.claimed_at;
  let nextLeaseExpiresAt = job.lease_expires_at;
  let action = "progress";

  if (blockReason !== null) {
    nextStatus = "blocked";
    nextBlockReason = blockReason;
    nextBlockWaitingOn = blockWaitingOn;
    action = "block";
  } else if (unblock) {
    if (job.status !== "blocked") {
      throw new HubError(
        "INVALID_STATE",
        `Job '${job.id}' is not blocked (current status: '${job.status}')`,
        409,
      );
    }
    nextStatus = "in_progress";
    nextBlockReason = null;
    nextBlockWaitingOn = null;
    // Do not change claimed_by on unblock; only renew lease when holder unblocks
    if (job.claimed_by === actor.id) {
      nextLeaseExpiresAt = renewedExpiry;
    }
    action = "unblock";
  } else if (job.status === "in_progress" && job.claimed_by === actor.id) {
    // Holder renews lease on every update_task_progress call per design.md §5
    nextLeaseExpiresAt = renewedExpiry;
  }

  if (nextStatus !== job.status) {
    assertValidStatusTransition(job.id, job.status, nextStatus, action);
  }

  let nextShelvedAt: string | null = job.shelved_at ?? null;
  let nextShelvedReason: string | null = job.shelved_reason ?? null;
  if (hasShelvedParam) {
    if (input.shelved === true) {
      nextShelvedAt = now;
      nextShelvedReason = shelvedReasonInput;
      action = "shelve";
    } else {
      nextShelvedAt = null;
      nextShelvedReason = null;
      action = "unshelve";
    }
  }

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE jobs
         SET status = ?,
             current_step = ?,
             eta = COALESCE(?, eta),
             milestone = COALESCE(?, milestone),
             block_reason = ?,
             block_waiting_on = ?,
             shelved_at = ?,
             shelved_reason = ?,
             claimed_by = ?,
             claimed_at = ?,
             lease_expires_at = ?,
             updated_at = ?
         WHERE id = ?
           AND status = ?
           AND claimed_by IS ?
           AND (
             ? = 1
             OR NOT (
               status IN ('in_progress', 'blocked')
               AND claimed_by IS NOT NULL
               AND claimed_by != ''
               AND claimed_by != ?
               AND lease_expires_at IS NOT NULL
               AND lease_expires_at > ?
             )
           )`,
      )
      .bind(
        nextStatus,
        currentStep,
        newEta,
        milestone,
        nextBlockReason,
        nextBlockWaitingOn,
        nextShelvedAt,
        nextShelvedReason,
        nextClaimedBy,
        nextClaimedAt,
        nextLeaseExpiresAt,
        now,
        job.id,
        job.status,
        job.claimed_by,
        isPureShelveOp ? 1 : 0,
        actor.id,
        now,
      ),
  ];

  if (etaChanged && job.eta !== null && etaReason !== null) {
    statements.push(
      buildEtaHistoryStatement(
        db,
        {
          jobId: job.id,
          oldEta: job.eta,
          reason: etaReason,
          changedAt: now,
          changedBy: actor.id,
        },
        true,
      ),
    );
  }

  statements.push(
    buildAuditEventStatement(
      db,
      {
        jobId: job.id,
        actor: actor.id,
        action,
        payload: {
          status: nextStatus,
          current_step: currentStep,
          eta: newEta ?? job.eta,
          eta_reason: etaReason,
          block_reason: blockReason,
          block_waiting_on: blockWaitingOn,
          ...(hasShelvedParam
            ? { shelved: input.shelved === true, shelved_at: nextShelvedAt }
            : {}),
          milestone,
          lease_expires_at: nextLeaseExpiresAt,
        },
        at: now,
      },
      true,
    ),
  );

  const [updateRes] = await db.batch(statements);
  if ((updateRes?.meta.changes ?? 0) === 0) {
    const latest = await getJobRowOrThrow(db, job.id);
    assertLeaseHolder(latest, actor, now);
    throw new HubError(
      "INVALID_STATE",
      `Job '${latest.id}' changed concurrently (current status: '${latest.status}')`,
      409,
    );
  }

  const updated = await getJobRowOrThrow(db, job.id);
  const etaHistory = await getEtaHistory(db, job.id);
  return formatJobRow(updated, etaHistory);
}

export async function closeTask(
  db: D1Database,
  actor: Member,
  input: Record<string, unknown>,
): Promise<JobView> {
  if (!isNonEmptyString(input.job_id)) {
    throw new HubError("INVALID_INPUT", "'job_id' is required");
  }
  const note = parseOptionalString(input.note, "note");
  const job = await getJobRowOrThrow(db, input.job_id);
  const isSubmitter = job.from_member === actor.id;

  if (!isMemberAddressed(job, actor) && job.claimed_by !== actor.id && !isSubmitter) {
    throw new HubError(
      "FORBIDDEN",
      `Job '${job.id}' is not addressed to or submitted by member '${actor.id}'`,
      403,
    );
  }

  assertValidStatusTransition(job.id, job.status, "done", "close");

  const now = nowIso();

  // Active lease holder check: non-holders cannot close while lease is active (submitter/verifier may always close)
  if (!isSubmitter) {
    assertLeaseHolder(job, actor, now);
  }

  const [updateRes] = await db.batch([
    db
      .prepare(
        `UPDATE jobs
         SET status = 'done',
             closed_at = ?,
             closed_by = ?,
             close_note = ?,
             updated_at = ?
         WHERE id = ?
           AND status NOT IN ('done', 'failed')
           AND (
             ? = 1
             OR NOT (
               status IN ('in_progress', 'blocked')
               AND claimed_by IS NOT NULL
               AND claimed_by != ''
               AND claimed_by != ?
               AND lease_expires_at IS NOT NULL
               AND lease_expires_at > ?
             )
           )`,
      )
      .bind(now, actor.id, note, now, job.id, isSubmitter ? 1 : 0, actor.id, now),
    buildAuditEventStatement(
      db,
      {
        jobId: job.id,
        actor: actor.id,
        action: "close",
        payload: {
          previous_status: job.status,
          close_note: note,
        },
        at: now,
      },
      true,
    ),
  ]);

  if ((updateRes?.meta.changes ?? 0) === 0) {
    const latest = await getJobRowOrThrow(db, job.id);
    if (!isSubmitter) {
      assertLeaseHolder(latest, actor, now);
    }
    throw new HubError(
      "INVALID_STATE",
      `Job '${job.id}' is already closed in status '${latest.status}'`,
      409,
    );
  }

  const updated = await getJobRowOrThrow(db, job.id);
  return formatJobRow(updated);
}

export async function acceptTask(
  db: D1Database,
  actor: Member,
  input: Record<string, unknown>,
): Promise<JobView> {
  if (!isNonEmptyString(input.job_id)) {
    throw new HubError("INVALID_INPUT", "'job_id' is required");
  }
  const note = parseOptionalString(input.note, "note");
  const links = parseStringArray(input.links, "links");
  const job = await getJobRowOrThrow(db, input.job_id);

  // Verifier (from_member) or currently addressed reviewer may accept and close the job
  if (job.from_member !== actor.id && !isMemberAddressed(job, actor)) {
    throw new HubError(
      "FORBIDDEN",
      `Member '${actor.id}' is not permitted to accept job '${job.id}'`,
      403,
    );
  }

  assertValidStatusTransition(job.id, job.status, "done", "accept");

  const now = nowIso();
  const [updateRes] = await db.batch([
    db
      .prepare(
        `UPDATE jobs
         SET status = 'done',
             closed_at = ?,
             closed_by = ?,
             closed_via = 'accept',
             close_note = ?,
             block_reason = NULL,
             block_waiting_on = NULL,
             shelved_at = NULL,
             shelved_reason = NULL,
             updated_at = ?
         WHERE id = ?
           AND status NOT IN ('done', 'failed')`,
      )
      .bind(now, actor.id, note, now, job.id),
    buildJobEventStatement(
      db,
      {
        jobId: job.id,
        actor: actor.id,
        eventType: "accept",
        title: "验收通过",
        content: note ?? "验收通过，任务结单",
        links,
        createdAt: now,
      },
      true,
    ),
    buildAuditEventStatement(
      db,
      {
        jobId: job.id,
        actor: actor.id,
        action: "accept",
        payload: {
          from_status: job.status,
          to_status: "done",
          closed_via: "accept",
        },
        at: now,
      },
      true,
    ),
  ]);

  if ((updateRes?.meta.changes ?? 0) === 0) {
    const latest = await getJobRowOrThrow(db, job.id);
    throw new HubError(
      "INVALID_STATE",
      `Job '${job.id}' cannot be accepted in status '${latest.status}'`,
      409,
    );
  }

  const updated = await getJobRowOrThrow(db, job.id);
  const [etaHistory, events] = await Promise.all([
    getEtaHistory(db, job.id),
    getJobEvents(db, job.id),
  ]);
  return formatJobRow(updated, etaHistory, events);
}

export async function reopenTask(
  db: D1Database,
  env: Env,
  actor: Member,
  input: Record<string, unknown>,
): Promise<JobView> {
  if (!isNonEmptyString(input.job_id)) {
    throw new HubError("INVALID_INPUT", "'job_id' is required");
  }
  if (!isNonEmptyString(input.reason)) {
    throw new HubError("INVALID_INPUT", "'reason' is required when reopening a task");
  }
  const reason = input.reason.trim();
  const toMember = parseOptionalString(input.to_member, "to_member");
  const toRole = parseOptionalString(input.to_role, "to_role");
  const links = parseStringArray(input.links, "links");

  const job = await getJobRowOrThrow(db, input.job_id);
  if (
    job.from_member !== actor.id &&
    !isMemberAddressed(job, actor) &&
    job.claimed_by !== actor.id
  ) {
    throw new HubError(
      "FORBIDDEN",
      `Member '${actor.id}' is not permitted to reopen job '${job.id}'`,
      403,
    );
  }

  if (job.status !== "done" && job.status !== "failed") {
    throw new HubError(
      "INVALID_STATE",
      `Job '${job.id}' is not closed (current status: '${job.status}')`,
      409,
    );
  }
  assertValidStatusTransition(job.id, job.status, "in_progress", "reopen");

  if (toMember !== null) {
    const allowedMembers = getEstablishedTicketMembers(job);
    if (!allowedMembers.has(toMember)) {
      throw new HubError(
        "FORBIDDEN",
        `reopen_task only allows routing to established participants of job '${job.id}' (cannot route to '${toMember}')`,
        403,
        { job_id: job.id, requested_to_member: toMember, allowed_members: [...allowedMembers] },
      );
    }
  }

  const now = nowIso();
  const nextToMember = toMember !== null || toRole !== null ? toMember : job.to_member;
  const nextToRole = toMember !== null || toRole !== null ? toRole : job.to_role;
  // Do NOT stamp an unclaimed third party into claimed_by. Only claim for caller when caller is taking it.
  const claimSelf =
    nextToMember === actor.id || (nextToMember === null && job.claimed_by === actor.id);

  if (claimSelf) {
    const maxInProgress = parseMaxInProgressPerMember(env.MAX_IN_PROGRESS_PER_MEMBER);
    const activeRow = await db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM jobs
         WHERE status = 'in_progress'
           AND claimed_by = ?
           AND id != ?`,
      )
      .bind(actor.id, job.id)
      .first<{ cnt: number }>();
    const activeCount = Number(activeRow?.cnt ?? 0);
    if (activeCount >= maxInProgress) {
      throw new HubError(
        "WIP_LIMIT_EXCEEDED",
        `Member '${actor.id}' already has ${activeCount} in-progress tasks (limit: ${maxInProgress})`,
        409,
        {
          member_id: actor.id,
          active_in_progress: activeCount,
          max_in_progress: maxInProgress,
        },
      );
    }
  }

  const nextClaimedBy = claimSelf ? actor.id : null;
  const nextClaimedAt = claimSelf ? now : null;
  const leaseMinutes = parseLeaseMinutes(env.LEASE_MINUTES, 30);
  const expiry = claimSelf ? addMinutesIso(now, leaseMinutes) : null;

  const [updateRes] = await db.batch([
    db
      .prepare(
        `UPDATE jobs
         SET status = 'in_progress',
             to_member = ?,
             to_role = ?,
             claimed_by = ?,
             claimed_at = ?,
             lease_expires_at = ?,
             closed_at = NULL,
             closed_by = NULL,
             closed_via = NULL,
             close_note = NULL,
             block_reason = NULL,
             block_waiting_on = NULL,
             shelved_at = NULL,
             shelved_reason = NULL,
             updated_at = ?
         WHERE id = ?
           AND status IN ('done', 'failed')`,
      )
      .bind(nextToMember, nextToRole, nextClaimedBy, nextClaimedAt, expiry, now, job.id),
    buildJobEventStatement(
      db,
      {
        jobId: job.id,
        actor: actor.id,
        eventType: "reopen",
        title: "退回重开",
        content: reason,
        links,
        toMember: nextToMember,
        toRole: nextToRole,
        meta: { from_status: job.status, to_status: "in_progress" },
        createdAt: now,
      },
      true,
    ),
    buildAuditEventStatement(
      db,
      {
        jobId: job.id,
        actor: actor.id,
        action: "reopen",
        payload: {
          from_status: job.status,
          to_status: "in_progress",
          to_member: nextToMember,
          to_role: nextToRole,
          claimed_by: nextClaimedBy,
          lease_expires_at: expiry,
          reason: "reopen",
        },
        at: now,
      },
      true,
    ),
  ]);

  if ((updateRes?.meta.changes ?? 0) === 0) {
    const latest = await getJobRowOrThrow(db, job.id);
    throw new HubError(
      "INVALID_STATE",
      `Job '${job.id}' could not be reopened (current status: '${latest.status}')`,
      409,
    );
  }

  const updated = await getJobRowOrThrow(db, job.id);
  const [etaHistory, events] = await Promise.all([
    getEtaHistory(db, job.id),
    getJobEvents(db, job.id),
  ]);
  return formatJobRow(updated, etaHistory, events);
}

export async function reassignTask(
  db: D1Database,
  actor: Member,
  input: Record<string, unknown>,
): Promise<JobView> {
  if (!isNonEmptyString(input.job_id)) {
    throw new HubError("INVALID_INPUT", "'job_id' is required");
  }
  const toMember = parseOptionalString(input.to_member, "to_member");
  const toRole = parseOptionalString(input.to_role, "to_role");
  const reason = parseOptionalString(input.reason, "reason");
  if (toMember === null && toRole === null) {
    throw new HubError("INVALID_INPUT", "At least one of 'to_member' or 'to_role' is required");
  }

  const job = await getJobRowOrThrow(db, input.job_id);
  if (!isJobParticipant(job, actor)) {
    throw new HubError(
      "FORBIDDEN",
      `Member '${actor.id}' is not permitted to reassign job '${job.id}'`,
      403,
    );
  }
  if (job.status === "done" || job.status === "failed") {
    throw new HubError(
      "INVALID_STATE",
      `Closed job '${job.id}' cannot be reassigned; use reopen_task instead`,
      409,
    );
  }

  // Only allow switching among established roles directly on the job row (from_member, to_member, claimed_by).
  // Never expand from job_events.
  if (toMember !== null) {
    const allowedMembers = getEstablishedTicketMembers(job);
    if (!allowedMembers.has(toMember)) {
      throw new HubError(
        "FORBIDDEN",
        `reassign_task only allows switching among roles/participants already on job '${job.id}' (cannot arbitrarily reassign to '${toMember}')`,
        403,
        { job_id: job.id, requested_to_member: toMember, allowed_members: [...allowedMembers] },
      );
    }
  }

  const now = nowIso();
  const shouldReleaseLease =
    job.claimed_by !== null && (toMember === null || toMember !== job.claimed_by);
  const nextStatus: JobStatus =
    shouldReleaseLease && job.status === "in_progress" ? "queued" : job.status;
  if (nextStatus !== job.status) {
    assertValidStatusTransition(job.id, job.status, nextStatus, "reassign");
  }

  const nextClaimedBy = shouldReleaseLease ? null : job.claimed_by;
  const nextClaimedAt = shouldReleaseLease ? null : job.claimed_at;
  const nextLeaseExpiresAt = shouldReleaseLease ? null : job.lease_expires_at;

  const [updateRes] = await db.batch([
    db
      .prepare(
        `UPDATE jobs
         SET status = ?,
             to_member = ?,
             to_role = ?,
             claimed_by = ?,
             claimed_at = ?,
             lease_expires_at = ?,
             updated_at = ?
         WHERE id = ?
           AND status NOT IN ('done', 'failed')`,
      )
      .bind(
        nextStatus,
        toMember,
        toRole,
        nextClaimedBy,
        nextClaimedAt,
        nextLeaseExpiresAt,
        now,
        job.id,
      ),
    buildJobEventStatement(
      db,
      {
        jobId: job.id,
        actor: actor.id,
        eventType: "reassign",
        title: "改派处理人",
        content: reason ?? `改派至 ${toMember ?? toRole}`,
        toMember,
        toRole,
        meta: {
          previous_to_member: job.to_member,
          previous_to_role: job.to_role,
          to_member: toMember,
          to_role: toRole,
        },
        createdAt: now,
      },
      true,
    ),
    buildAuditEventStatement(
      db,
      {
        jobId: job.id,
        actor: actor.id,
        action: "reassign",
        payload: {
          from_status: job.status,
          to_status: nextStatus,
          previous_to_member: job.to_member,
          to_member: toMember,
          to_role: toRole,
          reason: "reassign",
        },
        at: now,
      },
      true,
    ),
  ]);

  if ((updateRes?.meta.changes ?? 0) === 0) {
    const latest = await getJobRowOrThrow(db, job.id);
    throw new HubError(
      "INVALID_STATE",
      `Job '${job.id}' could not be reassigned (current status: '${latest.status}')`,
      409,
    );
  }

  const updated = await getJobRowOrThrow(db, job.id);
  const [etaHistory, events] = await Promise.all([
    getEtaHistory(db, job.id),
    getJobEvents(db, job.id),
  ]);
  return formatJobRow(updated, etaHistory, events);
}

export async function mergeTask(
  db: D1Database,
  actor: Member,
  input: Record<string, unknown>,
): Promise<{ source: JobView; target: JobView }> {
  if (!isNonEmptyString(input.source_job_id)) {
    throw new HubError("INVALID_INPUT", "'source_job_id' is required");
  }
  if (!isNonEmptyString(input.target_job_id)) {
    throw new HubError("INVALID_INPUT", "'target_job_id' is required");
  }
  const sourceId = input.source_job_id.trim();
  const targetId = input.target_job_id.trim();
  if (sourceId === targetId) {
    throw new HubError("INVALID_INPUT", "'source_job_id' and 'target_job_id' must be different");
  }
  const note = parseOptionalString(input.note, "note");

  const [source, target] = await Promise.all([
    getJobRowOrThrow(db, sourceId),
    getJobRowOrThrow(db, targetId),
  ]);

  if (!isJobParticipant(source, actor)) {
    throw new HubError(
      "FORBIDDEN",
      `Member '${actor.id}' is not permitted to merge source job '${source.id}'`,
      403,
    );
  }
  if (!isJobParticipant(target, actor)) {
    throw new HubError(
      "FORBIDDEN",
      `Member '${actor.id}' is not a participant of target job '${target.id}'`,
      403,
    );
  }
  if (target.status === "done" || target.status === "failed") {
    throw new HubError(
      "INVALID_STATE",
      `Target job '${target.id}' is closed (status: '${target.status}') and cannot accept merges`,
      409,
    );
  }
  if (target.merged_into) {
    throw new HubError(
      "INVALID_STATE",
      `Target job '${target.id}' is already merged into '${target.merged_into}'; merge chains are not allowed`,
      409,
    );
  }
  if (source.merged_into) {
    throw new HubError(
      "INVALID_STATE",
      `Source job '${source.id}' is already merged into '${source.merged_into}'`,
      409,
    );
  }
  const existingChildMerge = await db
    .prepare("SELECT id FROM jobs WHERE merged_into = ? LIMIT 1")
    .bind(source.id)
    .first<{ id: string }>();
  if (existingChildMerge) {
    throw new HubError(
      "INVALID_STATE",
      `Source job '${source.id}' already has merged job '${existingChildMerge.id}'; merge chains are not allowed`,
      409,
    );
  }

  assertValidStatusTransition(source.id, source.status, "done", "merge");

  const now = nowIso();
  const closeNote = note ?? `Merged into ${target.id}`;
  const updateRes = await db
    .prepare(
      `UPDATE jobs
       SET status = 'done',
           closed_at = ?,
           closed_by = ?,
           closed_via = 'merged',
           merged_into = ?,
           close_note = ?,
           claimed_by = NULL,
           claimed_at = NULL,
           lease_expires_at = NULL,
           block_reason = NULL,
           block_waiting_on = NULL,
           shelved_at = NULL,
           shelved_reason = NULL,
           updated_at = ?
       WHERE id = ?
         AND status NOT IN ('done', 'failed')
         AND merged_into IS NULL`,
    )
    .bind(now, actor.id, target.id, closeNote, now, source.id)
    .run();

  if ((updateRes.meta.changes ?? 0) === 0) {
    const latest = await getJobRowOrThrow(db, source.id);
    throw new HubError(
      "INVALID_STATE",
      `Source job '${source.id}' cannot be merged in status '${latest.status}'`,
      409,
    );
  }

  // Execute event & audit inserts unconditionally after verified UPDATE (no fragile chained changes())
  await db.batch([
    buildJobEventStatement(db, {
      jobId: source.id,
      actor: actor.id,
      eventType: "merge",
      title: `已合并至 ${target.id}`,
      content: closeNote,
      meta: { target_job_id: target.id },
      createdAt: now,
    }),
    buildJobEventStatement(db, {
      jobId: target.id,
      actor: actor.id,
      eventType: "merged_from",
      title: `合并来源 ${source.id}`,
      content: `${source.title}${note ? ` — ${note}` : ""}`,
      meta: { source_job_id: source.id },
      createdAt: now,
    }),
    buildAuditEventStatement(db, {
      jobId: source.id,
      actor: actor.id,
      action: "merge",
      payload: {
        from_status: source.status,
        to_status: "done",
        closed_via: "merged",
        merged_into: target.id,
        target_job_id: target.id,
        reason: "merged",
      },
      at: now,
    }),
    buildAuditEventStatement(db, {
      jobId: target.id,
      actor: actor.id,
      action: "merged_from",
      payload: {
        source_job_id: source.id,
        reason: "merged",
      },
      at: now,
    }),
  ]);

  const [updatedSource, updatedTarget, srcEvents, tgtEvents] = await Promise.all([
    getJobRowOrThrow(db, source.id),
    getJobRowOrThrow(db, target.id),
    getJobEvents(db, source.id),
    getJobEvents(db, target.id),
  ]);
  return {
    source: formatJobRow(updatedSource, undefined, srcEvents),
    target: formatJobRow(updatedTarget, undefined, tgtEvents),
  };
}
