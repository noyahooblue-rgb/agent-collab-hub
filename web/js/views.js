import {
  avatarChar,
  colorToDotClass,
  colorToTextClass,
  esc,
  formatDateWeekday,
  formatDurationZh,
  formatEventTime,
  formatLeaseCountdown,
  formatMonthDay,
  formatMonthDayTime,
  formatRelativeTime,
  formatRoles,
  highlightMatch,
  isPrereqTask,
  isShelvedTask,
  normalizeMilestoneName,
  normalizeProjectName,
  prereqDisplay,
  statusLabel,
  typeLabel,
} from "./format.js";

const CHEV_SVG =
  '<svg class="chev" width="8" height="14" viewBox="0 0 8 14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M1 1l6 6-6 6"></path></svg>';

const TILE_ICONS = {
  owner:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M12 6v8"></path><path d="M12 18.5v.5"></path></svg>',
  call:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"></path><path d="M10 21h4"></path></svg>',
  alert:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4l9 16H3z"></path><path d="M12 10v4"></path></svg>',
};

function renderSubtitleLine(dateStr, tz, lastSuccessAt, isStale) {
  if (isStale) {
    return `<button type="button" class="sub-stale" data-refresh-now="1">20 分钟没更新了，点这里重试</button>`;
  }
  const datePart = formatDateWeekday(dateStr, tz);
  const rel = lastSuccessAt ? `${formatRelativeTime(new Date(lastSuccessAt).toISOString())}更新` : "正在更新";
  return `<p class="sub">${esc(datePart ? `${datePart} · ${rel}` : rel)}</p>`;
}

/* ===========================
 * 01 / 08 / 09. NOW VIEW
 * =========================== */
