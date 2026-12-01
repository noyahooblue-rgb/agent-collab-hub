import { buildAuditEventStatement } from "./audit.ts";
import type { Env, JobPriority, PatrolCategory, PatrolStrategyBucket } from "./types.ts";
import { generateJobId, nowIso } from "./utils.ts";

export const WEBHOOK_SIGNATURE_PREFIX = "sha256=";

export interface WebhookNotificationPayload {
  event: "patrol.alert" | "patrol.recovery";
  delivery_id: string;
  sent_at: string;
  category: PatrolCategory;
  strategy_bucket: PatrolStrategyBucket;
  entity_key: string;
  job_id: string | null;
  priority: JobPriority;
  summary: string;
  project?: string | null;
  milestone?: string | null;
  status?: string | null;
  to_member?: string | null;
  to_role?: string | null;
  claimed_by?: string | null;
  lease_expires_at?: string | null;
  block_reason?: string | null;
  block_waiting_on?: string | null;
}

export type WebhookVerifyResult =
  | { ok: true; timestamp: number }
  | {
      ok: false;
      reason:
        | "missing_headers"
        | "invalid_timestamp"
        | "timestamp_expired"
        | "invalid_signature_format"
        | "signature_mismatch";
    };

export interface WebhookDeliveryResult {
  status: "delivered" | "failed" | "skipped_unconfigured" | "skipped_missing_secret";
  delivery_id: string;
  attempts: number;
  status_code?: number;
  error?: string;
}

export function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return fallback;
  return parsed;
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  const bytes = new Uint8Array(sigBuffer);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bytesA = new TextEncoder().encode(a);
  const bytesB = new TextEncoder().encode(b);
  if (bytesA.length !== bytesB.length) return false;
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

export async function signWebhookPayload(
  rawBody: string,
  secret: string,
  timestampSeconds: number,
): Promise<string> {
  const digest = await hmacSha256Hex(secret, `${timestampSeconds}.${rawBody}`);
  return `${WEBHOOK_SIGNATURE_PREFIX}${digest}`;
}

