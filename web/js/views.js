import {
  renderCompactActionRow,
  renderEmptyState,
  renderMilestonePill,
  renderStatusBadge,
  renderStatusDot,
  renderTaskCard,
} from "./components.js";
import {
  categoryLabel,
  esc,
  formatHours,
  formatRelativeTime,
  formatShortDate,
  leaseStateLabel,
  memberStatusLabel,
  statusLabel,
  typeLabel,
} from "./format.js";

function matchesGlobalFilter(item, filters) {
  if (filters.project && item.project !== filters.project) return false;
  if (filters.member) {
    const m = filters.member;
    if (item.to_member !== m && item.claimed_by !== m && item.from_member !== m) {
      return false;
    }
  }
  if (filters.type && item.type !== filters.type) return false;
  if (filters.search) {
    const q = filters.search.toLowerCase();
    const hitTitle = (item.title || "").toLowerCase().includes(q);
    const hitId = (item.job_id || "").toLowerCase().includes(q);
    if (!hitTitle && !hitId) return false;
  }
  return true;
}

export function renderNowView(nowData, state) {
  if (!nowData) {
    return `<section class="section-card">${renderEmptyState("正在加载最新状态...")}</section>`;
  }

  const tz = nowData.timezone || "UTC";
  const filters = state.filters;

  // 1. 等你 (Waiting on owner) — top 3 inline to keep 390x844 first screen crisp
  const ownerItems = (nowData.waiting_on_owner || []).filter((item) =>
    matchesGlobalFilter(item, filters),
  );
  const ownerLimit = state.expandOwner ? ownerItems.length : 3;
  const ownerShown = ownerItems.slice(0, ownerLimit);

  const ownerHtml = `
    <section class="section-card" aria-labelledby="sec-owner">
      <div class="section-header">
        <h2 id="sec-owner" class="section-title">
          ${renderStatusDot(ownerItems.length > 0 ? "orange" : "green")}
          等你
          <span class="count-pill ${ownerItems.length > 0 ? "is-orange" : "is-green"}">${ownerItems.length}</span>
        </h2>
        ${
          ownerItems.length > 3
            ? `<button type="button" class="btn btn-ghost btn-sm" data-toggle-expand-owner="1">${
                state.expandOwner ? "收起" : `展开全部 ${ownerItems.length} 条`
              }</button>`
            : ""
        }
      </div>
      ${
        ownerItems.length === 0
          ? renderEmptyState("没有要你处理的事")
          : `<div class="compact-list">
              ${ownerShown
                .map((item) => {
                  const reason = item.block_reason
                    ? `卡点：${item.block_reason}`
                    : `${typeLabel(item.type)} · 已等 ${formatHours(item.waiting_hours)}`;
                  return renderCompactActionRow(item, `${item.project} · ${reason}`);
                })
                .join("")}
            </div>`
      }
    </section>
  `;

  // 2. 等你叫 (Waiting on call — compact pills per on-demand member)
  const callGroups = (nowData.waiting_on_call || [])
    .map((group) => {
      const items = (group.items || []).filter((item) => matchesGlobalFilter(item, filters));
      return { ...group, items, count: items.length };
    })
    .filter((g) => g.count > 0);
  const totalCallCount = callGroups.reduce((acc, g) => acc + g.count, 0);
  const expandedMember = state.expandedCallMember;

  const callHtml = `
    <section class="section-card" aria-labelledby="sec-call">
      <div class="section-header">
        <h2 id="sec-call" class="section-title">
          ${renderStatusDot(totalCallCount > 0 ? "orange" : "green")}
          等你叫
          <span class="count-pill ${totalCallCount > 0 ? "is-orange" : "is-green"}">${totalCallCount}</span>
        </h2>
      </div>
      ${
        callGroups.length === 0
          ? renderEmptyState("暂无需要你开口叫人的单")
          : `<div class="call-pills">
              ${callGroups
                .map(
                  (g) => `
                <button
                  type="button"
                  class="call-pill"
                  data-toggle-call-member="${esc(g.member)}"
                  aria-expanded="${expandedMember === g.member ? "true" : "false"}"
                >
                  <span>${esc(g.display_name)}</span>
                  <span>· ${g.count} 张</span>
                  <span>· 最久 ${esc(formatHours(g.oldest_waiting_hours))}</span>
                </button>`,
                )
                .join("")}
            </div>
            ${
              expandedMember
                ? (() => {
                    const grp = callGroups.find((g) => g.member === expandedMember);
                    if (!grp) return "";
                    return `<div class="call-group-items">
                      ${grp.items
                        .map((item) =>
                          renderCompactActionRow(
                            item,
                            `${item.project} · ${statusLabel(item.status)} · 已等 ${formatHours(item.waiting_hours)}`,
                          ),
                        )
                        .join("")}
                    </div>`;
                  })()
                : ""
            }`
      }
    </section>
  `;

  // 3. 红灯 (Alerts: job alerts + system alerts)
  const jobAlerts = (nowData.alerts?.jobs || []).filter((a) => {
    if (filters.project && a.project && a.project !== filters.project) return false;
    if (filters.search) {
      const q = filters.search.toLowerCase();
      const hitTitle = (a.title || "").toLowerCase().includes(q);
      const hitId = (a.job_id || "").toLowerCase().includes(q);
      if (!hitTitle && !hitId) return false;
    }
    return true;
  });
  const sysAlerts = nowData.alerts?.system || [];
  const totalAlerts = jobAlerts.length + sysAlerts.length;

  const alertsHtml = `
    <section class="section-card" aria-labelledby="sec-alerts">
      <div class="section-header">
        <h2 id="sec-alerts" class="section-title">
          ${renderStatusDot(totalAlerts > 0 ? "pink" : "green")}
          红灯
          <span class="count-pill ${totalAlerts > 0 ? "is-pink" : "is-green"}">${totalAlerts}</span>
        </h2>
      </div>
      ${
        totalAlerts === 0
          ? renderEmptyState("一切正常", true)
          : `<div class="compact-list">
              ${sysAlerts
                .map(
                  (s) => `
                <div class="compact-row is-pink">
                  <div class="compact-row-main">
                    <div class="compact-row-title">
                      ${renderStatusDot("pink")}
                      <span>系统告警 · ${esc(categoryLabel(s.category))}</span>
                    </div>
                    <div class="compact-row-sub">${esc(s.summary)}</div>
                  </div>
                </div>`,
                )
                .join("")}
              ${jobAlerts
                .slice(0, 5)
                .map(
                  (a) => `
                <div class="compact-row is-pink" data-open-task="${esc(a.job_id)}" role="button" tabindex="0">
                  <div class="compact-row-main">
                    <div class="compact-row-title">
                      ${renderStatusDot("pink")}
                      <span>${esc(a.title || a.job_id)}</span>
                    </div>
                    <div class="compact-row-sub">
                      ${esc(a.categories.map(categoryLabel).join(" / "))}
                      ${a.project ? ` · ${esc(a.project)}` : ""}
                      · 持续 ${esc(formatRelativeTime(a.first_detected_at))}
                    </div>
                  </div>
                  <button
                    type="button"
                    class="copy-mini"
                    data-copy-sentence="${esc(a.job_id)}"
                    data-copy-title="${esc(a.title || a.job_id)}"
                  >复制</button>
                </div>`,
                )
                .join("")}
            </div>`
      }
    </section>
  `;

  // 4. 项目快照 (Project snapshots)
  const projects = (nowData.projects || []).filter(
    (p) => !filters.project || p.name === filters.project,
  );
  const projectsHtml = `
    <section class="section-card" aria-labelledby="sec-projects">
      <div class="section-header">
        <h2 id="sec-projects" class="section-title">项目快照</h2>
        <button type="button" class="btn btn-ghost btn-sm" data-goto-tab="projects">查看全部</button>
      </div>
      ${
        projects.length === 0
          ? renderEmptyState("暂无活跃项目")
          : `<div class="compact-list">
              ${projects
                .map((p) => {
                  const pct =
                    p.progress.total > 0
                      ? Math.round((p.progress.done / p.progress.total) * 100)
                      : 0;
                  return `
                    <button type="button" class="project-row" data-jump-project="${esc(p.name)}">
                      <div class="project-row-left">
                        <div class="project-row-name">
                          ${p.has_waiting_on_owner ? renderStatusDot("orange") : renderStatusDot("blue")}
                          <span>${esc(p.name)}</span>
                        </div>
                        <div class="project-row-meta">
                          ${esc(p.current_milestone || "未归类")}
                          ${p.next_delivery_date ? ` · 下次交付 ${esc(p.next_delivery_date)}` : ""}
                        </div>
                      </div>
                      <div class="progress-wrap">
                        <div class="progress-bar" aria-label="进度 ${pct}%">
                          <div class="progress-fill" data-pct="${pct}"></div>
                        </div>
                        <span class="progress-text">${p.progress.done}/${p.progress.total}</span>
                      </div>
                    </button>
                  `;
                })
                .join("")}
            </div>`
      }
    </section>
  `;

  // 5. 今天 (Completed today & Due today)
  const doneToday = (nowData.today_summary?.done || []).filter((item) =>
    matchesGlobalFilter(item, filters),
  );
  const dueToday = (nowData.today_summary?.due || []).filter((item) =>
    matchesGlobalFilter(item, filters),
  );

  const todayHtml = `
    <section class="section-card" aria-labelledby="sec-today">
      <div class="section-header">
        <h2 id="sec-today" class="section-title">今天 (${esc(nowData.today)})</h2>
        <span class="mono-id">完成 ${doneToday.length} · 到期 ${dueToday.length}</span>
      </div>
      ${
        doneToday.length === 0 && dueToday.length === 0
          ? renderEmptyState("今天暂无已完成或到期任务")
          : `<div class="compact-list">
              ${dueToday
                .map((item) =>
                  renderCompactActionRow(
                    item,
                    `今日到期 · ${item.project} · ${item.assignee_display} · ETA ${formatShortDate(item.eta, tz)}`,
                  ),
                )
                .join("")}
              ${doneToday
                .map((item) =>
                  renderCompactActionRow(
                    item,
                    `今日完成 · ${item.project} · ${item.assignee_display}`,
                  ),
                )
                .join("")}
            </div>`
      }
    </section>
  `;

  const sys = nowData.system || {};
  const systemStrip = `
    <footer class="system-strip">
      <span>巡检心跳：${esc(sys.last_patrol_at ? formatRelativeTime(sys.last_patrol_at) : "尚无记录")}</span>
      <span>· 推送通道：${sys.webhook_ok ? "正常" : "异常"}</span>
      <span>· 自动领取：${sys.auto_mode === "on" ? "开启" : "关闭"}</span>
    </footer>
  `;

  return `
    <div class="now-desktop-grid">
      <div>
        ${ownerHtml}
        ${callHtml}
        ${alertsHtml}
      </div>
      <div>
        ${projectsHtml}
        ${todayHtml}
        ${systemStrip}
      </div>
    </div>
  `;
}

