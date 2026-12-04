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
import {
  buildSpaceMembers,
  buildSpaceNowWithMeta,
  buildSpaceTaskDetail,
} from "./space.ts";
import { HubError, type Env } from "./types.ts";

function buildStrictCsp(env?: Pick<Env, "CSP_FRAME_ANCESTORS">): string {
  const raw = env?.CSP_FRAME_ANCESTORS?.trim() ?? "";
  const frameAncestors = raw.length > 0 && !/[;\r\n]/.test(raw) ? raw : "'none'";
  return `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors ${frameAncestors}; form-action 'none'`;
}

function applySecurityHeaders(headers: Headers, csp: string): void {
  headers.set("content-security-policy", csp);
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
}

function jsonWithCsp(
  body: unknown,
  status: number,
  csp: string,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...(extraHeaders ?? {}),
  });
  applySecurityHeaders(headers, csp);
  return new Response(JSON.stringify(body), { status, headers });
}

function hasQueryTokenParam(searchParams: URLSearchParams): boolean {
  for (const key of searchParams.keys()) {
    if (key.trim().toLowerCase() === "token") {
      return true;
    }
  }
  return false;
}

async function requireViewerAuth(
  request: Request,
  env: Env,
  csp: string,
): Promise<Response | null> {
  const rawToken = extractBearerToken(request);
  if (!rawToken) {
    return jsonWithCsp({ error: "UNAUTHORIZED", message: "Missing viewer token" }, 401, csp);
  }
  try {
    await authenticateBoardViewer(env.DB, rawToken);
    return null;
  } catch (err) {
    if (err instanceof HubError) {
      return jsonWithCsp(
        {
          error: err.code,
          message: err.message,
          ...(err.meta ? { details: err.meta } : {}),
        },
        err.httpStatus,
        csp,
      );
    }
    return jsonWithCsp({ error: "INTERNAL_ERROR", message: "Unexpected server error" }, 500, csp);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const csp = buildStrictCsp(env);
    const json = (
      body: unknown,
      status = 200,
      extraHeaders?: Record<string, string>,
    ): Response => jsonWithCsp(body, status, csp, extraHeaders);

    if (pathname === "/health" && request.method === "GET") {
      return json({ ok: true, service: "agent-collab-hub" });
    }

    // Security baseline §8.10: any /api/* request with ?token= is rejected with 400
    if (pathname.startsWith("/api/") && hasQueryTokenParam(url.searchParams)) {
      return json(
        {
          error: "INVALID_INPUT",
          message:
            "Query parameter 'token' is not allowed. Pass your viewer token via the 'Authorization: Bearer <token>' header instead.",
        },
        400,
      );
    }

    if (pathname === "/api/board.json") {
      if (request.method !== "GET") {
        return json({ error: "METHOD_NOT_ALLOWED", message: "Use GET for /api/board.json" }, 405);
      }

      const isPublic = env.BOARD_PUBLIC?.trim().toLowerCase() === "true";
      if (!isPublic) {
        const authErr = await requireViewerAuth(request, env, csp);
        if (authErr) return authErr;
      }

      try {
        const filters = parseBoardFilters(url.searchParams);
        const data = await buildBoardData(env, filters);
        return json(data, 200);
      } catch {
        return json({ error: "INTERNAL_ERROR", message: "Failed to build board data" }, 500);
      }
    }

    // /api/space/* NEVER honors BOARD_PUBLIC — always requires viewer Bearer token
    if (pathname === "/api/space/now.json") {
      if (request.method !== "GET") {
        return json(
          { error: "METHOD_NOT_ALLOWED", message: "Use GET for /api/space/now.json" },
          405,
        );
      }
      const authErr = await requireViewerAuth(request, env, csp);
      if (authErr) return authErr;

      try {
        const { data, rowsRead } = await buildSpaceNowWithMeta(env);
        return json(data, 200, { "x-space-rows-read": String(rowsRead) });
      } catch {
        return json({ error: "INTERNAL_ERROR", message: "Failed to build space now data" }, 500);
      }
    }

    if (pathname === "/api/space/members.json") {
      if (request.method !== "GET") {
        return json(
          { error: "METHOD_NOT_ALLOWED", message: "Use GET for /api/space/members.json" },
          405,
        );
      }
      const authErr = await requireViewerAuth(request, env, csp);
      if (authErr) return authErr;

      try {
        const data = await buildSpaceMembers(env);
        return json(data, 200);
      } catch {
        return json(
          { error: "INTERNAL_ERROR", message: "Failed to build space members data" },
          500,
        );
      }
    }

    if (pathname.startsWith("/api/space/task/")) {
      if (request.method !== "GET") {
        return json(
          { error: "METHOD_NOT_ALLOWED", message: "Use GET for /api/space/task/:id" },
          405,
        );
      }
      const authErr = await requireViewerAuth(request, env, csp);
      if (authErr) return authErr;

      let rawId: string;
      try {
        rawId = decodeURIComponent(pathname.slice("/api/space/task/".length));
      } catch {
        return json(
          { error: "INVALID_INPUT", message: "Task id is not a valid percent-encoded value" },
          400,
        );
      }
      try {
        const data = await buildSpaceTaskDetail(env, rawId);
        return json(data, 200);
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
        return json(
          { error: "INTERNAL_ERROR", message: "Failed to build space task detail" },
          500,
        );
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
            `Viewer-only member '${actor.id}' may only access read-only space/board endpoints`,
            403,
            { member_id: actor.id, role: "viewer" },
          );
        }
        const mcpRes = await handleMcpRequest(request, env, actor);
        const headers = new Headers(mcpRes.headers);
        applySecurityHeaders(headers, csp);
        return new Response(mcpRes.body, {
          status: mcpRes.status,
          statusText: mcpRes.statusText,
          headers,
        });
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

    if (env.ASSETS && !pathname.startsWith("/api/")) {
      const assetRes = await env.ASSETS.fetch(request);
      const headers = new Headers(assetRes.headers);
      applySecurityHeaders(headers, csp);
      return new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      });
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