export async function verifyWebhookSignature(input: {
  rawBody: string;
  secret: string;
  signatureHeader: string | null | undefined;
  timestampHeader: string | null | undefined;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): Promise<WebhookVerifyResult> {
  const sig = input.signatureHeader?.trim() ?? "";
  const tsRaw = input.timestampHeader?.trim() ?? "";
  if (!sig || !tsRaw) {
    return { ok: false, reason: "missing_headers" };
  }

  if (!/^\d+$/.test(tsRaw)) {
    return { ok: false, reason: "invalid_timestamp" };
  }
  const timestamp = Number(tsRaw);
  if (!Number.isSafeInteger(timestamp)) {
    return { ok: false, reason: "invalid_timestamp" };
  }

  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const toleranceSeconds = input.toleranceSeconds ?? 300;
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    return { ok: false, reason: "timestamp_expired" };
  }

  if (!/^sha256=[0-9a-f]{64}$/i.test(sig)) {
    return { ok: false, reason: "invalid_signature_format" };
  }

  const expected = await signWebhookPayload(input.rawBody, input.secret, timestamp);
  if (!timingSafeEqualString(sig.toLowerCase(), expected.toLowerCase())) {
    return { ok: false, reason: "signature_mismatch" };
  }

  return { ok: true, timestamp };
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function deliverWebhook(
  db: D1Database,
  env: Env,
  notification: Omit<WebhookNotificationPayload, "delivery_id" | "sent_at">,
  nowIsoStr: string = nowIso(),
  fetchImpl: typeof fetch = fetch,
): Promise<WebhookDeliveryResult> {
  const deliveryId = `wh_${generateJobId()}`;
  const webhookUrl = env.WEBHOOK_URL?.trim() ?? "";
  if (!webhookUrl) {
    return { status: "skipped_unconfigured", delivery_id: deliveryId, attempts: 0 };
  }

  const webhookSecret = env.WEBHOOK_SECRET?.trim() ?? "";
  if (!webhookSecret) {
    await buildAuditEventStatement(db, {
      jobId: notification.job_id,
      actor: "patrol",
      action: "webhook_misconfigured",
      payload: {
        delivery_id: deliveryId,
        event: notification.event,
        entity_key: notification.entity_key,
        category: notification.category,
        reason: "missing_webhook_secret",
      },
      at: nowIsoStr,
    }).run();
    return {
      status: "skipped_missing_secret",
      delivery_id: deliveryId,
      attempts: 0,
      error: "WEBHOOK_SECRET is required when WEBHOOK_URL is configured",
    };
  }

  const maxRetries = parseNonNegativeInt(env.WEBHOOK_MAX_RETRIES, 2);
  const retryDelayMs = parseNonNegativeInt(env.WEBHOOK_RETRY_DELAY_MS, 200);
  const totalAttempts = 1 + maxRetries;

  const fullPayload: WebhookNotificationPayload = {
    ...notification,
    delivery_id: deliveryId,
    sent_at: nowIsoStr,
  };
  const rawBody = JSON.stringify(fullPayload);
  const timestampSeconds = Math.floor(Date.parse(nowIsoStr) / 1000);
  const signature = await signWebhookPayload(rawBody, webhookSecret, timestampSeconds);

  let lastStatusCode: number | undefined;
  let lastError = "Unknown webhook delivery error";

  for (let attempt = 1; attempt <= totalAttempts; attempt++) {
    lastStatusCode = undefined;
    try {
      const response = await fetchImpl(webhookUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=utf-8",
          "x-hub-event": notification.event,
          "x-hub-delivery": deliveryId,
          "x-hub-timestamp": String(timestampSeconds),
          "x-hub-signature": signature,
        },
        body: rawBody,
      });

      if (response.ok) {
        const at = nowIsoStr;
        await db.batch([
          db
            .prepare(
              `INSERT INTO webhook_health (id, consecutive_failures, last_error, last_failure_at, last_success_at, updated_at)
               VALUES (1, 0, NULL, NULL, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 consecutive_failures = 0,
                 last_error = NULL,
                 last_success_at = excluded.last_success_at,
                 updated_at = excluded.updated_at`,
            )
            .bind(at, at),
          buildAuditEventStatement(db, {
            jobId: notification.job_id,
            actor: "patrol",
            action: "webhook_delivered",
            payload: {
              delivery_id: deliveryId,
              event: notification.event,
              entity_key: notification.entity_key,
              category: notification.category,
              attempt,
              status_code: response.status,
            },
            at,
          }),
        ]);
        return {
          status: "delivered",
          delivery_id: deliveryId,
          attempts: attempt,
          status_code: response.status,
        };
      }

      lastStatusCode = response.status;
      lastError = `HTTP ${response.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Network error";
    }

    if (attempt < totalAttempts) {
      await buildAuditEventStatement(db, {
        jobId: notification.job_id,
        actor: "patrol",
        action: "webhook_retry",
        payload: {
          delivery_id: deliveryId,
          event: notification.event,
          entity_key: notification.entity_key,
          category: notification.category,
          attempt,
          max_retries: maxRetries,
          status_code: lastStatusCode ?? null,
          error: lastError,
        },
        at: nowIsoStr,
      }).run();
      await delay(retryDelayMs);
    }
  }

  // Final failure after exhausting bounded retries
  await db.batch([
    db
      .prepare(
        `INSERT INTO webhook_health (id, consecutive_failures, last_error, last_failure_at, last_success_at, updated_at)
         VALUES (1, 1, ?, ?, NULL, ?)
         ON CONFLICT(id) DO UPDATE SET
           consecutive_failures = consecutive_failures + 1,
           last_error = excluded.last_error,
           last_failure_at = excluded.last_failure_at,
           updated_at = excluded.updated_at`,
      )
      .bind(lastError, nowIsoStr, nowIsoStr),
    buildAuditEventStatement(db, {
      jobId: notification.job_id,
      actor: "patrol",
      action: "webhook_failed",
      payload: {
        delivery_id: deliveryId,
        event: notification.event,
        entity_key: notification.entity_key,
        category: notification.category,
        attempts: totalAttempts,
        max_retries: maxRetries,
        status_code: lastStatusCode ?? null,
        error: lastError,
      },
      at: nowIsoStr,
    }),
  ]);

  return {
    status: "failed",
    delivery_id: deliveryId,
    attempts: totalAttempts,
    status_code: lastStatusCode,
    error: lastError,
  };
}