export function renderProjectsView(boardData, state) {
  if (!boardData) {
    return `<section class="section-card">${renderEmptyState("正在加载项目数据...")}</section>`;
  }

  const tz = boardData.timezone || "UTC";
  const filters = state.filters;
  const lanes = (boardData.projects || []).filter(
    (p) => !filters.project || p.name === filters.project,
  );

  if (lanes.length === 0) {
    return `<section class="section-card">${renderEmptyState("当前筛选条件下暂无项目")}</section>`;
  }

  const selectedProjectName =
    state.selectedProject && lanes.some((l) => l.name === state.selectedProject)
      ? state.selectedProject
      : lanes.length === 1
        ? lanes[0].name
        : null;

  // Project list overview when no single project is focused
  if (!selectedProjectName) {
    return `
      <section class="section-card">
        <div class="section-header">
          <h2 class="section-title">全部项目 (${lanes.length})</h2>
        </div>
        <div class="compact-list">
          ${lanes
            .map((lane) => {
              const pct =
                lane.progress.total > 0
                  ? Math.round((lane.progress.done / lane.progress.total) * 100)
                  : 0;
              return `
                <button type="button" class="project-row" data-select-project="${esc(lane.name)}">
                  <div class="project-row-left">
                    <div class="project-row-name">
                      ${lane.waiting_on_user ? renderStatusDot("orange") : renderStatusDot("blue")}
                      <span>${esc(lane.name)}</span>
                    </div>
                    <div class="project-row-meta">
                      当前里程碑：${esc(lane.current_milestone || "未归类")}
                      ${lane.next_delivery_date ? ` · 预计交付 ${esc(lane.next_delivery_date)}` : ""}
                    </div>
                  </div>
                  <div class="progress-wrap">
                    <div class="progress-bar">
                      <div class="progress-fill" data-pct="${pct}"></div>
                    </div>
                    <span class="progress-text">${lane.progress.done}/${lane.progress.total}</span>
                  </div>
                </button>
              `;
            })
            .join("")}
        </div>
      </section>
    `;
  }

  const lane = lanes.find((l) => l.name === selectedProjectName) || lanes[0];
  const selectedMilestone = state.selectedMilestone;

  const filteredTasks = (lane.tasks || []).filter((task) => {
    if (selectedMilestone && task.milestone !== selectedMilestone) return false;
    return matchesGlobalFilter(task, filters);
  });

  // Group tasks: 红灯 -> 等人 -> 进行中 -> 待开工 -> 已完成(折叠)
  const redTasks = filteredTasks.filter((t) => t.board_color === "pink");
  const waitingTasks = filteredTasks.filter(
    (t) => t.board_color === "orange" && (t.type === "ruling_request" || Boolean(t.block_waiting_on)),
  );
  const activeTasks = filteredTasks.filter((t) => t.board_color === "blue");
  const queuedTasks = filteredTasks.filter(
    (t) =>
      t.board_color === "orange" && !(t.type === "ruling_request" || Boolean(t.block_waiting_on)),
  );
  const doneTasks = filteredTasks.filter((t) => t.board_color === "green");

  const renderGroup = (title, color, list) => {
    if (list.length === 0) return "";
    return `
      <div class="group-block">
        <h3 class="group-heading">${renderStatusDot(color)} ${esc(title)} (${list.length})</h3>
        <div class="cards-stack">
          ${list.map((t) => renderTaskCard(t, tz)).join("")}
        </div>
      </div>
    `;
  };

  return `
    <div class="board-toolbar">
      ${
        lanes.length > 1
          ? `<button type="button" class="btn btn-sm" data-select-project="">← 返回项目列表</button>`
          : `<h2 class="section-title">${esc(lane.name)}</h2>`
      }
      <button type="button" class="btn btn-sm" data-load-more-done="1">
        ${
          state.daysBefore >= 30
            ? "已加载近 30 天已完成单"
            : `加载更早已完成单 (当前 ${state.daysBefore} 天)`
        }
      </button>
    </div>

    <section class="section-card">
      <div class="section-header">
        <h2 class="section-title">${esc(lane.name)}</h2>
        <span class="mono-id">当前 ${esc(lane.current_milestone || "未归类")} · ${lane.progress.done}/${lane.progress.total}</span>
      </div>
      <div class="milestone-strip">
        <button
          type="button"
          class="milestone-pill ${!selectedMilestone ? "is-selected" : ""}"
          data-select-milestone=""
        >全部里程碑</button>
        ${(lane.versions || []).map((v) => renderMilestonePill(v, selectedMilestone)).join("")}
      </div>

      ${renderGroup("红灯 / 卡住超时", "pink", redTasks)}
      ${renderGroup("等人 / 待拍板", "orange", waitingTasks)}
      ${renderGroup("进行中", "blue", activeTasks)}
      ${renderGroup("待开工", "orange", queuedTasks)}

      ${
        doneTasks.length > 0
          ? `<details class="done-collapse">
              <summary>
                <span>已完成 (${doneTasks.length})</span>
                <span>点击展开</span>
              </summary>
              <div class="cards-stack">
                ${doneTasks.map((t) => renderTaskCard(t, tz)).join("")}
              </div>
            </details>`
          : ""
      }

      ${
        filteredTasks.length === 0
          ? renderEmptyState("当前筛选条件下暂无任务")
          : ""
      }
    </section>
  `;
}

