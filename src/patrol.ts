import { buildAuditEventStatement } from "./audit.ts";
import { formatPublicWebhookAlertSummary } from "./space-privacy.ts";
import type {
  Env,
  JobPriority,
  JobRow,
  PatrolCategory,
  PatrolStateRow,
  PatrolStrategyBucket,
  WebhookHealthRow,
} from "./types.ts";
import { nowIso } from "./utils.ts";
import { deliverWebhook, parseNonNegativeInt } from "./webhook.ts";

export interface PatrolConfig {
  queueHeldMinutes: number;
  stuckBlockedMinutes: number;
  approvalMinutes: number;
  approvalTargets: string[];
  deliveryFailThreshold: number;
  failureWindowMinutes: number;
  nightStartHour: number;
  nightEndHour: number;
  timeZone: string;
}

export interface PatrolAlertCandidate {
  entity_key: string;
  job_id: string | null;
  category: PatrolCategory;
  strategy_bucket: PatrolStrategyBucket;
  priority: JobPriority;
  summary: string;
  job?: Pick<
    JobRow,
    | "project"
    | "milestone"
    | "status"
    | "to_member"
    | "to_role"
    | "claimed_by"
    | "lease_expires_at"
    | "block_reason"
    | "block_waiting_on"
  >;
}

export interface PatrolRunSummary {
  run_at: string;
  quiet_hours: boolean;
  detected: number;
  alerted: number;
  deduplicated: number;
  suppressed_night: number;
  recovered: number;
  webhook_deliveries: number;
  webhook_failures: number;
}

function parsePositiveNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

function parseNonNegativeNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return parsed;
}

function parseHour(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 23) return fallback;
  return parsed;
}

export function parsePatrolConfig(env: Env): PatrolConfig {
  const targetsRaw = env.PATROL_APPROVAL_TARGETS ?? "user,approver,reviewer,architect";
  const approvalTargets = targetsRaw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);

  return {
    queueHeldMinutes: parsePositiveNumber(env.PATROL_QUEUE_HELD_MINUTES, 30),
    stuckBlockedMinutes: parseNonNegativeNumber(env.PATROL_STUCK_BLOCKED_MINUTES, 0),
    approvalMinutes: parseNonNegativeNumber(env.PATROL_APPROVAL_MINUTES, 0),
    approvalTargets,
    deliveryFailThreshold: Math.max(1, parseNonNegativeInt(env.PATROL_DELIVERY_FAIL_THRESHOLD, 3)),
    failureWindowMinutes: parsePositiveNumber(env.PATROL_FAILURE_WINDOW_MINUTES, 60),
    nightStartHour: parseHour(env.NIGHT_START_HOUR, 23),
    nightEndHour: parseHour(env.NIGHT_END_HOUR, 8),
    timeZone: env.TIMEZONE?.trim() || "UTC",
  };
}

export function categoryToStrategyBucket(category: PatrolCategory): PatrolStrategyBucket {
  switch (category) {
    case "awaiting_approval":
    case "duplicate_candidate":
      return "needs_decision";
    case "queue_held":
      return "waiting_too_long";
    case "stuck":
    case "delivery_failing":
      return "stuck";
  }
}

export function normalizeTitleForDedup(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .trim();
}

/**
 * Character-bigram Sorensen-Dice similarity (0..1), works for both CJK and Latin titles.
 */
export function computeTitleSimilarity(a: string, b: string): number {
  const na = normalizeTitleForDedup(a);
  const nb = normalizeTitleForDedup(b);
  if (na.length < 4 || nb.length < 4) return 0;
  if (na === nb) return 1;

  const bigrams = (s: string): Map<string, number> => {
    const map = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const gram = s.slice(i, i + 2);
      map.set(gram, (map.get(gram) ?? 0) + 1);
    }
    return map;
  };

  const mapA = bigrams(na);
  const mapB = bigrams(nb);
  let overlap = 0;
  for (const [gram, countA] of mapA.entries()) {
    const countB = mapB.get(gram) ?? 0;
    overlap += Math.min(countA, countB);
  }
  const total = na.length - 1 + (nb.length - 1);
  return total > 0 ? (2 * overlap) / total : 0;
}