export function renderNowView(nowData, state) {
  if (!nowData) {
    return `<div><h1 class="lt">现在</h1><p class="sub">正在加载...</p></div>`;
  }

  const tz = nowData.timezone || "UTC";
  const ownerItems = nowData.waiting_on_owner || [];
  const callGroups = nowData.waiting_on_call || [];
  const totalCallCount = callGroups.reduce((sum, g) => sum + (g.count || g.items?.length || 0), 0);
  const jobAlerts = nowData.alerts?.jobs || [];
  const sysAlerts = nowData.alerts?.system || [];
  const totalAlerts = jobAlerts.length + sysAlerts.length;
  const doneTodayCount = nowData.today_summary?.done?.length || 0;
  const dueTodayCount = nowData.today_summary?.due?.length || 0;

  const headerHtml = `
    <div>
      <h1 class="lt">现在</h1>
      ${renderSubtitleLine(nowData.today, tz, state.lastSuccessAt, state.isStale)}
    </div>
  `;

  // 08. Empty State: nothing waiting on owner, nothing waiting on call, zero alerts
  if (ownerItems.length === 0 && totalCallCount === 0 && totalAlerts === 0) {
    return `
      ${headerHtml}
      <div class="group empty-hero">
        <svg width="56" height="56" viewBox="0 0 56 56" aria-hidden="true">
          <circle cx="28" cy="28" r="28" class="empty-check-circle"></circle>
          <path d="M17 29l7 7 15-15" fill="none" stroke="#FFFFFF" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"></path>
        </svg>
        <h2 class="empty-hero-title">一切正常</h2>
        <p class="sub">没有要你处理的事，也没有卡住的单。</p>
      </div>
      <section>
        <div class="sh"><h2 class="st">今天</h2></div>
        <div class="group">
          <button type="button" class="row row-click" data-open-search="1">
            <span class="rb"><span class="rt">已完成</span></span>
            <span class="rv">${doneTodayCount} 张</span>
            ${CHEV_SVG}
          </button>
          <button type="button" class="row row-click" data-open-search="1">
            <span class="rb"><span class="rt">今天到期</span></span>
            <span class="rv">${dueTodayCount} 张</span>
            ${CHEV_SVG}
          </button>
        </div>
      </section>
    `;
  }

  // 3 Summary Tiles
  const tilesHtml = `
    <div class="tiles">
      <button type="button" class="tile" data-scroll-to="sec-owner">
        <span class="tile-top"><span class="ic bg-orange">${TILE_ICONS.owner}</span><span class="num">${ownerItems.length}</span></span>
        <span class="tl">等你</span>
      </button>
      <button type="button" class="tile" data-scroll-to="sec-call">
        <span class="tile-top"><span class="ic bg-blue">${TILE_ICONS.call}</span><span class="num">${totalCallCount}</span></span>
        <span class="tl">等你叫</span>
      </button>
      <button type="button" class="tile" data-scroll-to="sec-alerts">
        <span class="tile-top"><span class="ic bg-red">${TILE_ICONS.alert}</span><span class="num">${totalAlerts}</span></span>
        <span class="tl">红灯</span>
      </button>
    </div>
  `;

  // Section: 等你 (max 3 inline; expandable)
  const ownerShown = state.expandOwner ? ownerItems : ownerItems.slice(0, 3);
  const ownerSection =
    ownerItems.length > 0
      ? `
    <section id="sec-owner">
      <div class="sh">
        <h2 class="st">等你</h2>
        ${
          ownerItems.length > 3
            ? `<button type="button" class="more-link" data-toggle-expand-owner="1">${
                state.expandOwner ? "收起" : `查看全部 ${ownerItems.length} 条`
              }</button>`
            : ""
        }
      </div>
      <div class="group">
        ${ownerShown
          .map((item) => {
            const proj = normalizeProjectName(item.project);
            return `
              <button type="button" class="row ind row-click" data-open-task="${esc(item.job_id)}">
                <span class="dot bg-orange"></span>
                <span class="rb">
                  <span class="rt">${esc(item.title)}</span>
                  <span class="rs">${esc(proj)} · 等了 ${esc(formatDurationZh(item.waiting_hours))}</span>
                </span>
                ${CHEV_SVG}
              </button>
            `;
          })
          .join("")}
      </div>
    </section>
  `
      : "";

  // Section: 等你叫 (1 row per member with avatar + copy sentence button)
  const callSection =
    callGroups.length > 0
      ? `
    <section id="sec-call">
      <div class="sh"><h2 class="st">等你叫</h2></div>
      <div class="group">
        ${callGroups
          .map((g) => {
            const ids = (g.items || []).map((i) => i.job_id);
            const firstId = ids[0] || "";
            const sentence = `请处理队列单 ${ids.join("、")}`;
            return `
              <div class="row av">
                <span class="avc">${esc(avatarChar(g.display_name || g.member))}</span>
                <button type="button" class="rb row-btn-reset" data-open-task="${esc(firstId)}">
                  <span class="rt">${esc(g.display_name || g.member)}</span>
                  <span class="rs">${g.count} 张待处理 · 最早一张等了 ${esc(formatDurationZh(g.oldest_waiting_hours))}</span>
                </button>
                <button type="button" class="tint tint-sm" data-copy-raw="${esc(sentence)}">复制</button>
              </div>
            `;
          })
          .join("")}
      </div>
      <p class="foot">“复制”会生成一句话，例如“请处理队列单 a1b2c3d4、e5f6g7h8”，粘贴到对话里即可。</p>
    </section>
  `
      : "";

  // Section: 红灯 (max 2 rows + mandatory noise-reduction footnote)
  const shelvedCount = Number(nowData.shelved_count ?? nowData.alerts?.shelved_count ?? 0);
  const prereqCount = Number(nowData.waiting_prereq_count ?? nowData.alerts?.waiting_prereq_count ?? 0);
  const alertRows = [];
  for (const s of sysAlerts) {
    alertRows.push(`
      <div class="row ind">
        <span class="dot bg-red"></span>
        <span class="rb">
          <span class="rt">推送通道异常</span>
          <span class="rs">${esc(s.summary)}</span>
        </span>
      </div>
    `);
  }
  for (const a of jobAlerts) {
    const proj = normalizeProjectName(a.project);
    const hrs = a.first_detected_at
      ? Math.max(1, Math.round((Date.now() - Date.parse(a.first_detected_at)) / 3_600_000))
      : 1;
    const waitPart = a.block_waiting_on ? ` · 在等 ${a.block_waiting_on}` : "";
    alertRows.push(`
      <button type="button" class="row ind row-click" data-open-task="${esc(a.job_id)}">
        <span class="dot bg-red"></span>
        <span class="rb">
          <span class="rt">${esc(a.title || a.job_id)}</span>
          <span class="rs">${esc(proj)} · 卡住 ${hrs} 小时${esc(waitPart)}</span>
        </span>
        ${CHEV_SVG}
      </button>
    `);
  }
  const shownAlerts = alertRows.slice(0, 2);

  const alertsSection = `
    <section id="sec-alerts">
      <div class="sh"><h2 class="st">红灯</h2></div>
      ${
        shownAlerts.length > 0
          ? `<div class="group">${shownAlerts.join("")}</div>`
          : `<div class="group"><div class="row ind"><span class="dot bg-green"></span><span class="rb"><span class="rt">暂无红灯</span></span></div></div>`
      }
      <p class="foot">回执和通知不亮红灯。另有 ${shelvedCount} 张搁置、${prereqCount} 张等前置，不计入。</p>
    </section>
  `;

  // Section: 项目
  const projects = (nowData.projects || []).filter((p) => normalizeProjectName(p.name) !== "其他");
  const projectsSection = `
    <section>
      <div class="sh">
        <h2 class="st">项目</h2>
        <button type="button" class="more-link" data-goto-tab="projects">全部</button>
      </div>
      <div class="group">
        ${
          projects.length === 0
            ? `<div class="row"><span class="rb"><span class="rs">暂无进行中的项目</span></span></div>`
            : projects
                .map((p) => {
                  const pct =
                    p.progress.total > 0
                      ? Math.round((p.progress.done / p.progress.total) * 100)
                      : 0;
                  const ms = normalizeMilestoneName(p.current_milestone);
                  const meta = ms
                    ? `${ms} · ${p.progress.done}/${p.progress.total}${p.next_delivery_date ? ` · 下个交付 ${formatMonthDay(p.next_delivery_date, tz)}` : ""}`
                    : `进度 ${p.progress.done}/${p.progress.total}`;
                  return `
                    <button type="button" class="row row-click" data-jump-project="${esc(p.name)}">
                      <span class="rb">
                        <span class="rt">${esc(p.name)}</span>
                        <span class="rs">${esc(meta)}</span>
                        <span class="bar"><span class="barf" data-pct="${pct}"></span></span>
                      </span>
                    </button>
                  `;
                })
                .join("")
        }
      </div>
    </section>
  `;

  // Section: 今天
  const todaySection = `
    <section>
      <div class="sh"><h2 class="st">今天</h2></div>
      <div class="group">
        <button type="button" class="row row-click" data-open-search="1">
          <span class="rb"><span class="rt">已完成</span></span>
          <span class="rv">${doneTodayCount} 张</span>
          ${CHEV_SVG}
        </button>
        <button type="button" class="row row-click" data-open-search="1">
          <span class="rb"><span class="rt">今天到期</span></span>
          <span class="rv">${dueTodayCount} 张</span>
          ${CHEV_SVG}
        </button>
      </div>
    </section>
  `;

  return `${headerHtml}${tilesHtml}${ownerSection}${callSection}${alertsSection}${projectsSection}${todaySection}`;
}

/* ===========================
 * 02. PROJECTS LIST VIEW
 * =========================== */
