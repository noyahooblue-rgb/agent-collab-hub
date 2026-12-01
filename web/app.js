const STATUS_LABELS = {
  queued: "待开工",
  acknowledged: "已回执",
  in_progress: "进行中",
  blocked: "已卡住",
  done: "已完成",
  failed: "失败",
};

const CATEGORY_LABELS = {
  stuck: "卡住/租约过期",
  queue_held: "排队超时",
  awaiting_approval: "待裁定/审批",
  delivery_failing: "投递连续失败",
};

const state = {
  board: null,
  isFallback: false,
  collapsed: new Set(),
  scale: 1,
  panX: 0,
  panY: 0,
  dragging: false,
  dragStartX: 0,
  dragStartY: 0,
  panStartX: 0,
  panStartY: 0,
};

/**
 * Single data entry point per docs/design.md §9.
 * Fetches /api/board.json (or configured apiUrl) and falls back to ./board-data.json
 * with a "待接入" indicator when the live API is unreachable or unauthorized.
 */
export async function loadBoardData() {
  const cfg = window.BOARD_CONFIG ?? {};
  const params = new URLSearchParams(window.location.search);
  const apiUrl = params.get("api") || cfg.apiUrl || "/api/board.json";
  const headers = {};
  if (cfg.viewerToken) {
    headers["Authorization"] = `Bearer ${cfg.viewerToken}`;
  }

  try {
    const res = await fetch(apiUrl, { headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || data.contract_version !== "v1" || !Array.isArray(data.projects)) {
      throw new Error("Invalid board contract");
    }
    return { data, isFallback: false };
  } catch {
    const fallbackRes = await fetch("./board-data.json");
    const fallbackData = await fallbackRes.json();
    return { data: fallbackData, isFallback: true };
  }
}

function shortDate(ymd) {
  if (!ymd || ymd.length < 10) return "待定";
  return ymd.slice(5, 10);
}

function clampDayIndex(targetDate, days) {
  if (!days || days.length === 0) return 0;
  const exact = days.indexOf(targetDate);
  if (exact !== -1) return exact;
  if (targetDate < days[0]) return 0;
  return days.length - 1;
}

function formatCardLine2(task) {
  const stepText =
    task.steps_total > 0 && task.status === "in_progress"
      ? `第 ${Math.min(task.current_step + 1, task.steps_total)}/${task.steps_total} 步`
      : STATUS_LABELS[task.status] ?? task.status;
  return `${task.assignee_display} · ${stepText}`;
}

function formatCardLine3(task) {
  if (task.board_color === "pink") {
    const hrs = Math.max(1, Math.round(task.overdue_hours || task.waiting_hours || 1));
    return `已超时 ${hrs} 小时`;
  }
  if (task.status === "done") {
    return `完成 ${shortDate(task.target_date)}`;
  }
  return `预计 ${shortDate(task.target_date)}`;
}

function renderSystemAlerts(board) {
  const banner = document.getElementById("system-alerts-banner");
  const systemAlerts = board.alerts?.system ?? [];
  if (systemAlerts.length === 0) {
    banner.hidden = true;
    banner.textContent = "";
    return;
  }
  banner.hidden = false;
  banner.textContent =
    "系统巡检告警：" + systemAlerts.map((a) => `${a.entity_key}（${a.summary}）`).join(" ｜ ");
}

function renderBoard() {
  const board = state.board;
  if (!board) return;

  const badge = document.getElementById("data-source-badge");
  badge.hidden = !state.isFallback;
  renderSystemAlerts(board);

  const root = document.getElementById("board-root");
  root.innerHTML = "";

  const days = board.timeline?.days ?? [];
  const todayIdx = days.indexOf(board.today);

  // Timeline header
  const header = document.createElement("div");
  header.className = "timeline-header";

  const corner = document.createElement("div");
  corner.className = "timeline-corner";
  corner.textContent = `项目泳道 (${board.projects.length})`;
  header.appendChild(corner);

  const daysRow = document.createElement("div");
  daysRow.className = "timeline-days";
  for (const day of days) {
    const cell = document.createElement("div");
    cell.className = `timeline-day${day === board.today ? " is-today" : ""}`;
    cell.textContent = day === board.today ? `${shortDate(day)} · 今天` : shortDate(day);
    daysRow.appendChild(cell);
  }
  header.appendChild(daysRow);
  root.appendChild(header);

  // Vertical "今天" red line spanning all lanes
  if (todayIdx !== -1) {
    const line = document.createElement("div");
    line.className = "today-line";
    line.style.left = `calc(var(--summary-width) + ${todayIdx} * var(--day-width) + var(--day-width) / 2)`;
    const tag = document.createElement("span");
    tag.className = "today-tag";
    tag.textContent = "今天";
    line.appendChild(tag);
    root.appendChild(line);
  }

  for (const project of board.projects) {
    const lane = document.createElement("section");
    lane.className = `swimlane${state.collapsed.has(project.name) ? " collapsed" : ""}`;

    const laneHeader = document.createElement("div");
    laneHeader.className = "swimlane-header";
    laneHeader.innerHTML = `
      <div class="swimlane-title-wrap">
        <span class="collapse-caret">▼</span>
        <h2 class="swimlane-title"></h2>
      </div>
      <div class="swimlane-meta"></div>
    `;
    laneHeader.querySelector(".swimlane-title").textContent = project.name;
    laneHeader.querySelector(".swimlane-meta").textContent =
      `共 ${project.tasks.length} 张单 · 当前 ${project.current_milestone ?? "未归类"}`;
    laneHeader.addEventListener("click", () => {
      if (state.collapsed.has(project.name)) {
        state.collapsed.delete(project.name);
      } else {
        state.collapsed.add(project.name);
      }
      renderBoard();
    });
    lane.appendChild(laneHeader);

    const body = document.createElement("div");
    body.className = "swimlane-body";

    // Left summary column
    const summary = document.createElement("div");
    summary.className = "lane-summary";

    const curMs = document.createElement("div");
    curMs.className = "current-ms";
    curMs.textContent = `当前 ${project.current_milestone ?? "未归类"}`;
    summary.appendChild(curMs);

    const prog = document.createElement("div");
    prog.className = "stat-line";
    prog.textContent = `进度 ${project.progress.done} / ${project.progress.total}`;
    summary.appendChild(prog);

    const nextDel = document.createElement("div");
    nextDel.className = "stat-line";
    nextDel.textContent = `下个交付 ${shortDate(project.next_delivery_date)}`;
    summary.appendChild(nextDel);

    if (project.waiting_on_user) {
      const waitBox = document.createElement("div");
      waitBox.className = "waiting-user";
      waitBox.textContent = `等你：${project.waiting_on_user}`;
      summary.appendChild(waitBox);
    }
    body.appendChild(summary);

    // Right timeline content: milestone pills + sticky note cards
    const content = document.createElement("div");
    content.className = "lane-content";

    const msRow = document.createElement("div");
    msRow.className = "milestone-row";
    project.versions.forEach((ver, idx) => {
      const pill = document.createElement("span");
      pill.className = `milestone-pill status-${ver.status}`;
      let suffix = "规划中";
      if (ver.status === "released") suffix = "已发布";
      else if (ver.status === "in_progress") suffix = `预计 ${shortDate(ver.target_date)}`;
      pill.textContent = `${ver.name} · ${suffix}`;
      msRow.appendChild(pill);

      if (idx < project.versions.length - 1) {
        const arrow = document.createElement("span");
        arrow.className = "milestone-arrow";
        arrow.textContent = "→";
        msRow.appendChild(arrow);
      }
    });
    content.appendChild(msRow);

    const cardsGrid = document.createElement("div");
    cardsGrid.className = "cards-grid";

    const buckets = days.map(() => []);
    for (const task of project.tasks) {
      const colIdx = clampDayIndex(task.target_date, days);
      buckets[colIdx].push(task);
    }

    buckets.forEach((colTasks) => {
      const col = document.createElement("div");
      col.className = "day-column";
      for (const task of colTasks) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = `task-card color-${task.board_color}`;
        card.addEventListener("click", (ev) => {
          ev.stopPropagation();
          openDrawer(task);
        });

        const l1 = document.createElement("div");
        l1.className = "card-line-1";
        l1.textContent = task.title;

        const l2 = document.createElement("div");
        l2.className = "card-line-2";
        l2.textContent = formatCardLine2(task);

        const l3 = document.createElement("div");
        l3.className = "card-line-3";
        const l3Text = document.createElement("span");
        l3Text.textContent = formatCardLine3(task);
        l3.appendChild(l3Text);

        if (task.alerts && task.alerts.merged_count > 1) {
          const mergedBadge = document.createElement("span");
          mergedBadge.className = "merged-badge";
          mergedBadge.textContent = `${task.alerts.merged_count}项告警`;
          l3.appendChild(mergedBadge);
        }

        card.append(l1, l2, l3);
        col.appendChild(card);
      }
      cardsGrid.appendChild(col);
    });

    content.appendChild(cardsGrid);
    body.appendChild(content);
    lane.appendChild(body);
    root.appendChild(lane);
  }
}