export function getLocalHour(isoTimestamp: string, timeZone: string): number {
  const date = new Date(isoTimestamp);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "numeric",
      hour12: false,
    }).formatToParts(date);
    const hourValue = parts.find((p) => p.type === "hour")?.value;
    if (hourValue !== undefined) {
      const hour = Number(hourValue);
      if (Number.isFinite(hour)) {
        return hour === 24 ? 0 : hour;
      }
    }
  } catch {
    // Fall back to UTC if an unsupported timezone string is provided
  }
  return date.getUTCHours();
}

export function isQuietHours(
  isoTimestamp: string,
  timeZone: string,
  nightStartHour: number,
  nightEndHour: number,
): boolean {
  if (nightStartHour === nightEndHour) return false;
  const hour = getLocalHour(isoTimestamp, timeZone);
  if (nightStartHour > nightEndHour) {
    return hour >= nightStartHour || hour < nightEndHour;
  }
  return hour >= nightStartHour && hour < nightEndHour;
}

function elapsedMinutes(sinceIso: string, nowIsoStr: string): number {
  const diffMs = Date.parse(nowIsoStr) - Date.parse(sinceIso);
  if (!Number.isFinite(diffMs)) return 0;
  return diffMs / 60_000;
}

function matchesApprovalTarget(value: string | null, targets: readonly string[]): boolean {
  if (!value) return false;
  return targets.includes(value.trim().toLowerCase());
}

