export interface AuditEventInput {
  jobId: string | null;
  actor: string;
  action: string;
  payload?: Record<string, unknown>;
  at: string;
}

// Fields that must never be stored in audit_events.payload per design.md §3
const REDACTED_AUDIT_KEYS = new Set(["details", "result_text", "token", "raw_token"]);

function sanitizeAuditPayload(payload?: Record<string, unknown>): string {
  if (!payload) return "{}";
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(payload)) {
    if (REDACTED_AUDIT_KEYS.has(key)) continue;
    if (value !== undefined) {
      clean[key] = value;
    }
  }
  return JSON.stringify(clean);
}

export function buildAuditEventStatement(
  db: D1Database,
  event: AuditEventInput,
  onlyIfPreviousChanged = false,
): D1PreparedStatement {
  const payloadJson = sanitizeAuditPayload(event.payload);
  if (onlyIfPreviousChanged) {
    return db
      .prepare(
        `INSERT INTO audit_events (job_id, actor, action, payload, at)
         SELECT ?, ?, ?, ?, ?
         WHERE changes() > 0`,
      )
      .bind(event.jobId, event.actor, event.action, payloadJson, event.at);
  }
  return db
    .prepare(
      `INSERT INTO audit_events (job_id, actor, action, payload, at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(event.jobId, event.actor, event.action, payloadJson, event.at);
}

export async function appendAuditEvent(db: D1Database, event: AuditEventInput): Promise<void> {
  await buildAuditEventStatement(db, event).run();
}

export interface EtaHistoryInput {
  jobId: string;
  oldEta: string;
  reason: string;
  changedAt: string;
  changedBy: string;
}

export function buildEtaHistoryStatement(
  db: D1Database,
  entry: EtaHistoryInput,
  onlyIfPreviousChanged = false,
): D1PreparedStatement {
  if (onlyIfPreviousChanged) {
    return db
      .prepare(
        `INSERT INTO eta_history (job_id, eta, reason, changed_at, changed_by)
         SELECT ?, ?, ?, ?, ?
         WHERE changes() > 0`,
      )
      .bind(entry.jobId, entry.oldEta, entry.reason, entry.changedAt, entry.changedBy);
  }
  return db
    .prepare(
      `INSERT INTO eta_history (job_id, eta, reason, changed_at, changed_by)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(entry.jobId, entry.oldEta, entry.reason, entry.changedAt, entry.changedBy);
}

export async function appendEtaHistory(db: D1Database, entry: EtaHistoryInput): Promise<void> {
  await buildEtaHistoryStatement(db, entry).run();
}
