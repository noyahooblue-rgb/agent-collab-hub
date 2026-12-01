import { authenticateMember, extractMemberToken } from "./auth.ts";
import { handleMcpRequest } from "./mcp.ts";
import { runPatrol } from "./patrol.ts";
import { HubError, type Env } from "./types.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    if (pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "agent-collab-hub" });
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