export function evaluatePatrolAlerts(
  jobs: readonly JobRow[],
  webhookHealth: WebhookHealthRow | null,
  config: PatrolConfig,
  nowIsoStr: string,
): PatrolAlertCandidate[] {
  const candidates: PatrolAlertCandidate[] = [];
  const recentFailedJobs: JobRow[] = [];

  for (const job of jobs) {
    if (job.status === "failed") {
      if (elapsedMinutes(job.updated_at, nowIsoStr) <= config.failureWindowMinutes) {
        recentFailedJobs.push(job);
      }
      continue;
    }
    if (job.status === "done") continue;
    if (job.shelved_at) continue;

    const jobMeta = {
      project: job.project,
      milestone: job.milestone,
      status: job.status,
      to_member: job.to_member,
      to_role: job.to_role,
      claimed_by: job.claimed_by,
      lease_expires_at: job.lease_expires_at,
      block_reason: job.block_reason,
      block_waiting_on: job.block_waiting_on,
    };

    const waitingMins = elapsedMinutes(job.updated_at, nowIsoStr);

    // 1. stuck: blocked OR in_progress with expired/missing lease
    if (job.status === "blocked" && waitingMins >= config.stuckBlockedMinutes) {
      candidates.push({
        entity_key: job.id,
        job_id: job.id,
        category: "stuck",
        strategy_bucket: categoryToStrategyBucket("stuck"),
        priority: job.priority,
        summary: `Job '${job.id}' is blocked: ${job.block_reason ?? "unspecified"} (waiting on ${job.block_waiting_on ?? "unknown"})`,
        job: jobMeta,
      });
    } else if (
      job.status === "in_progress" &&
      (!job.claimed_by || !job.lease_expires_at || job.lease_expires_at < nowIsoStr)
    ) {
      candidates.push({
        entity_key: job.id,
        job_id: job.id,
        category: "stuck",
        strategy_bucket: categoryToStrategyBucket("stuck"),
        priority: job.priority,
        summary: `Job '${job.id}' lease expired (${job.lease_expires_at ?? "none"}) while held by '${job.claimed_by ?? "none"}'`,
        job: jobMeta,
      });
    }

    // 2. awaiting_approval: ruling_request OR blocked waiting on an approval/decision target
    const isApprovalJob =
      job.type === "ruling_request" ||
      (job.status === "blocked" && matchesApprovalTarget(job.block_waiting_on, config.approvalTargets));
    if (isApprovalJob && waitingMins >= config.approvalMinutes) {
      candidates.push({
        entity_key: job.id,
        job_id: job.id,
        category: "awaiting_approval",
        strategy_bucket: categoryToStrategyBucket("awaiting_approval"),
        priority: job.priority,
        summary: `Job '${job.id}' is awaiting approval/decision (${job.type}, waiting ${Math.floor(waitingMins)}m)`,
        job: jobMeta,
      });
    }

    // 3. queue_held: queued or acknowledged waiting longer than threshold (task only; delivery/receipt/notice never red-light)
    if (
      (job.status === "queued" || job.status === "acknowledged") &&
      job.type === "task" &&
      waitingMins >= config.queueHeldMinutes
    ) {
      const target = job.to_member ?? job.to_role ?? "unassigned";
      candidates.push({
        entity_key: job.id,
        job_id: job.id,
        category: "queue_held",
        strategy_bucket: categoryToStrategyBucket("queue_held"),
        priority: job.priority,
        summary: `Job '${job.id}' held in '${job.status}' for ${Math.floor(waitingMins)}m waiting on '${target}'`,
        job: jobMeta,
      });
    }
  }

  // 5. duplicate_candidate: open root non-shelved jobs in same project with similar titles (alert only, never auto-merge)
  const openByProject = new Map<string, JobRow[]>();
  for (const job of jobs) {
    if (job.status === "done" || job.status === "failed") continue;
    if (job.shelved_at || job.merged_into || job.reply_to !== null) continue;
    const proj = job.project?.trim();
    if (!proj) continue;
    const list = openByProject.get(proj) ?? [];
    list.push(job);
    openByProject.set(proj, list);
  }

  for (const [proj, projJobs] of openByProject.entries()) {
    if (projJobs.length < 2) continue;
    for (let i = 0; i < projJobs.length; i++) {
      for (let j = i + 1; j < projJobs.length; j++) {
        const a = projJobs[i]!;
        const b = projJobs[j]!;
        const sim = computeTitleSimilarity(a.title, b.title);
        if (sim >= 0.65) {
          const sortedIds = [a.id, b.id].sort();
          const pct = Math.round(sim * 100);
          candidates.push({
            entity_key: `dup:${sortedIds[0]}:${sortedIds[1]}`,
            job_id: b.id,
            category: "duplicate_candidate",
            strategy_bucket: categoryToStrategyBucket("duplicate_candidate"),
            priority: "normal",
            summary: `Possible duplicate tasks in '${proj}': '${sortedIds[0]}' and '${sortedIds[1]}' (${pct}% title similarity; manual merge_task required)`,
          });
        }
      }
    }
  }

  // 4. delivery_failing: consecutive outbound webhook failures OR repeated recent failed jobs
  if (webhookHealth && webhookHealth.consecutive_failures >= config.deliveryFailThreshold) {
    candidates.push({
      entity_key: "webhook:outbound",
      job_id: null,
      category: "delivery_failing",
      strategy_bucket: categoryToStrategyBucket("delivery_failing"),
      priority: "urgent",
      summary: formatPublicWebhookAlertSummary(
        webhookHealth.consecutive_failures,
        webhookHealth.last_error,
      ),
    });
  }

  if (recentFailedJobs.length >= config.deliveryFailThreshold) {
    const anyUrgent = recentFailedJobs.some((j) => j.priority === "urgent");
    candidates.push({
      entity_key: "queue:delivery_failures",
      job_id: null,
      category: "delivery_failing",
      strategy_bucket: categoryToStrategyBucket("delivery_failing"),
      priority: anyUrgent ? "urgent" : "normal",
      summary: `${recentFailedJobs.length} failed deliveries/jobs recorded within the last ${config.failureWindowMinutes}m`,
    });
  }

  return candidates;
}

function stateKey(entityKey: string, category: PatrolCategory): string {
  return `${entityKey}::${category}`;
}