export function renderProjectsListView(boardData, nowData, state) {
  if (!boardData) {
    return `<div><h1 class="lt">项目</h1><p class="sub">正在加载...</p></div>`;
  }

  const tz = boardData.timezone || "UTC";
  const rawLanes = boardData.projects || [];

  // Map waiting_on_owner count per project from nowData
  const ownerCountByProj = new Map();
  for (const item of nowData?.waiting_on_owner || []) {
    const p = normalizeProjectName(item.project);
    ownerCountByProj.set(p, (ownerCountByProj.get(p) || 0) + 1);
  }

  const namedLanes = [];
  let otherLane = null;
  for (const lane of rawLanes) {
    const normName = normalizeProjectName(lane.name);
    if (normName === "其他") {
      otherLane = { ...lane, displayName: "其他" };
    } else {
      namedLanes.push({ ...lane, displayName: normName });
    }
  }

  const isLaneDone = (lane) =>
    lane.progress.total > 0 && lane.progress.done === lane.progress.total &&
    !(lane.tasks || []).some((t) => t.status !== "done");

  const activeCount = namedLanes.filter((l) => !isLaneDone(l)).length;
  const doneCount = namedLanes.length - activeCount;

  const visibleLanes =
    state.projectScope === "active"
      ? namedLanes.filter((l) => !isLaneDone(l))
      : namedLanes;

  const cardsHtml = visibleLanes
    .map((lane) => {
      const pct =
        lane.progress.total > 0
          ? Math.round((lane.progress.done / lane.progress.total) * 100)
          : 0;
      const ms = normalizeMilestoneName(lane.current_milestone);
      const ownerCnt = ownerCountByProj.get(lane.displayName) || 0;
      const redCnt = (lane.tasks || []).filter(
        (t) => t.board_color === "pink" && !isShelvedTask(t) && !isPrereqTask(t),
      ).length;
      const inProgCnt = (lane.tasks || []).filter((t) => t.status === "in_progress").length;

      let tagHtml = "";
      if (ownerCnt > 0) {
        tagHtml = `<span class="tag o">等你 ${ownerCnt}</span>`;
      } else if (redCnt > 0) {
        tagHtml = `<span class="tag r">红灯 ${redCnt}</span>`;
      } else if (!ms) {
        tagHtml = `<span class="tag n">无里程碑</span>`;
      }

      const meta = ms
        ? `当前 ${ms} · 进度 ${lane.progress.done}/${lane.progress.total}${lane.next_delivery_date ? ` · 下个交付 ${formatMonthDay(lane.next_delivery_date, tz)}` : ""}`
        : `进度 ${lane.progress.done}/${lane.progress.total}${inProgCnt > 0 ? ` · ${inProgCnt} 张进行中` : ""}`;

      return `
        <div class="group">
          <button type="button" class="row row-proj row-click" data-select-project="${esc(lane.name)}">
            <span class="rb rb-gap6">
              <span class="rb-head">
                <span class="rt rt-bold">${esc(lane.displayName)}</span>
                ${tagHtml}
              </span>
              <span class="rs">${esc(meta)}</span>
              <span class="bar"><span class="barf" data-pct="${pct}"></span></span>
            </span>
          </button>
        </div>
      `;
    })
    .join("");

  const otherHtml = otherLane
    ? `
      <div>
        <p class="gh">没有归属项目的单</p>
        <div class="group">
          <button type="button" class="row row-click" data-select-project="${esc(otherLane.name)}">
            <span class="rb">
              <span class="rt">其他</span>
              <span class="rs">进度 ${otherLane.progress.done}/${otherLane.progress.total}</span>
            </span>
            ${CHEV_SVG}
          </button>
        </div>
        <p class="foot">没有里程碑的项目直接显示总进度，不再出现“未归类”。</p>
      </div>
    `
    : `<p class="foot">没有里程碑的项目直接显示总进度，不再出现“未归类”。</p>`;

  return `
    <div>
      <h1 class="lt">项目</h1>
      <p class="sub">${activeCount} 个进行中 · ${doneCount} 个已完成</p>
    </div>
    <div class="seg" role="group" aria-label="范围">
      <button type="button" class="segi ${state.projectScope === "active" ? "on" : ""}" data-project-scope="active">进行中</button>
      <button type="button" class="segi ${state.projectScope === "all" ? "on" : ""}" data-project-scope="all">全部</button>
    </div>
    ${cardsHtml || `<div class="group"><div class="row"><span class="rb"><span class="rs">暂无符合条件的项目</span></span></div></div>`}
    ${otherHtml}
  `;
}

/* ===========================
 * 03. PROJECT DETAIL VIEW
 * =========================== */
