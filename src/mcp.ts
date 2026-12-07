import {
  acceptTask,
  acknowledgeTask,
  closeTask,
  getTaskResult,
  listTasks,
  mergeTask,
  reassignTask,
  reopenTask,
  replyTask,
  startTask,
  submitTask,
  updateTaskProgress,
} from "./jobs.ts";
import { buildMcpBoardSummary } from "./space.ts";
import {
  HubError,
  JOB_EVENT_TYPES,
  JOB_PRIORITIES,
  JOB_STATUSES,
  JOB_TYPES,
  type Env,
  type Member,
} from "./types.ts";

interface JsonRpcRequest {
  jsonrpc: string;
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST_PROTOCOL_VERSION = "2025-03-26";

export const MCP_TOOLS = [
  {
    name: "submit_task",
    description:
      "Submit a new task or message to the collaboration queue. The server stamps from_member from the authenticated token.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1 },
        details: { type: "string", minLength: 1 },
        links: { type: "array", items: { type: "string" } },
        project: { type: "string" },
        milestone: { type: "string" },
        to_member: { type: "string" },
        to_role: { type: "string" },
        type: { type: "string", enum: [...JOB_TYPES] },
        priority: { type: "string", enum: [...JOB_PRIORITIES] },
        auto_ok: {
          description:
            "Server-enforced auto-execution flag (boolean or 0/1). Only members listed in AUTO_OK_MEMBERS may set; fails closed (403) when unset or unauthorized.",
          type: ["boolean", "integer"],
        },
        steps: { type: "array", items: { type: "string", minLength: 1 } },
        current_step: { type: "integer", minimum: 0 },
        eta: { type: "string" },
        acceptance_criteria: { type: "string" },
        reply_to: { type: "string" },
      },
      required: ["title", "details"],
    },
  },
  {
    name: "reply_task",
    description:
      "Append an in-ticket event/comment (reply, delivery, rework, question, forward) to an existing job without spawning a new job row.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1 },
        title: { type: "string" },
        details: { type: "string", minLength: 1 },
        event_type: { type: "string", enum: [...JOB_EVENT_TYPES] },
        type: { type: "string", enum: [...JOB_EVENT_TYPES] },
        links: { type: "array", items: { type: "string" } },
        to_member: { type: "string" },
        to_role: { type: "string" },
      },
      required: ["job_id", "details"],
    },
  },
  {
    name: "list_tasks",
    description:
      "List tasks/messages newest first with optional filters. Use mine=true and open=true to fetch your active todo list.",
    inputSchema: {
      type: "object",
      properties: {
        mine: { type: "boolean" },
        open: { type: "boolean" },
        my_turn: { type: "boolean" },
        status: { type: "string", enum: [...JOB_STATUSES] },
        type: { type: "string", enum: [...JOB_TYPES] },
        project: { type: "string" },
        milestone: { type: "string" },
        from_member: { type: "string" },
        to_member: { type: "string" },
        to_role: { type: "string" },
        auto_ok: { type: ["boolean", "integer"] },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
    },
  },
  {
    name: "get_task_result",
    description: "Read a single task/message in full by job_id, including eta_history.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1 },
      },
      required: ["job_id"],
    },
  },
  {
    name: "acknowledge_task",
    description: "Acknowledge receipt of a message addressed to you (queued -> acknowledged).",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1 },
      },
      required: ["job_id"],
    },
  },
  {
    name: "start_task",
    description:
      "Atomically claim a task under a lease (queued/acknowledged -> in_progress), renew your lease, or take over an expired lease.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1 },
        milestone: { type: "string" },
        via: {
          description:
            "Claim mode: 'manual' (default) or 'auto' (unattended claim, subject to AUTO_MODE, auto_ok, AUTO_DAILY_LIMIT, and AUTO_LEASE_MINUTES).",
          type: "string",
          enum: ["manual", "auto"],
        },
      },
      required: ["job_id"],
    },
  },
  {
    name: "update_task_progress",
    description:
      "Update step progress, ETA (preserving eta_history with reason), milestone, or block/unblock a task. Renews active lease.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1 },
        current_step: { type: "integer", minimum: 0 },
        eta: { type: "string" },
        eta_reason: { type: "string" },
        milestone: { type: "string" },
        block_reason: { type: "string" },
        block_waiting_on: { type: "string" },
        unblock: { type: "boolean" },
        shelved: {
          type: "boolean",
          description:
            "Set true to shelve an open job (authorized members only via SHELVE_ALLOWED_MEMBERS), or false to unshelve.",
        },
        shelved_reason: {
          type: "string",
          description: "Optional queue-internal reason when shelving a job (never exposed in space/board APIs).",
        },
      },
      required: ["job_id"],
    },
  },
  {
    name: "close_task",
    description: "Close an open task (addressed recipient, active lease holder, or submitter/from_member -> done).",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1 },
        note: { type: "string" },
      },
      required: ["job_id"],
    },
  },
  {
    name: "accept_task",
    description: "Accept and immediately close an open task as done (verifier/from_member or addressed reviewer).",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1 },
        note: { type: "string" },
        links: { type: "array", items: { type: "string" } },
      },
      required: ["job_id"],
    },
  },
  {
    name: "reopen_task",
    description: "Reopen a closed task (done/failed -> in_progress) with a reason and optional reassignment.",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1 },
        reason: { type: "string", minLength: 1 },
        to_member: { type: "string" },
        to_role: { type: "string" },
        links: { type: "array", items: { type: "string" } },
      },
      required: ["job_id", "reason"],
    },
  },
  {
    name: "reassign_task",
    description: "Reassign an open task to another member or role (releases active lease if reassigned away from holder).",
    inputSchema: {
      type: "object",
      properties: {
        job_id: { type: "string", minLength: 1 },
        to_member: { type: "string" },
        to_role: { type: "string" },
        reason: { type: "string" },
      },
      required: ["job_id"],
    },
  },
  {
    name: "merge_task",
    description: "Merge a duplicate open task into a target task (closes source as done with merged_into link; preserves all data).",
    inputSchema: {
      type: "object",
      properties: {
        source_job_id: { type: "string", minLength: 1 },
        target_job_id: { type: "string", minLength: 1 },
        note: { type: "string" },
      },
      required: ["source_job_id", "target_job_id"],
    },
  },
  {
    name: "get_board_summary",
    description: "Read per-project board overview (open tasks, assignee, waiting_on, blockers, stalled_days, and duplicate alerts).",
    inputSchema: {
      type: "object",
      properties: {
        project: { type: "string" },
      },
    },
  },
] as const;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

