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

export function formatRelativeTime(isoString, nowMs = Date.now()) {
  if (!isoString) return "未知";
  const ts = Date.parse(isoString);
  if (!Number.isFinite(ts)) return isoString;
  const diffSec = Math.round((nowMs - ts) / 1000);
  if (diffSec < 45) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} 天前`;
}

export function formatShortDate(isoString, timeZone = "UTC") {
  if (!isoString) return "未设定";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return String(isoString).slice(0, 10);
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return isoString.slice(0, 16).replace("T", " ");
  }
}

export function formatHours(hours) {
  if (!Number.isFinite(hours) || hours <= 0) return "<0.1h";
  if (hours >= 24) {
    return `${(hours / 24).toFixed(1)} 天`;
  }
  return `${hours.toFixed(1)}h`;
}

const STATUS_LABELS = {
  queued: "待开工",
  acknowledged: "已签收",
  in_progress: "进行中",
  blocked: "卡住",
  done: "已完成",
  failed: "失败",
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

const MEMBER_STATUS_LABELS = {
  active: "在线可用",
  trial: "试用中",
  paused: "已暂停",
  disabled: "已停用",
};

export function memberStatusLabel(status) {
  return MEMBER_STATUS_LABELS[status] || status;
}

const LEASE_STATE_LABELS = {
  ok: "租约正常",
  expiring: "即将到期",
  expired: "租约已断",
};

export function leaseStateLabel(state) {
  return LEASE_STATE_LABELS[state] || state;
}

const CATEGORY_LABELS = {
  stuck: "卡住/失联",
  queue_held: "排队超时",
  awaiting_approval: "待拍板",
  delivery_failing: "投递异常",
};

export function categoryLabel(cat) {
  return CATEGORY_LABELS[cat] || cat;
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
