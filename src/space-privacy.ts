const ALLOWED_AUDIT_PAYLOAD_KEYS = new Set<string>([
  "status",
  "from_status",
  "to_status",
  "type",
  "priority",
  "project",
  "milestone",
  "current_step",
  "steps_total",
  "eta",
  "claimed_by",
  "lease_expires_at",
  "via",
  "block_reason",
  "block_waiting_on",
  "shelved",
  "shelved_at",
  "entity_key",
  "category",
  "strategy_bucket",
  "notified",
  "notified_before_resolve",
  "timezone",
  "reply_to",
  "closed_via",
  "auto_ok",
  "merged_into",
  "source_job_id",
  "target_job_id",
  "event_type",
  "to_member",
  "to_role",
  "previous_to_member",
]);

const ALLOWED_AUDIT_REASON_ENUMS = new Set<string>([
  "lease_held_by_other",
  "expired_lease",
  "lease_expired",
  "manual",
  "auto",
  "reply_close",
  "timeout",
  "blocked",
  "recovered",
  "unconfigured",
  "already_closed",
  "missing_parent",
  "permission_denied",
  "shelved",
  "manual_claim",
  "merged",
  "reopen",
  "reassign",
  "accept",
  "duplicate_candidate",
]);

export function safeParseJsonObject(raw: string): Record<string, unknown> {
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

/**
 * Projects raw audit_events.payload into a strict public-safe whitelist.
 * Strips close_note, error, eta_reason, details, result_text, links, free-text reasons, etc.
 */
export function projectPublicAuditPayload(
  raw: string | Record<string, unknown>,
): Record<string, unknown> {
  const source = typeof raw === "string" ? safeParseJsonObject(raw) : raw;
  const projected: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (key === "reason") {
      if (typeof value === "string" && ALLOWED_AUDIT_REASON_ENUMS.has(value)) {
        projected.reason = value;
      }
      continue;
    }
    if (!ALLOWED_AUDIT_PAYLOAD_KEYS.has(key)) continue;
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      projected[key] = value;
    }
  }

  return projected;
}

/**
 * Classifies a raw webhook error string into a coarse HTTP status class without leaking raw text.
 */
export function classifyWebhookError(lastError: string | null | undefined): string {
  if (!lastError) return "delivery error";
  const httpMatch = lastError.match(/\bHTTP\s+([1-5])\d{2}\b/i) ?? lastError.match(/\b([45])\d{2}\b/);
  if (httpMatch && httpMatch[1]) {
    return `HTTP ${httpMatch[1]}xx`;
  }
  if (/timeout|timed out|abort/i.test(lastError)) {
    return "timeout";
  }
  if (/network|fetch|dns|connect/i.test(lastError)) {
    return "network error";
  }
  return "delivery error";
}

/**
 * Builds a public-safe summary for outbound webhook failure alerts (failure count + HTTP class only).
 */
export function formatPublicWebhookAlertSummary(
  consecutiveFailures: number,
  lastError?: string | null,
): string {
  const errorClass = classifyWebhookError(lastError);
  return `Outbound webhook failed ${consecutiveFailures} consecutive times (${errorClass})`;
}

/**
 * Sanitizes any existing patrol_state summary for webhook:outbound so pre-migration rows never leak raw errors.
 */
export function sanitizeSystemAlertSummary(entityKey: string, summary: string): string {
  if (entityKey !== "webhook:outbound") {
    return summary;
  }
  const countMatch = summary.match(/failed\s+(\d+)\s+consecutive\s+times/i) ?? summary.match(/(\d+)/);
  const count = countMatch && countMatch[1] ? Number(countMatch[1]) : 0;
  const errorClass = classifyWebhookError(summary);
  if (count > 0) {
    return `Outbound webhook failed ${count} consecutive times (${errorClass})`;
  }
  return `Outbound webhook delivery failing (${errorClass})`;
}
