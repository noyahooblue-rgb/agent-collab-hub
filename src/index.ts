import {
  authenticateBoardViewer,
  authenticateMember,
  extractBearerToken,
  extractMemberToken,
  isViewerOnlyMember,
} from "./auth.ts";
import { buildBoardData, parseBoardFilters } from "./board.ts";
import { handleMcpRequest } from "./mcp.ts";
import { runPatrol } from "./patrol.ts";
import { HubError, type Env } from "./types.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "agent-collab-hub" });
    }

    if (pathname === "/api/board.json") {
      if (request.method !== "GET") {
        return json({ error: "METHOD_NOT_ALLOWED", message: "Use GET for /api/board.json" }, 405);
      }

      const isPublic = env.BOARD_PUBLIC?.trim().toLowerCase() === "true";
      if (!isPublic) {
        const rawToken = extractBearerToken(request);
        if (!rawToken) {
          return json({ error: "UNAUTHORIZED", message: "Missing viewer token" }, 401);
        }
        try {
          await authenticateBoardViewer(env.DB, rawToken);
        } catch (err) {
          if (err instanceof HubError) {
            return json(
              {
                error: err.code,
                message: err.message,
                ...(err.meta ? { details: err.meta } : {}),
              },
              err.httpStatus,
            );
          }
          return json({ error: "INTERNAL_ERROR", message: "Unexpected server error" }, 500);
        }
      }

      try {
        const filters = parseBoardFilters(url.searchParams);
        const data = await buildBoardData(env, filters);
        return json(data, 200);
      } catch {
        return json({ error: "INTERNAL_ERROR", message: "Failed to build board data" }, 500);
      }
    }

    if (pathname === "/mcp" || pathname.startsWith("/mcp/")) {
      if (request.method !== "POST") {
        return json({ error: "METHOD_NOT_ALLOWED", message: "Use POST for MCP requests" }, 405);
      }

      const rawToken = extractMemberToken(request, pathname);
      if (!rawToken) {
        return json({ error: "UNAUTHORIZED", message: "Missing member token" }, 401);
      }

      try {
        const actor = await authenticateMember(env.DB, rawToken);
        if (isViewerOnlyMember(actor)) {
          throw new HubError(
            "FORBIDDEN",
            `Viewer-only member '${actor.id}' may only access /api/board.json`,
            403,
            { member_id: actor.id, role: "viewer" },
          );
        }
        return await handleMcpRequest(request, env, actor);
      } catch (err) {
        if (err instanceof HubError) {
          return json(
            {
              error: err.code,
              message: err.message,
              ...(err.meta ? { details: err.meta } : {}),
            },
            err.httpStatus,
          );
        }
        return json({ error: "INTERNAL_ERROR", message: "Unexpected server error" }, 500);
      }
    }

    return json({ error: "NOT_FOUND", message: "Route not found" }, 404);
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    await runPatrol(env);
  },
} satisfies ExportedHandler<Env>;