export function renderBoardView(boardData, state) {
  if (!boardData) {
    return `<section class="section-card">${renderEmptyState("正在加载白板数据...")}</section>`;
  }

  const tz = boardData.timezone || "UTC";
  const filters = state.filters;
  const days = boardData.timeline?.days || [];
  const today = boardData.today;
  const mode = state.boardMode; // "agenda" | "canvas"

  const lanes = (boardData.projects || [])
    .filter((p) => !filters.project || p.name === filters.project)
    .map((p) => ({
      ...p,
      tasks: (p.tasks || []).filter((t) => matchesGlobalFilter(t, filters)),
    }))
    .filter((p) => p.tasks.length > 0);

  const toolbar = `
    <div class="board-toolbar">
      <div class="segmented" role="tablist" aria-label="白板视图切换">
        <button type="button" class="seg-btn ${mode === "agenda" ? "is-active" : ""}" data-board-mode="agenda">日程</button>
        <button type="button" class="seg-btn ${mode === "canvas" ? "is-active" : ""}" data-board-mode="canvas">画布</button>
      </div>
      <button type="button" class="btn btn-sm" data-load-more-done="1">
        ${state.daysBefore >= 30 ? "窗口已达 30 天" : `向前扩展 (${state.daysBefore} 天)`}
      </button>
    </div>
  `;

  if (lanes.length === 0) {
    return `${toolbar}<section class="section-card">${renderEmptyState("当前筛选条件下白板为空")}</section>`;
  }

  if (mode === "agenda") {
    const allTasks = lanes.flatMap((l) => l.tasks);
    const byDate = new Map();
    for (const task of allTasks) {
      const dateKey = task.target_date || today;
      const list = byDate.get(dateKey) || [];
      list.push(task);
      byDate.set(dateKey, list);
    }
    const sortedDates = [...byDate.keys()].sort();
    return `
      ${toolbar}
      ${sortedDates
        .map((dateStr) => {
          const list = byDate.get(dateStr) || [];
          const isToday = dateStr === today;
          return `
            <section class="agenda-day">
              <div class="agenda-day-header">
                <span>${esc(dateStr)}</span>
                ${isToday ? `<span class="today-chip">今天</span>` : ""}
                <span class="mono-id">(${list.length})</span>
              </div>
              <div class="cards-stack">
                ${list.map((t) => renderTaskCard(t, tz)).join("")}
              </div>
            </section>
          `;
        })
        .join("")}
    `;
  }

  // Canvas view: timeline header + today vertical highlight + project swimlanes
  const colCount = days.length;
  return `
    ${toolbar}
    <div class="board-canvas-scroll" aria-label="项目时间轴白板">
      <div class="canvas-grid" data-canvas-cols="${colCount}">
        <div class="canvas-header-row" data-canvas-row="1">
          <div class="canvas-lane-col">项目泳道</div>
          ${days
            .map(
              (d) => `
            <div class="canvas-day-col ${d === today ? "is-today" : ""}">
              ${esc(d.slice(5))}
              ${d === today ? "<div>今天</div>" : ""}
            </div>`,
            )
            .join("")}
        </div>
        ${lanes
          .map((lane) => {
            const firstDay = days[0] || today;
            const lastDay = days[days.length - 1] || today;
            const bucketByDay = new Map(days.map((d) => [d, []]));
            for (const task of lane.tasks) {
              let col = task.target_date || today;
              if (col < firstDay) col = firstDay;
              if (col > lastDay) col = lastDay;
              if (!bucketByDay.has(col)) col = today;
              const arr = bucketByDay.get(col);
              if (arr) arr.push(task);
            }
            return `
              <div class="canvas-lane-row" data-canvas-row="1">
                <div class="canvas-lane-col">
                  <div>${esc(lane.name)}</div>
                  <div class="project-row-meta">${esc(lane.current_milestone || "未归类")} · ${lane.progress.done}/${lane.progress.total}</div>
                </div>
                ${days
                  .map((d) => {
                    const cellTasks = bucketByDay.get(d) || [];
                    return `
                      <div class="canvas-cell ${d === today ? "is-today" : ""}">
                        ${cellTasks
                          .map(
                            (t) => `
                          <button type="button" class="canvas-card ${esc(t.board_color)}" data-open-task="${esc(t.job_id)}">
                            <div class="canvas-card-title">${esc(t.title)}</div>
                            <div class="canvas-card-sub">${esc(t.assignee_display)} · ${esc(statusLabel(t.status))}</div>
                          </button>`,
                          )
                          .join("")}
                      </div>
                    `;
                  })
                  .join("")}
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
  `;
}

export function renderMembersView(membersData, state) {
  if (!membersData) {
    return `<section class="section-card">${renderEmptyState("正在加载成员状态...")}</section>`;
  }

  const filters = state.filters;
  const members = (membersData.members || []).filter((m) => {
    if (filters.member && m.id !== filters.member) return false;
    if (filters.search) {
      const q = filters.search.toLowerCase();
      if (
        !m.display_name.toLowerCase().includes(q) &&
        !m.id.toLowerCase().includes(q)
      ) {
        return false;
      }
    }
    return true;
  });

  if (members.length === 0) {
    return `<section class="section-card">${renderEmptyState("未找到匹配成员")}</section>`;
  }

  return `
    <div class="members-grid">
      ${members
        .map((m) => {
          const statusColor =
            m.status === "active"
              ? "green"
              : m.status === "trial"
                ? "blue"
                : m.status === "paused"
                  ? "orange"
                  : "pink";
          return `
            <article class="member-card">
              <div class="member-head">
                <div>
                  <div class="member-name">${esc(m.display_name)}</div>
                  <div class="mono-id">${esc(m.id)} · ${esc((m.roles || []).join(", ") || "成员")}</div>
                </div>
                ${renderStatusBadge(statusColor, memberStatusLabel(m.status))}
              </div>
              <div class="member-stats">
                <span>近 7 天完成任务：<strong>${m.done_7d}</strong></span>
                <span>最近活跃：${esc(m.last_active_at ? formatRelativeTime(m.last_active_at) : "暂无记录")}</span>
              </div>
              ${
                m.current_claims.length === 0
                  ? renderEmptyState("当前未领取进行中任务")
                  : m.current_claims
                      .map((c) => {
                        const leaseColor =
                          c.lease_state === "ok"
                            ? "green"
                            : c.lease_state === "expiring"
                              ? "orange"
                              : "pink";
                        return `
                          <button type="button" class="claim-row" data-open-task="${esc(c.job_id)}">
                            <div class="compact-row-main">
                              <div class="compact-row-title">${esc(c.title)}</div>
                              <div class="compact-row-sub">${esc(c.project)} · ${esc(statusLabel(c.status))}</div>
                            </div>
                            ${renderStatusBadge(leaseColor, leaseStateLabel(c.lease_state))}
                          </button>
                        `;
                      })
                      .join("")
              }
            </article>
          `;
        })
        .join("")}
    </div>
  `;
}

export function renderDetailSheetContent(detail) {
  const t = detail.task;
  const tz = detail.timezone || "UTC";

  const stepsHtml =
    t.steps && t.steps.length > 0
      ? `<div class="detail-block">
          <h3>步骤进度 (${t.current_step}/${t.steps.length})</h3>
          <ol class="step-list">
            ${t.steps
              .map((label, idx) => {
                const cls =
                  idx < t.current_step
                    ? "is-done"
                    : idx === t.current_step && t.status !== "done"
                      ? "is-current"
                      : "";
                return `<li class="step-item ${cls}">${idx + 1}. ${esc(label)}</li>`;
              })
              .join("")}
          </ol>
        </div>`
      : "";

  const etaHistoryHtml =
    detail.eta_history && detail.eta_history.length > 0
      ? `<div class="detail-block">
          <h3>ETA 改期记录 (${detail.eta_history.length})</h3>
          <ul class="timeline-list">
            ${detail.eta_history
              .map(
                (h) => `
              <li class="timeline-item">
                <strong>${esc(formatShortDate(h.eta, tz))}</strong>
                · 由 ${esc(h.changed_by)} 修改于 ${esc(formatRelativeTime(h.changed_at))}
              </li>`,
              )
              .join("")}
          </ul>
        </div>`
      : "";

  const threadHtml =
    detail.thread && detail.thread.length > 1
      ? `<div class="detail-block">
          <h3>回复链 (${detail.thread.length})</h3>
          <div class="compact-list">
            ${detail.thread
              .map(
                (node) => `
              <button
                type="button"
                class="thread-btn ${node.job_id === t.job_id ? "is-current" : ""}"
                data-open-task="${esc(node.job_id)}"
              >
                <span>${"↳ ".repeat(Math.min(node.depth, 4))}${esc(node.title)}</span>
                <span class="type-pill">${esc(typeLabel(node.type))}</span>
              </button>`,
              )
              .join("")}
          </div>
        </div>`
      : "";

  const eventsHtml =
    detail.events && detail.events.length > 0
      ? `<div class="detail-block">
          <h3>流转经过 (${detail.events.length})</h3>
          <ul class="timeline-list">
            ${detail.events
              .slice(-12)
              .reverse()
              .map((ev) => {
                const summaryPairs = Object.entries(ev.payload || {})
                  .map(([k, v]) => `${k}=${v}`)
                  .join(" · ");
                return `
                  <li class="timeline-item">
                    <strong>${esc(ev.action)}</strong> · ${esc(ev.actor)} · ${esc(formatShortDate(ev.at, tz))}
                    ${summaryPairs ? `<div class="compact-row-sub">${esc(summaryPairs)}</div>` : ""}
                  </li>
                `;
              })
              .join("")}
          </ul>
        </div>`
      : "";

  return `
    <div>
      <h2 id="detail-title" class="detail-title">${esc(t.title)}</h2>
      <div class="task-card-line2">
        ${renderStatusBadge(t.board_color, statusLabel(t.status))}
        <span>${esc(t.project)} / ${esc(t.milestone)}</span>
        ${t.auto_ok ? `<span class="type-pill">auto_ok</span>` : ""}
      </div>
    </div>

    <div class="detail-actions">
      <button type="button" class="btn" data-copy-id="${esc(t.job_id)}">复制单号</button>
      <button
        type="button"
        class="btn btn-primary"
        data-copy-sentence="${esc(t.job_id)}"
        data-copy-title="${esc(t.title)}"
      >复制成一句话</button>
    </div>

    ${
      t.block_reason
        ? `<div class="form-error">
            <strong>卡住原因：</strong>${esc(t.block_reason)}
            ${t.block_waiting_on ? `（在等：${esc(t.block_waiting_on)}）` : ""}
          </div>`
        : ""
    }

    ${
      t.alerts
        ? `<div class="form-error">
            <strong>当前告警：</strong>${esc(t.alerts.categories.map(categoryLabel).join(" / "))}
          </div>`
        : ""
    }

    <div class="detail-meta-grid">
      <div><span class="detail-meta-label">负责人</span>${esc(t.assignee_display)}</div>
      <div><span class="detail-meta-label">发起人</span>${esc(t.from_member)}</div>
      <div><span class="detail-meta-label">ETA</span>${esc(formatShortDate(t.eta, tz))}</div>
      <div><span class="detail-meta-label">最近更新</span>${esc(formatRelativeTime(t.updated_at))}</div>
    </div>

    ${stepsHtml}
    ${etaHistoryHtml}
    ${threadHtml}
    ${eventsHtml}
  `;
}