function openDrawer(task) {
  const drawer = document.getElementById("detail-drawer");
  const backdrop = document.getElementById("drawer-backdrop");
  document.getElementById("drawer-job-id").textContent = `${task.job_id} · ${task.project} · ${task.milestone}`;
  document.getElementById("drawer-title").textContent = task.title;

  const body = document.getElementById("drawer-body");
  body.innerHTML = "";

  // Metadata section
  const metaSec = document.createElement("section");
  metaSec.className = "drawer-section";
  metaSec.innerHTML = `<h3>基本信息（只读）</h3>`;
  const grid = document.createElement("div");
  grid.className = "meta-grid";
  const pairs = [
    ["状态", STATUS_LABELS[task.status] ?? task.status],
    ["优先级", task.priority],
    ["负责成员", task.assignee_display],
    ["发件人", task.from_member],
    ["进度", task.steps_total > 0 ? `${task.current_step} / ${task.steps_total}` : "—"],
    ["预计日期", shortDate(task.target_date)],
    ["卡住原因", task.block_reason ?? "—"],
    ["在等谁", task.block_waiting_on ?? "—"],
  ];
  for (const [k, v] of pairs) {
    const kEl = document.createElement("div");
    kEl.className = "meta-key";
    kEl.textContent = k;
    const vEl = document.createElement("div");
    vEl.textContent = String(v);
    grid.append(kEl, vEl);
  }
  metaSec.appendChild(grid);
  body.appendChild(metaSec);

  // Merged patrol alerts section
  if (task.alerts) {
    const alertSec = document.createElement("section");
    alertSec.className = "drawer-section";
    alertSec.innerHTML = `<h3>巡检告警（已按单号合并：${task.alerts.merged_count} 项）</h3>`;
    const box = document.createElement("div");
    box.className = "alert-box";
    const tags = document.createElement("div");
    tags.className = "alert-tags";
    for (const cat of task.alerts.categories) {
      const tag = document.createElement("span");
      tag.className = "alert-tag";
      tag.textContent = CATEGORY_LABELS[cat] ?? cat;
      tags.appendChild(tag);
    }
    box.appendChild(tags);
    for (const sum of task.alerts.summaries) {
      const p = document.createElement("div");
      p.textContent = `• ${sum}`;
      box.appendChild(p);
    }
    alertSec.appendChild(box);
    body.appendChild(alertSec);
  }

  // Reply thread section
  const threadSec = document.createElement("section");
  threadSec.className = "drawer-section";
  threadSec.innerHTML = `<h3>来回记录（${task.thread?.length ?? 0}）</h3>`;
  if (task.thread && task.thread.length > 0) {
    const ul = document.createElement("ul");
    ul.className = "timeline-list";
    for (const item of task.thread) {
      const li = document.createElement("li");
      li.innerHTML = `<div><strong></strong></div><div class="item-time"></div>`;
      li.querySelector("strong").textContent = `[${item.type}] ${item.title}`;
      li.querySelector(".item-time").textContent = `${item.from_member} → ${item.to_member ?? "角色"} · ${item.created_at}`;
      ul.appendChild(li);
    }
    threadSec.appendChild(ul);
  } else {
    const empty = document.createElement("div");
    empty.style.color = "var(--text-muted)";
    empty.textContent = "暂无回复记录";
    threadSec.appendChild(empty);
  }
  body.appendChild(threadSec);

  // Audit timeline section
  const auditSec = document.createElement("section");
  auditSec.className = "drawer-section";
  auditSec.innerHTML = `<h3>审计时间线（${task.timeline_events?.length ?? 0}）</h3>`;
  if (task.timeline_events && task.timeline_events.length > 0) {
    const ul = document.createElement("ul");
    ul.className = "timeline-list";
    for (const ev of task.timeline_events) {
      const li = document.createElement("li");
      li.innerHTML = `<div><strong></strong></div><div class="item-time"></div>`;
      li.querySelector("strong").textContent = `${ev.actor} · ${ev.action}`;
      li.querySelector(".item-time").textContent = ev.at;
      ul.appendChild(li);
    }
    auditSec.appendChild(ul);
  } else {
    const empty = document.createElement("div");
    empty.style.color = "var(--text-muted)";
    empty.textContent = "暂无审计事件";
    auditSec.appendChild(empty);
  }
  body.appendChild(auditSec);

  drawer.classList.add("open");
  drawer.setAttribute("aria-hidden", "false");
  backdrop.hidden = false;
}

