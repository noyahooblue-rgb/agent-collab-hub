// DEMO BUILD ONLY (branch `demo`, GitHub Pages) — never merge into main.
// Serves the fictional seed data in board-data.json / demo-now.json /
// demo-members.json so the Frankenstein Desk skin can be tried live.
const TOKEN_KEY = "ach_viewer_token";

export class AuthError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

export function getSavedToken() {
  return "demo";
}

export function saveToken(_token) {
  try {
    localStorage.setItem(TOKEN_KEY, "demo");
  } catch {
    // ignore
  }
}

export function clearToken() {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

async function fetchLocal(path) {
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error(`请求失败 (HTTP ${res.status})`);
  return res.json();
}

export function fetchSpaceNow(_token) {
  return fetchLocal("./demo-now.json");
}

export function fetchSpaceMembers(_token) {
  return fetchLocal("./demo-members.json");
}

export async function fetchSpaceTask(_token, jobId) {
  const board = await fetchLocal("./board-data.json");
  for (const p of board.projects || []) {
    for (const t of p.tasks || []) {
      if (t.job_id === jobId) {
        return { task: t, timezone: board.timezone || "UTC", eta_history: [], thread: [], events: [] };
      }
    }
  }
  throw new Error("演示数据里没有这张任务");
}

export function fetchBoardLite(_token, _daysBefore = 2, _daysAfter = 5) {
  return fetchLocal("./board-data.json");
}
