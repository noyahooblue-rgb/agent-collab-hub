const TOKEN_KEY = "ach_viewer_token";

export class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

export function getSavedToken() {
  try {
    return localStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function saveToken(token) {
  try {
    localStorage.setItem(TOKEN_KEY, token.trim());
  } catch {
    // ignore storage quota errors
  }
}

export function clearToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

async function fetchJson(path, token) {
  const res = await fetch(path, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
    },
    cache: "no-store",
  });

  if (res.status === 401 || res.status === 403) {
    let msg = res.status === 401 ? "令牌无效或已停用，请重新粘贴。" : "该令牌无查看权限。";
    try {
      const errBody = await res.json();
      if (errBody && typeof errBody.message === "string" && errBody.message) {
        msg = `${msg} (${errBody.message})`;
      }
    } catch {
      // ignore
    }
    throw new AuthError(res.status, msg);
  }

  if (!res.ok) {
    throw new Error(`请求失败 (HTTP ${res.status})`);
  }

  return res.json();
}

export function fetchSpaceNow(token) {
  return fetchJson("/api/space/now.json", token);
}

export function fetchSpaceMembers(token) {
  return fetchJson("/api/space/members.json", token);
}

export function fetchSpaceTask(token, jobId) {
  return fetchJson(`/api/space/task/${encodeURIComponent(jobId)}`, token);
}

export function fetchBoardLite(token, daysBefore = 2, daysAfter = 5) {
  const params = new URLSearchParams({
    lite: "1",
    days_before: String(daysBefore),
    days_after: String(daysAfter),
  });
  return fetchJson(`/api/board.json?${params.toString()}`, token);
}
