import { HubError, type JobStatus } from "./types.ts";

/**
 * Centralized server-enforced status transition table.
 * Every status mutation in the hub must pass through assertValidStatusTransition.
 */
export const ALLOWED_STATUS_TRANSITIONS: Readonly<Record<JobStatus, readonly JobStatus[]>> = {
  queued: ["acknowledged", "in_progress", "blocked", "done", "failed"],
  acknowledged: ["in_progress", "blocked", "done", "failed"],
  in_progress: ["queued", "in_progress", "blocked", "done", "failed"],
  blocked: ["queued", "in_progress", "done", "failed"],
  done: ["in_progress"],
  failed: ["in_progress"],
};

export function canTransitionStatus(from: JobStatus, to: JobStatus): boolean {
  return ALLOWED_STATUS_TRANSITIONS[from].includes(to);
}

export function assertValidStatusTransition(
  jobId: string,
  from: JobStatus,
  to: JobStatus,
  actionLabel?: string,
): void {
  if (!canTransitionStatus(from, to)) {
    throw new HubError(
      "INVALID_STATE",
      `Invalid status transition for job '${jobId}': '${from}' -> '${to}'${actionLabel ? ` (${actionLabel})` : ""}`,
      409,
      { job_id: jobId, from_status: from, to_status: to },
    );
  }
}