export function renderProjectDetailView(boardData, nowData, state) {
  const tz = boardData?.timezone || "UTC";
  const lane = (boardData?.projects || []).find((p) => p.name === state.selectedProject);
  if (!lane) {
    return `<h1 class="lt">项目</h1><div class="group"><div class="row"><span class="rb"><span class="rs">这个项目还没有单</span></span></div></div>`;
  }

  const displayName = normalizeProjectName(lane.name);
  const currentMs = normalizeMilestoneName(lane.current_milestone);
  const ownerTask = (nowData?.waiting_on_owner || []).find(
    (t) => normalizeProjectName(t.project) === displayName,
  );
  const waitingLabel = ownerTask?.title || lane.waiting_on_user || null;

  // 2x2 Summary KV Card
  const kvHtml = `
    <div class="group">
      <div class="kv">
        <div><div class="k">当前里程碑</div><div class="v">${esc(currentMs || "无里程碑")}</div></div>
        <div><div class="k">进度</div><div class="v">${lane.progress.done} / ${lane.progress.total}</div></div>
        <div><div class="k">下个交付</div><div class="v">${esc(lane.next_delivery_date ? formatMonthDay(lane.next_delivery_date, tz) : "未设定")}</div></div>
        <div><div class="k">等你</div><div class="v ${waitingLabel ? "c-tOrange" : "c-l2"}">${esc(waitingLabel || "无")}</div></div>
      </div>
    </div>
  `;

  // Milestone Pills Chain (excluding "未归类")
  const namedVersions = (lane.versions || []).filter((v) => normalizeMilestoneName(v.name) !== null);
  const pillsHtml =
    namedVersions.length > 0
      ? `
    <div>
      <p class="gh">里程碑</p>
      <div class="pills">
        ${namedVersions
          .map((v, idx) => {
            const cls =
              v.status === "released"
                ? "pill-released"
                : v.status === "in_progress"
                  ? "pill-in_progress"
                  : "pill-planned";
            const sel = state.selectedMilestone === v.name ? " is-selected" : "";
            const label =
              v.status === "released"
                ? `${v.name} 已发布`
                : v.status === "in_progress"
                  ? `${v.name}${v.target_date ? ` 预计 ${formatMonthDay(v.target_date, tz)}` : " 进行中"}`
                  : `${v.name} 规划中`;
            return `${idx > 0 ? '<span class="arrow" aria-hidden="true">→</span>' : ""}<button type="button" class="pill ${cls}${sel}" data-select-milestone="${esc(v.name)}">${esc(label)}</button>`;
          })
          .join("")}
      </div>
    </div>
  `
      : "";

  const tasks = (lane.tasks || []).filter((t) => {
    if (state.selectedMilestone && t.milestone !== state.selectedMilestone) return false;
    return true;
  });

  if (tasks.length === 0) {
    return `
      <h1 class="lt">${esc(displayName)}</h1>
      ${kvHtml}
      ${pillsHtml}
      <div class="group"><div class="row"><span class="rb"><span class="rs">这个项目还没有单</span></span></div></div>
    `;
  }

  // Group in exact spec order: 红灯 -> 等人 -> 进行中 -> 待开工 -> 暂缓 -> 已完成
  const deferred = [];
  const red = [];
  const waiting = [];
  const active = [];
  const queued = [];
  const done = [];

  for (const t of tasks) {
    if (t.status === "done") {
      done.push(t);
    } else if (isShelvedTask(t) || isPrereqTask(t)) {
      deferred.push(t);
    } else if (t.board_color === "pink") {
      red.push(t);
    } else if (
      t.board_color === "orange" &&
      (t.type === "ruling_request" || Boolean(t.block_waiting_on) || t.to_member === "user")
    ) {
      waiting.push(t);
    } else if (t.board_color === "blue") {
      active.push(t);
    } else {
      queued.push(t);
    }
  }

  const renderTaskRow = (t, dotCls, sub) => `
    <button type="button" class="row ind row-click" data-open-task="${esc(t.job_id)}">
      <span class="dot ${dotCls}"></span>
      <span class="rb">
        <span class="rt">${esc(t.title)}</span>
        <span class="rs">${esc(sub)}</span>
      </span>
      ${CHEV_SVG}
    </button>
  `;

  const renderGroup = (label, list, dotCls, subFn) => {
    if (list.length === 0) return "";
    return `
      <div>
        <p class="gh">${esc(label)} · ${list.length}</p>
        <div class="group">${list.map((t) => renderTaskRow(t, dotCls, subFn(t))).join("")}</div>
      </div>
    `;
  };

  const redHtml = renderGroup("红灯", red, "bg-red", (t) => {
    const hrs = formatDurationZh(t.overdue_hours || t.waiting_hours);
    const wait = t.block_waiting_on ? ` · 在等 ${t.block_waiting_on}` : "";
    return `${t.assignee_display} · 卡住 ${hrs}${wait}`;
  });

  const waitingHtml = renderGroup("等人", waiting, "bg-orange", (t) => {
    const target = t.block_waiting_on === "user" || t.to_member === "user" ? "等你" : `等 ${t.assignee_display}`;
    return `${target} · ${formatDurationZh(t.waiting_hours)}`;
  });

  const activeHtml = renderGroup("进行中", active, "bg-blue", (t) => {
    const parts = [t.assignee_display];
    if (t.steps_total > 0) parts.push(`第 ${t.current_step}/${t.steps_total} 步`);
    if (t.eta) parts.push(`预计 ${formatMonthDay(t.eta, tz)}`);
    return parts.join(" · ");
  });

  const queuedHtml = renderGroup("待开工", queued, "bg-orange", (t) => {
    const parts = [t.assignee_display, statusLabel(t.status)];
    if (t.eta) parts.push(`预计 ${formatMonthDay(t.eta, tz)}`);
    return parts.join(" · ");
  });

  const deferredHtml = renderGroup("暂缓", deferred, "bg-gray", (t) =>
    isShelvedTask(t)
      ? t.shelved_at
        ? `搁置 · ${formatMonthDayTime(t.shelved_at, tz)}`
        : "搁置"
      : `等前置：${prereqDisplay(t)}`,
  );

  const doneCountTotal = Math.max(done.length, lane.progress.done || 0);
  const doneHtml = `
    <div class="group">
      <button type="button" class="row row-click" data-toggle-done="1" aria-expanded="${state.expandDone ? "true" : "false"}">
        <span class="rb"><span class="rt">已完成</span></span>
        <span class="rv">${doneCountTotal}</span>
        ${CHEV_SVG}
      </button>
      ${
        state.expandDone
          ? done
              .map((t) =>
                renderTaskRow(
                  t,
                  "bg-green",
                  `${t.assignee_display} · 完成于 ${formatMonthDay(t.updated_at, tz)}`,
                ),
              )
              .join("") +
            (state.daysBefore < 30
              ? `<button type="button" class="row row-click" data-load-more-done="1"><span class="rb"><span class="rs c-tBlue">加载更早已完成单（当前近 ${state.daysBefore} 天）</span></span></button>`
              : "")
          : ""
      }
    </div>
  `;

  return `
    <h1 class="lt">${esc(displayName)}</h1>
    ${kvHtml}
    ${pillsHtml}
    ${redHtml}
    ${waitingHtml}
    ${activeHtml}
    ${queuedHtml}
    ${deferredHtml}
    ${doneHtml}
  `;
}

/* ===========================
 * 04 / 11. MEMBERS VIEW
 * =========================== */
export function renderMembersView(membersData, nowData) {
  if (!membersData) {
    return `<div><h1 class="lt">成员</h1><p class="sub">正在加载...</p></div>`;
  }

  // Exclude pure viewer-only accounts defensively
  const members = (membersData.members || []).filter((m) => {
    const roles = Array.isArray(m.roles) ? m.roles : [];
    return !(roles.length === 1 && roles[0] === "viewer");
  });

  const onCallMap = new Map();
  for (const g of nowData?.waiting_on_call || []) {
    onCallMap.set(g.member, g);
  }

  const working = [];
  const onDemand = [];
  const idleOrPaused = [];

  for (const m of members) {
    if (m.status === "paused" || m.status === "disabled") {
      idleOrPaused.push(m);
    } else if ((m.current_claims || []).length > 0) {
      working.push(m);
    } else if (onCallMap.has(m.id)) {
      onDemand.push(m);
    } else {
      idleOrPaused.push(m);
    }
  }

  const activeWorkingCount = working.length + onDemand.length;
  const pausedCount = members.filter((m) => m.status === "paused" || m.status === "disabled").length;

  const workingHtml =
    working.length > 0
      ? `
    <div>
      <p class="gh">在做</p>
      <div class="group">
        ${working
          .map((m) => {
            const c = m.current_claims[0];
            const leaseCls =
              c.lease_state === "expiring"
                ? "c-tOrange"
                : c.lease_state === "expired"
                  ? "c-tRed"
                  : "c-label";
            return `
              <button type="button" class="row av row-top row-click" data-open-task="${esc(c.job_id)}">
                <span class="avc">${esc(avatarChar(m.display_name))}</span>
                <span class="rb">
                  <span class="rb-head">
                    <span class="rt rt-bold">${esc(m.display_name)}</span>
                    <span class="rs rs-15">7天 ${m.done_7d} 张</span>
                  </span>
                  <span class="rs">${esc(formatRoles(m.roles))}</span>
                  <span class="rs ${leaseCls}">${esc(c.title)} · ${esc(formatLeaseCountdown(c.lease_expires_at, c.lease_state))}</span>
                </span>
              </button>
            `;
          })
          .join("")}
      </div>
    </div>
  `
      : "";

  const onDemandHtml =
    onDemand.length > 0
      ? `
    <div>
      <p class="gh">按需（要你叫才处理）</p>
      <div class="group">
        ${onDemand
          .map((m) => {
            const grp = onCallMap.get(m.id);
            const firstId = grp?.items?.[0]?.job_id || "";
            return `
              <button type="button" class="row av row-top row-click" data-open-task="${esc(firstId)}">
                <span class="avc">${esc(avatarChar(m.display_name))}</span>
                <span class="rb">
                  <span class="rb-head">
                    <span class="rt rt-bold">${esc(m.display_name)}</span>
                    <span class="rs rs-15">7天 ${m.done_7d} 张</span>
                  </span>
                  <span class="rs">${esc(formatRoles(m.roles))}</span>
                  <span class="rs c-tBlue">${grp.count} 张等你叫 · 最早 ${esc(formatDurationZh(grp.oldest_waiting_hours))}</span>
                </span>
              </button>
            `;
          })
          .join("")}
      </div>
    </div>
  `
      : "";

  const idlePausedHtml = `
    <div>
      <p class="gh">空闲与暂停</p>
      <div class="group">
        ${
          idleOrPaused.length === 0
            ? `<div class="row"><span class="rb"><span class="rs">暂无空闲或暂停成员</span></span></div>`
            : idleOrPaused
                .map((m) => {
                  const isPaused = m.status === "paused" || m.status === "disabled";
                  const trialText = m.status === "trial" ? " · 试用" : "";
                  if (isPaused) {
                    return `
                      <div class="row av">
                        <span class="avc muted">${esc(avatarChar(m.display_name))}</span>
                        <span class="rb">
                          <span class="rt rt-bold c-l2">${esc(m.display_name)}</span>
                          <span class="rs">${esc(formatRoles(m.roles))} · 暂停中</span>
                        </span>
                        <span class="tag n">暂停</span>
                      </div>
                    `;
                  }
                  return `
                    <div class="row av">
                      <span class="avc">${esc(avatarChar(m.display_name))}</span>
                      <span class="rb">
                        <span class="rt rt-bold">${esc(m.display_name)}</span>
                        <span class="rs">${esc(formatRoles(m.roles))}${trialText} · 空闲</span>
                      </span>
                      <span class="rs rs-15">7天 ${m.done_7d} 张</span>
                    </div>
                  `;
                })
                .join("")
        }
      </div>
      <p class="foot">“7天 N 张”按实际关单人统计，包括用回复关掉的单。只读查看账号不在名单里。</p>
    </div>
  `;

  return `
    <div>
      <h1 class="lt">成员</h1>
      <p class="sub">${activeWorkingCount} 人在做事 · ${pausedCount} 人暂停</p>
    </div>
    ${workingHtml}
    ${onDemandHtml}
    ${idlePausedHtml}
  `;
}