function closeDrawer() {
  const drawer = document.getElementById("detail-drawer");
  const backdrop = document.getElementById("drawer-backdrop");
  drawer.classList.remove("open");
  drawer.setAttribute("aria-hidden", "true");
  backdrop.hidden = true;
}

function applyTransform() {
  const stage = document.getElementById("canvas-stage");
  stage.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.scale})`;
  document.getElementById("zoom-label").textContent = `${Math.round(state.scale * 100)}%`;
}

function setupCanvasControls() {
  const viewport = document.getElementById("viewport");

  viewport.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".task-card, .swimlane-header, button")) return;
    state.dragging = true;
    state.dragStartX = e.clientX;
    state.dragStartY = e.clientY;
    state.panStartX = state.panX;
    state.panStartY = state.panY;
    viewport.classList.add("dragging");
  });

  window.addEventListener("pointermove", (e) => {
    if (!state.dragging) return;
    state.panX = state.panStartX + (e.clientX - state.dragStartX);
    state.panY = state.panStartY + (e.clientY - state.dragStartY);
    applyTransform();
  });

  window.addEventListener("pointerup", () => {
    state.dragging = false;
    viewport.classList.remove("dragging");
  });

  viewport.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      state.scale = Math.min(1.8, Math.max(0.5, Math.round((state.scale + delta) * 100) / 100));
      applyTransform();
    },
    { passive: false },
  );

  document.getElementById("btn-zoom-in").addEventListener("click", () => {
    state.scale = Math.min(1.8, Math.round((state.scale + 0.15) * 100) / 100);
    applyTransform();
  });

  document.getElementById("btn-zoom-out").addEventListener("click", () => {
    state.scale = Math.max(0.5, Math.round((state.scale - 0.15) * 100) / 100);
    applyTransform();
  });

  document.getElementById("btn-reset").addEventListener("click", () => {
    state.scale = 1;
    state.panX = 0;
    state.panY = 0;
    applyTransform();
  });

  document.getElementById("btn-today").addEventListener("click", () => {
    state.panX = 0;
    state.panY = 0;
    applyTransform();
  });

  document.getElementById("drawer-close").addEventListener("click", closeDrawer);
  document.getElementById("drawer-backdrop").addEventListener("click", closeDrawer);
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeDrawer();
  });
}

async function init() {
  setupCanvasControls();
  const { data, isFallback } = await loadBoardData();
  state.board = data;
  state.isFallback = isFallback;
  renderBoard();
  applyTransform();
}

init();