function rpcResult(id: string | number | null, result: unknown): Response {
  return jsonResponse({ jsonrpc: "2.0", id, result });
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
  httpStatus = 200,
): Response {
  return jsonResponse(
    {
      jsonrpc: "2.0",
      id,
      error: data !== undefined ? { code, message, data } : { code, message },
    },
    httpStatus,
  );
}

async function dispatchTool(
  env: Env,
  actor: Member,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (toolName) {
    case "submit_task":
      return submitTask(env.DB, env, actor, args);
    case "reply_task":
      return replyTask(env.DB, env, actor, args);
    case "list_tasks":
      return listTasks(env.DB, actor, args);
    case "get_task_result":
      return getTaskResult(env.DB, args);
    case "acknowledge_task":
      return acknowledgeTask(env.DB, actor, args);
    case "start_task":
      return startTask(env.DB, env, actor, args);
    case "update_task_progress":
      return updateTaskProgress(env.DB, env, actor, args);
    case "close_task":
      return closeTask(env.DB, actor, args);
    case "accept_task":
      return acceptTask(env.DB, actor, args);
    case "reopen_task":
      return reopenTask(env.DB, env, actor, args);
    case "reassign_task":
      return reassignTask(env.DB, actor, args);
    case "merge_task":
      return mergeTask(env.DB, actor, args);
    case "get_board_summary":
      return buildMcpBoardSummary(env, args);
    default:
      throw new HubError("NOT_FOUND", `Unknown tool '${toolName}'`, 404);
  }
}

export async function handleMcpRequest(
  request: Request,
  env: Env,
  actor: Member,
): Promise<Response> {
  let body: JsonRpcRequest;
  try {
    body = (await request.json()) as JsonRpcRequest;
  } catch {
    return rpcError(null, -32700, "Parse error: invalid JSON", undefined, 400);
  }

  if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return rpcError(body?.id ?? null, -32600, "Invalid JSON-RPC 2.0 request", undefined, 400);
  }

  const id = body.id ?? null;

  if (body.method === "notifications/initialized") {
    return new Response(null, { status: 202 });
  }

  if (body.method === "initialize") {
    const requestedVersion = (body.params as { protocolVersion?: string } | undefined)
      ?.protocolVersion;
    const protocolVersion =
      requestedVersion && SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
        ? requestedVersion
        : LATEST_PROTOCOL_VERSION;
    return rpcResult(id, {
      protocolVersion,
      capabilities: { tools: {} },
      serverInfo: {
        name: "agent-collab-hub",
        version: "0.1.0",
      },
      member: {
        id: actor.id,
        display_name: actor.display_name,
        roles: actor.roles,
        status: actor.status,
      },
    });
  }

  if (body.method === "ping") {
    return rpcResult(id, {});
  }

  if (body.method === "tools/list") {
    return rpcResult(id, { tools: MCP_TOOLS });
  }

  if (body.method === "tools/call") {
    const params = body.params ?? {};
    const toolName = params.name;
    if (typeof toolName !== "string" || toolName.length === 0) {
      return rpcError(id, -32602, "Missing tool name in params.name");
    }
    const toolArgs =
      params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
        ? (params.arguments as Record<string, unknown>)
        : {};

    try {
      const result = await dispatchTool(env, actor, toolName, toolArgs);
      return rpcResult(id, {
        content: [{ type: "text", text: JSON.stringify(result) }],
        isError: false,
      });
    } catch (err) {
      if (err instanceof HubError) {
        return rpcResult(id, {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error: err.code,
                message: err.message,
                ...(err.meta ? { details: err.meta } : {}),
              }),
            },
          ],
          isError: true,
        });
      }
      const message = err instanceof Error ? err.message : "Internal error";
      return rpcError(id, -32603, message);
    }
  }

  return rpcError(id, -32601, `Method not found: ${body.method}`);
}