/* ===========================
 * 05 / 10. TASK DETAIL SHEET
 * =========================== */
export function renderDetailSheetContent(detail) {
  const t = detail.task;
  const tz = detail.timezone || "UTC";
  const projName = normalizeProjectName(t.project);
  const msName = normalizeMilestoneName(t.milestone);
  const dotCls = isShelvedTask(t) || isPrereqTask(t) ? "bg-gray" : colorToDotClass(t.board_color);
  const textCls = isShelvedTask(t) || isPrereqTask(t) ? "c-l2" : colorToTextClass(t.board_color);

  let statusLineText = statusLabel(t.status);
  if (isShelvedTask(t)) {
    statusLineText = t.shelved_at ? `搁置 · ${formatMonthDayTime(t.shelved_at, tz)}` : "搁置";
  } else if (isPrereqTask(t)) {
    statusLineText = `等前置：${prereqDisplay(t)}`;
  } else if (t.status === "blocked") {
    statusLineText = `卡住 ${formatDurationZh(t.overdue_hours || t.waiting_hours)}`;
  } else if (t.board_color === "pink" && t.overdue_hours > 0) {
    statusLineText = `超时 ${formatDurationZh(t.overdue_hours)}`;
  }

  const waitingSuffix = !isPrereqTask(t) && t.block_waiting_on ? `· 在等 ${t.block_waiting_on}` : "";
  const stepPct =
    t.steps_total > 0 ? Math.min(100, Math.round((t.current_step / t.steps_total) * 100)) : 0;

  const etaHist = detail.eta_history || [];
  const etaChangedText =
    etaHist.length > 0
      ? `${etaHist.length} 次（原 ${formatMonthDay(etaHist[0].eta, tz)}）`
      : null;

  const thread = detail.thread || [];
  const threadHtml =
    thread.length > 0
      ? `
    <div>
      <p class="gh">回复链（只显示标题）</p>
      <div class="group">
        ${thread
          .map((n) => {
            const route = n.to_member ? `${n.from_member} → ${n.to_member}` : n.from_member;
            return `
              <button type="button" class="row row-click" data-open-task="${esc(n.job_id)}">
                <span class="rb">
                  <span class="rt rt-15">${esc(n.title)}</span>
                  <span class="rs">${esc(route)} · ${esc(typeLabel(n.type))}</span>
                </span>
              </button>
            `;
          })
          .join("")}
      </div>
    </div>
  `
      : "";

  const jobEvents = detail.job_events || [];
  const jobEventsHtml =
    jobEvents.length > 0
      ? `
    <div>
      <p class="gh">单内记录（仅显示摘要）</p>
      <div class="group">
        ${jobEvents
          .map((ev) => {
            const route = ev.to_member
              ? `${ev.actor} → ${ev.to_member}`
              : ev.to_role
                ? `${ev.actor} → @${ev.to_role}`
                : ev.actor;
            return `
              <div class="row">
                <span class="rb">
                  <span class="rt rt-15">${esc(ev.title || ev.event_type)}</span>
                  <span class="rs">${esc(route)} · ${esc(ev.event_type)} · ${esc(formatEventTime(ev.created_at, tz))}</span>
                </span>
              </div>
            `;
          })
          .join("")}
      </div>
    </div>
  `
      : "";

  const formatAuditText = (ev) => {
    const p = ev.payload || {};
    if (ev.action === "submit") return "创建任务";
    if (ev.action === "acknowledge") return "签收";
    if (ev.action === "start" || ev.action === "takeover") return "领取";
    if (ev.action === "close") return "完成关单";
    if (ev.action === "accept") return "验收通过";
    if (ev.action === "reopen") return "退回重开";
    if (ev.action === "reassign") {
      return p.to_member ? `改派给 ${p.to_member}` : "改派处理人";
    }
    if (ev.action === "merge") {
      return p.merged_into ? `已合并至 ${p.merged_into}` : "合并关单";
    }
    if (ev.action === "merged_from") {
      return p.source_job_id ? `合并来源 ${p.source_job_id}` : "合入重复单";
    }
    if (ev.action === "job_event") {
      return p.event_type ? `单内追加：${p.event_type}` : "单内追加记录";
    }
    if (p.status === "blocked") {
      return p.block_waiting_on ? `卡住，在等 ${p.block_waiting_on}` : "标记卡住";
    }
    const parts = [];
    if (typeof p.current_step === "number") parts.push(`进度到第 ${p.current_step} 步`);
    if (p.eta) parts.push(`改期到 ${formatMonthDay(p.eta, tz)}`);
    if (parts.length > 0) return parts.join("，");
    return ev.action;
  };

  const eventDotCls = (ev) => {
    const p = ev.payload || {};
    if (p.status === "blocked" || ev.action === "patrol_alert") return "bg-red";
    if (ev.action === "close" || ev.action === "accept" || ev.action === "merge" || p.status === "done") return "bg-green";
    if (ev.action === "update_progress" || ev.action === "reopen" || p.status === "in_progress") return "bg-blue";
    return "bg-gray";
  };

  const events = [...(detail.events || [])].reverse().slice(0, 12);
  const eventsHtml =
    events.length > 0
      ? `
    <div>
      <p class="gh">经过</p>
      <div class="group tl-group">
        ${events
          .map(
            (ev) => `
          <div class="tl-item">
            <span class="tl-dot ${eventDotCls(ev)}"></span>
            <span class="rb">
              <span class="tl-text">${esc(formatAuditText(ev))}</span>
              <span class="rs">${esc(formatEventTime(ev.at, tz))} · ${esc(ev.actor)}</span>
            </span>
          </div>`,
          )
          .join("")}
      </div>
    </div>
  `
      : "";

  return `
    <div>
      <h2 class="detail-h2">${esc(t.title)}</h2>
      <div class="detail-status-line">
        <span class="dot ${dotCls}"></span>
        <span class="detail-status-text ${textCls}">${esc(statusLineText)}</span>
        ${waitingSuffix ? `<span class="rs rs-15">${esc(waitingSuffix)}</span>` : ""}
      </div>
      ${t.block_reason ? `<p class="detail-block-reason">卡住原因：${esc(t.block_reason)}</p>` : ""}
    </div>

    <div class="detail-copy-grid">
      <button type="button" class="tint tint-lg" data-copy-raw="${esc(t.job_id)}">复制单号</button>
      <button type="button" class="tint tint-lg" data-copy-raw="${esc(`请处理队列单 ${t.job_id}：${t.title}`)}">复制一句话</button>
    </div>

    <div class="group">
      <div class="row"><span class="rb"><span class="rs">项目</span></span><span class="rv c-label">${esc(msName ? `${projName} · ${msName}` : projName)}</span></div>
      ${
        t.next_actor_display && t.next_action
          ? `<div class="row"><span class="rb"><span class="rs">现在轮到</span></span><span class="rv c-tBlue">${esc(`${t.next_actor_display} · ${t.next_action}`)}</span></div>`
          : ""
      }
      <div class="row"><span class="rb"><span class="rs">负责人</span></span><span class="rv c-label">${esc(t.assignee_display)}</span></div>
      ${
        t.steps_total > 0
          ? `<div class="row step-row">
              <span class="step-row-head"><span class="rs">步骤</span><span class="step-val">第 ${t.current_step} / ${t.steps_total} 步</span></span>
              <span class="bar bar-flat"><span class="barf" data-pct="${stepPct}"></span></span>
            </div>`
          : ""
      }
      <div class="row"><span class="rb"><span class="rs">预计完成</span></span><span class="rv c-label">${esc(t.eta ? formatMonthDayTime(t.eta, tz) : "未设定")}</span></div>
      ${t.merged_into ? `<button type="button" class="row row-click" data-open-task="${esc(t.merged_into)}"><span class="rb"><span class="rs">已合并至</span></span><span class="rv c-tBlue">${esc(t.merged_into)}</span></button>` : ""}
      ${etaChangedText ? `<div class="row"><span class="rb"><span class="rs">改过期</span></span><span class="rv">${esc(etaChangedText)}</span></div>` : ""}
    </div>

    ${jobEventsHtml}
    ${threadHtml}
    ${eventsHtml}
  `;
}

