const HTML_ESCAPE_MAP = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch] || ch);
}

export function highlightMatch(text, query) {
  const raw = String(text ?? "");
  const q = (query || "").trim();
  if (!q) return esc(raw);
  const lower = raw.toLowerCase();
  const qLower = q.toLowerCase();
  const parts = [];
  let cursor = 0;
  while (cursor < raw.length) {
    const idx = lower.indexOf(qLower, cursor);
    if (idx === -1) {
      parts.push(esc(raw.slice(cursor)));
      break;
    }
    if (idx > cursor) parts.push(esc(raw.slice(cursor, idx)));
    parts.push(`<span class="hl">${esc(raw.slice(idx, idx + q.length))}</span>`);
    cursor = idx + q.length;
  }
  return parts.join("");
}

export function avatarChar(name) {
  const clean = String(name || "").trim();
  if (!clean) return "?";
  const chars = [...clean];
  // Use last character for CJK names (e.g. 小满 -> 满, 阿栈 -> 栈), first uppercase for ASCII
  if (/[\u4e00-\u9fff]/.test(chars[chars.length - 1])) {
    return chars[chars.length - 1];
  }
  return chars[0].toUpperCase();
}

export function normalizeProjectName(name) {
  const clean = String(name || "").trim();
  if (!clean || clean === "未归类项目" || clean === "未归类") return "其他";
  return clean;
}

export function normalizeMilestoneName(name) {
  const clean = String(name || "").trim();
  if (!clean || clean === "未归类") return null;
  return clean;
}

export function isShelvedTask(task) {
  return Boolean(task?.shelved_at) || Boolean(task?.shelved) || task?.status === "shelved";
}

export function isPrereqTask(task) {
  if (!task || task.status !== "blocked") return false;
  if (task.waiting_on_prereq || task.prereq_title) return true;
  const w = String(task.block_waiting_on || "").trim();
  if (!w) return false;
  const lower = w.toLowerCase();
  if (lower === "user" || lower === "approver" || lower === "reviewer" || lower === "architect") {
    return false;
  }
  return task.board_color !== "pink";
}

export function prereqDisplay(task) {
  if (task.prereq_title) return task.prereq_title;
  const w = String(task.block_waiting_on || "").trim();
  return w.replace(/^(前置[:：]|task[:：]|job[:：]|prereq[:：])\s*/i, "") || w;
}

export function formatRelativeTime(isoString, nowMs = Date.now()) {
  if (!isoString) return "刚刚";
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return isoString;
  const diffSec = Math.max(0, Math.round((nowMs - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} 天前`;
}

export function formatDurationZh(hours) {
  if (!Number.isFinite(hours) || hours < 0.5) return "不到 1 小时";
  if (hours >= 24) {
    return `${Math.round(hours / 24)} 天`;
  }
  return `${Math.max(1, Math.round(hours))} 小时`;
}

export function formatDateWeekday(ymd, timeZone = "UTC") {
  if (!ymd) return "";
  const date = new Date(`${ymd}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return ymd;
  try {
    const parts = new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      month: "numeric",
      day: "numeric",
      weekday: "short",
    }).formatToParts(date);
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    const w = parts.find((p) => p.type === "weekday")?.value;
    if (m && d) return `${m}月${d}日${w ? ` ${w}` : ""}`;
  } catch {
    // fallback
  }
  return ymd;
}

export function formatMonthDay(ymdOrIso, timeZone = "UTC") {
  if (!ymdOrIso) return "未设定";
  const s = String(ymdOrIso);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const m = Number(s.slice(5, 7));
    const d = Number(s.slice(8, 10));
    return `${m}月${d}日`;
  }
  const date = new Date(s);
  if (Number.isNaN(date.getTime())) return s.slice(0, 10);
  try {
    const parts = new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      month: "numeric",
      day: "numeric",
    }).formatToParts(date);
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (m && d) return `${m}月${d}日`;
  } catch {
    // fallback
  }
  return s.slice(5, 10);
}