export async function runPatrol(
  env: Env,
  options: { now?: string; fetchImpl?: typeof fetch } = {},
): Promise<PatrolRunSummary> {
  const now = options.now ?? nowIso();
  const fetchImpl = options.fetchImpl ?? fetch;
  const config = parsePatrolConfig(env);
  const quietHours = isQuietHours(now, config.timeZone, config.nightStartHour, config.nightEndHour);

  const [jobsRes, healthRow, activeStatesRes] = await Promise.all([
    env.DB.prepare(
      "SELECT * FROM jobs WHERE status IN ('queued', 'acknowledged', 'in_progress', 'blocked', 'failed')",
    ).all<JobRow>(),
    env.DB.prepare("SELECT * FROM webhook_health WHERE id = 1 LIMIT 1").first<WebhookHealthRow>(),
    env.DB.prepare("SELECT * FROM patrol_state WHERE state = 'active'").all<PatrolStateRow>(),
  ]);

  const jobs = jobsRes.results ?? [];
  const activeStates = activeStatesRes.results ?? [];
  const existingMap = new Map<string, PatrolStateRow>();
  for (const row of activeStates) {
    existingMap.set(stateKey(row.entity_key, row.category), row);
  }

  const candidates = evaluatePatrolAlerts(jobs, healthRow ?? null, config, now);
  const currentKeys = new Set<string>();

  const summary: PatrolRunSummary = {
    run_at: now,
    quiet_hours: quietHours,
    detected: candidates.length,
    alerted: 0,
    deduplicated: 0,
    suppressed_night: 0,
    recovered: 0,
    webhook_deliveries: 0,
    webhook_failures: 0,
  };

  for (const candidate of candidates) {
    const key = stateKey(candidate.entity_key, candidate.category);
    currentKeys.add(key);

    const existing = existingMap.get(key);
    const firstDetectedAt = existing ? existing.first_detected_at : now;
    let notifiedAt = existing?.notified_at ?? null;

    if (notifiedAt !== null) {
      // Already alerted during this active episode -> deduplicate
      summary.deduplicated += 1;
      await env.DB.prepare(
        `UPDATE patrol_state
         SET priority = ?, summary = ?, last_seen_at = ?
         WHERE entity_key = ? AND category = ?`,
      )
        .bind(candidate.priority, candidate.summary, now, candidate.entity_key, candidate.category)
        .run();
      continue;
    }

    if (quietHours && candidate.priority !== "urgent") {
      // Night rule: suppress non-urgent pushes, keep notified_at NULL so daytime patrol delivers if still active
      summary.suppressed_night += 1;
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO patrol_state (
             entity_key, category, state, priority, summary,
             notified_at, first_detected_at, last_seen_at, resolved_at
           ) VALUES (?, ?, 'active', ?, ?, NULL, ?, ?, NULL)
           ON CONFLICT(entity_key, category) DO UPDATE SET
             state = 'active',
             priority = excluded.priority,
             summary = excluded.summary,
             notified_at = NULL,
             first_detected_at = ?,
             last_seen_at = excluded.last_seen_at,
             resolved_at = NULL`,
        ).bind(
          candidate.entity_key,
          candidate.category,
          candidate.priority,
          candidate.summary,
          firstDetectedAt,
          now,
          firstDetectedAt,
        ),
        buildAuditEventStatement(env.DB, {
          jobId: candidate.job_id,
          actor: "patrol",
          action: "patrol_suppressed_night",
          payload: {
            entity_key: candidate.entity_key,
            category: candidate.category,
            strategy_bucket: candidate.strategy_bucket,
            priority: candidate.priority,
            timezone: config.timeZone,
          },
          at: now,
        }),
      ]);
      continue;
    }

    // Attempt outbound webhook (avoid self-referential loop when webhook itself is failing)
    let deliverySucceededOrUnconfigured = true;
    if (candidate.entity_key !== "webhook:outbound") {
      const deliveryRes = await deliverWebhook(
        env.DB,
        env,
        {
          event: "patrol.alert",
          category: candidate.category,
          strategy_bucket: candidate.strategy_bucket,
          entity_key: candidate.entity_key,
          job_id: candidate.job_id,
          priority: candidate.priority,
          summary: candidate.summary,
          ...(candidate.job ?? {}),
        },
        now,
        fetchImpl,
      );
      if (deliveryRes.status === "delivered") {
        summary.webhook_deliveries += 1;
      } else if (
        deliveryRes.status === "failed" ||
        deliveryRes.status === "skipped_missing_secret"
      ) {
        summary.webhook_failures += 1;
        deliverySucceededOrUnconfigured = false;
      }
    }

    if (deliverySucceededOrUnconfigured) {
      notifiedAt = now;
      summary.alerted += 1;
    }

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO patrol_state (
           entity_key, category, state, priority, summary,
           notified_at, first_detected_at, last_seen_at, resolved_at
         ) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(entity_key, category) DO UPDATE SET
           state = 'active',
           priority = excluded.priority,
           summary = excluded.summary,
           notified_at = excluded.notified_at,
           first_detected_at = ?,
           last_seen_at = excluded.last_seen_at,
           resolved_at = NULL`,
      ).bind(
        candidate.entity_key,
        candidate.category,
        candidate.priority,
        candidate.summary,
        notifiedAt,
        firstDetectedAt,
        now,
        firstDetectedAt,
      ),
      buildAuditEventStatement(env.DB, {
        jobId: candidate.job_id,
        actor: "patrol",
        action: "patrol_alert",
        payload: {
          entity_key: candidate.entity_key,
          category: candidate.category,
          strategy_bucket: candidate.strategy_bucket,
          priority: candidate.priority,
          notified: notifiedAt !== null,
        },
        at: now,
      }),
    ]);
  }

  // Resolve previously active alerts whose condition has cleared
  for (const prev of activeStates) {
    const key = stateKey(prev.entity_key, prev.category);
    if (currentKeys.has(key)) continue;

    const jobId =
      prev.entity_key === "webhook:outbound" || prev.entity_key === "queue:delivery_failures"
        ? null
        : prev.entity_key;
    const strategyBucket = categoryToStrategyBucket(prev.category);

    await env.DB.prepare(
      `UPDATE patrol_state
       SET state = 'resolved', last_seen_at = ?, resolved_at = ?
       WHERE entity_key = ? AND category = ?`,
    )
      .bind(now, now, prev.entity_key, prev.category)
      .run();

    if (prev.notified_at !== null) {
      if (quietHours && prev.priority !== "urgent") {
        summary.suppressed_night += 1;
        await buildAuditEventStatement(env.DB, {
          jobId,
          actor: "patrol",
          action: "patrol_recovery_suppressed_night",
          payload: {
            entity_key: prev.entity_key,
            category: prev.category,
            priority: prev.priority,
          },
          at: now,
        }).run();
      } else {
        const recoveryRes = await deliverWebhook(
          env.DB,
          env,
          {
            event: "patrol.recovery",
            category: prev.category,
            strategy_bucket: strategyBucket,
            entity_key: prev.entity_key,
            job_id: jobId,
            priority: prev.priority,
            summary: `Recovered: ${prev.category} on '${prev.entity_key}'`,
          },
          now,
          fetchImpl,
        );
        if (recoveryRes.status === "delivered") {
          summary.webhook_deliveries += 1;
        } else if (recoveryRes.status === "failed") {
          summary.webhook_failures += 1;
        }
        summary.recovered += 1;
        await buildAuditEventStatement(env.DB, {
          jobId,
          actor: "patrol",
          action: "patrol_recovery",
          payload: {
            entity_key: prev.entity_key,
            category: prev.category,
            strategy_bucket: strategyBucket,
            priority: prev.priority,
          },
          at: now,
        }).run();
      }
    } else {
      await buildAuditEventStatement(env.DB, {
        jobId,
        actor: "patrol",
        action: "patrol_resolved",
        payload: {
          entity_key: prev.entity_key,
          category: prev.category,
          notified_before_resolve: false,
        },
        at: now,
      }).run();
    }
  }

  // Record patrol heartbeat on webhook_health single row (migration 0004)
  await env.DB.prepare(
    `INSERT INTO webhook_health (id, consecutive_failures, last_patrol_at, updated_at)
     VALUES (1, 0, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       last_patrol_at = excluded.last_patrol_at,
       updated_at = excluded.updated_at`,
  )
    .bind(now, now)
    .run();

  return summary;
}