/* ===========================
 * 06. SEARCH RESULTS
 * =========================== */
export function renderSearchResults(items, searchState) {
  const q = (searchState.query || "").trim();
  const filtered = items.filter((item) => {
    if (!searchState.showReceipts && (item.type === "receipt" || item.type === "notice")) {
      return false;
    }
    if (searchState.type) {
      if (searchState.type === "ruling") {
        if (item.type !== "ruling" && item.type !== "ruling_request") return false;
      } else if (item.type !== searchState.type) {
        return false;
      }
    }
    if (searchState.project && normalizeProjectName(item.project) !== searchState.project) {
      return false;
    }
    if (searchState.member) {
      const m = searchState.member;
      if (item.claimed_by !== m && item.to_member !== m && item.from_member !== m) return false;
    }
    if (q) {
      const ql = q.toLowerCase();
      if (
        !(item.title || "").toLowerCase().includes(ql) &&
        !(item.job_id || "").toLowerCase().includes(ql)
      ) {
        return false;
      }
    }
    return true;
  });

  if (filtered.length === 0) {
    const emptyMsg = q ? `没有找到“${q}”，试试单号` : "暂无匹配结果";
    return `
      <div class="group">
        <div class="row"><span class="rb"><span class="rs">${esc(emptyMsg)}</span></span></div>
      </div>
      <p class="foot">搜索只匹配标题和单号。筛选条件会记在这台设备上，下次打开保留。</p>
    `;
  }

  return `
    <p class="gh">${filtered.length} 条结果</p>
    <div class="group">
      ${filtered
        .slice(0, 40)
        .map((item) => {
          const dotCls = colorToDotClass(item.board_color);
          const proj = normalizeProjectName(item.project);
          return `
            <button type="button" class="row ind row-click" data-open-task="${esc(item.job_id)}">
              <span class="dot ${dotCls}"></span>
              <span class="rb">
                <span class="rt">${highlightMatch(item.title, q)}</span>
                <span class="rs">${highlightMatch(item.job_id, q)} · ${esc(proj)} · ${esc(typeLabel(item.type))} · ${esc(item.assignee_display)}</span>
              </span>
              ${CHEV_SVG}
            </button>
          `;
        })
        .join("")}
    </div>
    <p class="foot">搜索只匹配标题和单号。筛选条件会记在这台设备上，下次打开保留。</p>
  `;
}