export function formatMonthDayTime(isoString, timeZone = "UTC") {
  if (!isoString) return "未设定";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString).slice(0, 16);
  try {
    const parts = new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(date);
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    const hh = parts.find((p) => p.type === "hour")?.value;
    const mm = parts.find((p) => p.type === "minute")?.value;
    if (m && d && hh && mm) return `${m}月${d}日 ${hh}:${mm}`;
  } catch {
    // fallback
  }
  return isoString.slice(5, 16).replace("T", " ");
}

export function formatEventTime(isoString, timeZone = "UTC", nowMs = Date.now()) {
  if (!isoString) return "";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;
  const fmtYmd = (d) => {
    try {
      const p = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(d);
      return `${p.find((x) => x.type === "year")?.value}-${p.find((x) => x.type === "month")?.value}-${p.find((x) => x.type === "day")?.value}`;
    } catch {
      return d.toISOString().slice(0, 10);
    }
  };
  const evYmd = fmtYmd(date);
  const todayYmd = fmtYmd(new Date(nowMs));
  const yestYmd = fmtYmd(new Date(nowMs - 86_400_000));
  let hhmm = isoString.slice(11, 16);
  try {
    const p = new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(date);
    const hh = p.find((x) => x.type === "hour")?.value;
    const mm = p.find((x) => x.type === "minute")?.value;
    if (hh && mm) hhmm = `${hh}:${mm}`;
  } catch {
    // fallback
  }
  if (evYmd === todayYmd) return `今天 ${hhmm}`;
  if (evYmd === yestYmd) return `昨天 ${hhmm}`;
  return `${formatMonthDay(isoString, timeZone)} ${hhmm}`;
}

export function formatLeaseCountdown(leaseExpiresAt, leaseState, nowMs = Date.now()) {
  if (leaseState === "expired" || !leaseExpiresAt) return "租约已过期";
  const diffMin = Math.max(1, Math.round((Date.parse(leaseExpiresAt) - nowMs) / 60_000));
  if (leaseState === "expiring") return `租约 ${diffMin} 分钟后到期`;
  return `租约还剩 ${diffMin} 分钟`;
}

const STATUS_LABELS = {
  queued: "待开工",
  acknowledged: "已签收",
  in_progress: "进行中",
  blocked: "卡住",
  done: "已完成",
  failed: "失败",
  shelved: "搁置",
};

export function statusLabel(status) {
  return STATUS_LABELS[status] || status || "未知";
}

const TYPE_LABELS = {
  task: "任务",
  receipt: "回执",
  delivery: "交付",
  ruling_request: "裁定请求",
  ruling: "裁定",
  stuck: "卡住上报",
  notice: "通知",
};

export function typeLabel(type) {
  return TYPE_LABELS[type] || type || "任务";
}

const ROLE_LABELS = {
  developer: "主写代码",
  reviewer: "审阅",
  architect: "终审",
  ops: "协调运维",
  coordinator: "协调运维",
  advisor: "顾问",
  viewer: "只读",
};

export function formatRoles(roles) {
  if (!Array.isArray(roles) || roles.length === 0) return "成员";
  return roles.map((r) => ROLE_LABELS[r] || r).join(" · ");
}

export function colorToDotClass(color) {
  if (color === "green") return "bg-green";
  if (color === "blue") return "bg-blue";
  if (color === "orange") return "bg-orange";
  if (color === "pink" || color === "red") return "bg-red";
  return "bg-gray";
}

export function colorToTextClass(color) {
  if (color === "green") return "c-tGreen";
  if (color === "blue") return "c-tBlue";
  if (color === "orange") return "c-tOrange";
  if (color === "pink" || color === "red") return "c-tRed";
  return "c-l2";
}

export async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "true");
  ta.className = "sr-only";
  document.body.appendChild(ta);
  ta.select();
  document.execCommand("copy");
  document.body.removeChild(ta);
}