/* ===========================
 * BOARD VIEW (preserved v1 dual-view)
 * =========================== */
export function renderBoardView(boardData, state) {
  const isHalloween = state.theme === "halloween";
  if (!boardData) {
    return `<div><h1 class="lt">${isHalloween ? "缝合怪工位" : "白板"}</h1><p class="sub">正在加载...</p></div>`;
  }

  const tz = boardData.timezone || "UTC";
  const days = boardData.timeline?.days || [];
  const today = boardData.today;
  const mode = state.boardMode;
  const lanes = (boardData.projects || []).filter((p) => (p.tasks || []).length > 0);

  const DAY_W = 200;
  const LEFT_W = 250;
  const CARD_W = 190;
  const CARD_H = 88;
  const CARD_GAP = 10;

  const legendHtml = `
    <div class="board-legend" aria-label="状态图例">
      <span class="leg-item"><span class="leg-swatch green"></span>${isHalloween ? "已完成 · 南瓜灯" : "已完成"}</span>
      <span class="leg-item"><span class="leg-swatch blue"></span>进行中</span>
      <span class="leg-item"><span class="leg-swatch orange"></span>等人处理</span>
      <span class="leg-item"><span class="leg-swatch pink"></span>${isHalloween ? "卡住 · 墓碑" : "超时/卡住"}</span>
    </div>
  `;

  const zoomPct = Math.round((state.boardZoom || 1) * 100);
  const header = `
    <div class="board-head-row">
      <div>
        <h1 class="lt">${isHalloween ? "缝合怪工位" : "白板"}</h1>
        <p class="sub">${isHalloween ? "五个 AI 缝在一条队列里干活" : "一眼看清：每个项目到哪了、谁在做、哪天完"}</p>
      </div>
      ${legendHtml}
    </div>
    <div class="board-toolbar">
      <div class="seg" role="tablist" aria-label="白板视图切换">
        <button type="button" class="segi ${mode === "agenda" ? "on" : ""}" data-board-mode="agenda">日程</button>
        <button type="button" class="segi ${mode === "canvas" ? "on" : ""}" data-board-mode="canvas">画布</button>
      </div>
      <div class="board-toolbar-right">
        ${
          mode === "canvas"
            ? `<div class="zoom-group" aria-label="画布缩放">
                <button type="button" class="zoom-btn" data-board-zoom="out" aria-label="缩小">−</button>
                <span class="zoom-val">${zoomPct}%</span>
                <button type="button" class="zoom-btn" data-board-zoom="in" aria-label="放大">+</button>
                <button type="button" class="zoom-btn zoom-reset" data-board-zoom="reset">重置</button>
              </div>`
            : ""
        }
        <button type="button" class="tint tint-sm" data-load-more-done="1">
          ${state.daysBefore >= 30 ? "窗口已达 30 天" : `向前扩展 (${state.daysBefore} 天)`}
        </button>
      </div>
    </div>
  `;

  if (lanes.length === 0) {
    return `${header}<div class="group"><div class="row"><span class="rb"><span class="rs">白板暂无任务</span></span></div></div>`;
  }

  if (mode === "agenda") {
    const allTasks = lanes.flatMap((l) => l.tasks || []);
    const byDate = new Map();
    for (const t of allTasks) {
      const k = t.target_date || today;
      const arr = byDate.get(k) || [];
      arr.push(t);
      byDate.set(k, arr);
    }
    const dates = [...byDate.keys()].sort();
    return `
      ${header}
      ${dates
        .map((d) => {
          const list = byDate.get(d) || [];
          const isToday = d === today;
          const label = isToday ? `${formatMonthDay(d, tz)} · 今天` : formatMonthDay(d, tz);
          return `
            <div>
              <p class="gh ${isToday ? "c-terracotta" : ""}">${esc(label)} · ${list.length}</p>
              <div class="group">
                ${list
                  .map((t) => {
                    const prereq = isPrereqTask(t);
                    const dotCls = prereq ? "bg-gray" : colorToDotClass(t.board_color);
                    const sub = prereq
                      ? `${normalizeProjectName(t.project)} · 等前置：${prereqDisplay(t)}`
                      : `${normalizeProjectName(t.project)} · ${t.assignee_display} · ${statusLabel(t.status)}`;
                    return `
                      <button type="button" class="row ind row-click" data-open-task="${esc(t.job_id)}">
                        <span class="dot ${dotCls}"></span>
                        <span class="rb">
                          <span class="rt">${esc(t.title)}</span>
                          <span class="rs">${esc(sub)}</span>
                        </span>
                        ${CHEV_SVG}
                      </button>`;
                  })
                  .join("")}
              </div>
            </div>
          `;
        })
        .join("")}
    `;
  }

  // Timeline Canvas View (aligned with Drive prototype spec)
  const trackW = Math.max(days.length, 1) * DAY_W;
  const totalW = LEFT_W + trackW;
  const firstDay = days[0] || today;
  const lastDay = days[days.length - 1] || today;
  const dayIndexOf = (ymd) => {
    const d = ymd || today;
    if (d <= firstDay) return 0;
    if (d >= lastDay) return days.length - 1;
    const idx = days.indexOf(d);
    if (idx >= 0) return idx;
    const diff = Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${firstDay}T00:00:00Z`)) / 86_400_000);
    return Math.max(0, Math.min(days.length - 1, diff));
  };

  const todayIdx = dayIndexOf(today);
  const todayX = LEFT_W + todayIdx * DAY_W + Math.round(DAY_W / 2);

  const axisTicksHtml = days
    .map(
      (d, idx) =>
        `<div class="tl-tick" data-left="${idx * DAY_W}" data-w="${DAY_W}">
          <span class="tl-tick-label">${esc(d.slice(5))}</span>
        </div>`,
    )
    .join("");

  const collapsedSet = state.collapsedLanes || new Set();

  const lanesHtml = lanes
    .map((lane) => {
      const projName = normalizeProjectName(lane.name);
      const isCollapsed = collapsedSet.has(lane.name);
      const ms = normalizeMilestoneName(lane.current_milestone);
      const namedVersions = (lane.versions || []).filter(
        (v) => normalizeMilestoneName(v.name) !== null,
      );
      const inProgCount = (lane.tasks || []).filter((t) => t.status === "in_progress").length;

      // Left 4-line summary
      const line1 = ms ? `当前 ${ms}` : `进度 ${lane.progress.done} / ${lane.progress.total}`;
      const line2 = ms
        ? `进度 ${lane.progress.done} / ${lane.progress.total}`
        : `${inProgCount} 张进行中`;
      const line3 = `下个交付 ${lane.next_delivery_date ? formatMonthDay(lane.next_delivery_date, tz) : "未设定"}`;
      const line4 = lane.waiting_on_user ? `等你：${lane.waiting_on_user}` : "";

      // Upper row inside swimlane: milestone pills aligned to timeline X-axis with arrows
      let prevPillRight = -20;
      const msNodes = namedVersions.map((v, idx) => {
        const rawX = v.target_date ? dayIndexOf(v.target_date) * DAY_W + 12 : idx * 170 + 12;
        const x = Math.max(rawX, prevPillRight + 28);
        const estW = Math.max(118, Math.min(188, (v.name.length + 7) * 12));
        prevPillRight = x + estW;
        const cls =
          v.status === "released"
            ? "pill-released"
            : v.status === "in_progress"
              ? "pill-in_progress"
              : "pill-planned";
        const lbl =
          v.status === "released"
            ? `${v.name} 已发布`
            : v.status === "in_progress"
              ? `${v.name}${v.target_date ? ` 预计 ${formatMonthDay(v.target_date, tz)}` : " 进行中"}`
              : `${v.name} 规划中`;
        return { x, estW, cls, lbl, prevRight: idx > 0 ? prevPillRight - estW : null };
      });

      const msTrackHtml =
        msNodes.length > 0
          ? `<div class="tl-ms-track" data-w="${trackW}">
              ${msNodes
                .map((n, idx) => {
                  const arrowHtml =
                    idx > 0
                      ? `<span class="tl-ms-arrow" data-left="${n.x - 22}">→</span>`
                      : "";
                  return `${arrowHtml}<span class="pill pill-xs tl-ms-pill ${n.cls}" data-left="${n.x}">${esc(n.lbl)}</span>`;
                })
                .join("")}
            </div>`
          : "";

      // Lower row inside swimlane: task cards aligned to timeline X-axis, stacked cleanly per day column
      const slotCountByCol = new Map();
      let maxRows = 1;
      const positionedCards = (lane.tasks || []).map((t) => {
        const colIdx = dayIndexOf(t.target_date || today);
        const rowIdx = slotCountByCol.get(colIdx) || 0;
        slotCountByCol.set(colIdx, rowIdx + 1);
        if (rowIdx + 1 > maxRows) maxRows = rowIdx + 1;

        const x = colIdx * DAY_W + 5;
        const y = rowIdx * (CARD_H + CARD_GAP) + 8;
        const prereq = isPrereqTask(t);
        const colorCls = prereq ? "prereq" : t.board_color;

        // 3 lines per prototype spec:
        // Line 1: title
        // Line 2: prominent "轮到 <who>：<action>" for open cards (or assignee · done)
        // Line 3: 已超时 N 小时 (if pink/overdue) OR 预计 M月D日
        const line2Text = prereq
          ? `等前置：${prereqDisplay(t)}`
          : t.status !== "done" && t.next_actor_display && t.next_action
            ? `轮到 ${t.next_actor_display}：${t.next_action}`
            : t.steps_total > 0 && t.status !== "done"
              ? `${t.assignee_display} · 第 ${t.current_step}/${t.steps_total} 步`
              : `${t.assignee_display} · ${statusLabel(t.status)}`;

        const isOverdue = !prereq && t.board_color === "pink" && (t.overdue_hours || 0) > 0;
        const line3Text = isOverdue
          ? `已超时 ${Math.max(1, Math.round(t.overdue_hours))} 小时`
          : t.eta
            ? `预计 ${formatMonthDay(t.eta, tz)}`
            : t.status === "done"
              ? `已完成 ${formatMonthDay(t.updated_at, tz)}`
              : `更新 ${formatMonthDay(t.updated_at, tz)}`;

        return `
          <button
            type="button"
            class="tl-card ${esc(colorCls)}"
            data-open-task="${esc(t.job_id)}"
            data-left="${x}"
            data-top="${y}"
            data-w="${CARD_W}"
          >
            <div class="tl-card-l1">${esc(t.title)}</div>
            <div class="tl-card-l2">${esc(line2Text)}</div>
            <div class="tl-card-l3 ${isOverdue ? "c-tRed" : ""}">${esc(line3Text)}</div>
          </button>
        `;
      });

      const cardsTrackH = Math.max(112, maxRows * (CARD_H + CARD_GAP) + 16);

      return `
        <section class="tl-lane ${isCollapsed ? "is-collapsed" : ""}" data-w="${totalW}">
          <div class="tl-lane-left" data-w="${LEFT_W}">
            <div class="tl-lane-head">
              <span class="lane-title">${esc(projName)}</span>
              <button
                type="button"
                class="lane-collapse-btn"
                data-toggle-lane="${esc(lane.name)}"
                aria-expanded="${isCollapsed ? "false" : "true"}"
                aria-label="${isCollapsed ? "展开泳道" : "折叠泳道"}"
              >${isCollapsed ? "▸" : "▾"}</button>
            </div>
            <div class="lane-summary">
              <div class="lane-sum-line lane-sum-strong">${esc(line1)}</div>
              <div class="lane-sum-line">${esc(line2)}</div>
              <div class="lane-sum-line">${esc(line3)}</div>
              ${line4 ? `<div class="lane-sum-line c-tOrange">${esc(line4)}</div>` : ""}
            </div>
          </div>
          ${
            isCollapsed
              ? `<div class="tl-lane-collapsed-hint">已折叠 · 共 ${(lane.tasks || []).length} 张任务卡</div>`
              : `<div class="tl-lane-right" data-w="${trackW}">
                  ${msTrackHtml}
                  <div class="tl-cards-track" data-w="${trackW}" data-h="${cardsTrackH}">
                    ${positionedCards.join("")}
                  </div>
                </div>`
          }
        </section>
      `;
    })
    .join("");

  return `
    ${header}
    <div id="tl-viewport" class="tl-viewport" aria-label="项目时间轴画布">
      <div class="tl-stage" data-w="${totalW}" data-scale="${state.boardZoom || 1}">
        <div class="tl-today-line" data-left="${todayX}">
          <span class="tl-today-badge">今天</span>
        </div>
        <div class="tl-axis-row" data-w="${totalW}">
          <div class="tl-axis-gutter" data-w="${LEFT_W}">项目 / 摘要</div>
          <div class="tl-axis-track" data-w="${trackW}">
            ${axisTicksHtml}
          </div>
        </div>
        <div class="tl-lanes-wrap">
          ${lanesHtml}
        </div>
      </div>
    </div>
  `;
}
