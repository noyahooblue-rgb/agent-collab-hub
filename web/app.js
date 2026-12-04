import {
  AuthError,
  clearToken,
  fetchBoardLite,
  fetchSpaceMembers,
  fetchSpaceNow,
  fetchSpaceTask,
  getSavedToken,
  saveToken,
} from "./js/api.js";
import {
  copyText,
  formatRelativeTime,
  normalizeProjectName,
  typeLabel,
} from "./js/format.js";
import {
  renderBoardView,
  renderDetailSheetContent,
  renderMembersView,
  renderNowView,
  renderProjectDetailView,
  renderProjectsListView,
  renderSearchResults,
} from "./js/views.js";

const SEARCH_STORAGE_KEY = "ach_space_search_v2";
const THEME_STORAGE_KEY = "ach_theme";
const REFRESH_INTERVAL_MS = 60_000;
const STALE_THRESHOLD_MS = 20 * 60_000;

function loadSavedSearch() {
  try {
    const raw = localStorage.getItem(SEARCH_STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw);
      return {
        query: "",
        type: typeof p.type === "string" ? p.type : "",
        project: typeof p.project === "string" ? p.project : "",
        member: typeof p.member === "string" ? p.member : "",
        showReceipts: Boolean(p.showReceipts),
      };
    }
  } catch {
    // ignore
  }
  return { query: "", type: "", project: "", member: "", showReceipts: false };
}

function loadSavedTheme() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === "halloween" ? "halloween" : "";
  } catch {
    return "";
  }
}

function persistSearch(s) {
  try {
    localStorage.setItem(
      SEARCH_STORAGE_KEY,
      JSON.stringify({
        type: s.type,
        project: s.project,
        member: s.member,
        showReceipts: s.showReceipts,
      }),
    );
  } catch {
    // ignore
  }
}

const state = {
  token: getSavedToken(),
  activeTab: "now",
  theme: loadSavedTheme(), // "" | "halloween"
  boardMode: window.innerWidth >= 900 ? "canvas" : "agenda",
  boardZoom: 1,
  collapsedLanes: new Set(),
  daysBefore: 2,
  projectScope: "active", // "active" | "all"
  selectedProject: null,
  selectedMilestone: null,
  expandOwner: false,
  expandDone: false,
  searchOpen: false,
  search: loadSavedSearch(),
  nowData: null,
  boardData: null,
  membersData: null,
  lastSuccessAt: 0,
  isStale: false,
  isRefreshing: false,
  refreshTimerId: null,
  freshnessTimerId: null,
  toastTimerId: null,
};

const els = {
  loginView: document.getElementById("login-view"),
  loginForm: document.getElementById("login-form"),
  tokenInput: document.getElementById("token-input"),
  loginError: document.getElementById("login-error"),
  loginSubmit: document.getElementById("login-submit"),
  appShell: document.getElementById("app-shell"),
  navRow: document.getElementById("nav-row"),
  btnNavBack: document.getElementById("btn-nav-back"),
  navBackLabel: document.getElementById("nav-back-label"),
  btnOpenSearch: document.getElementById("btn-open-search"),
  btnMoreMenu: document.getElementById("btn-more-menu"),
  moreMenu: document.getElementById("more-menu"),
  moreUpdated: document.getElementById("more-updated"),
  mainContent: document.getElementById("main-content"),
  tabButtons: [...document.querySelectorAll("[data-tab]")],
  searchView: document.getElementById("search-view"),
  searchInput: document.getElementById("search-input"),
  btnSearchCancel: document.getElementById("btn-search-cancel"),
  searchTypeBtns: [...document.querySelectorAll("[data-search-type]")],
  searchProject: document.getElementById("search-project"),
  searchProjectLabel: document.getElementById("search-project-label"),
  searchMember: document.getElementById("search-member"),
  searchMemberLabel: document.getElementById("search-member-label"),
  btnSearchReceipts: document.getElementById("btn-search-receipts"),
  searchResults: document.getElementById("search-results"),
  detailScrim: document.getElementById("detail-scrim"),
  detailSheet: document.getElementById("detail-sheet"),
  detailGrab: document.getElementById("detail-grab"),
  detailTopMeta: document.getElementById("detail-top-meta"),
  detailBody: document.getElementById("detail-body"),
  btnDetailClose: document.getElementById("btn-detail-close"),
  toast: document.getElementById("toast"),
};

function showToast(message) {
  els.toast.textContent = message;
  els.toast.hidden = false;
  clearTimeout(state.toastTimerId);
  state.toastTimerId = setTimeout(() => {
    els.toast.hidden = true;
  }, 2000);
}

function applyTheme() {
  if (state.theme === "halloween") {
    document.documentElement.dataset.theme = "halloween";
  } else {
    delete document.documentElement.dataset.theme;
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, state.theme);
  } catch {
    // ignore
  }
}

function hydrateDynamicLayout(rootEl) {
  for (const fill of rootEl.querySelectorAll(".barf[data-pct]")) {
    const pct = Math.max(0, Math.min(100, Number(fill.getAttribute("data-pct")) || 0));
    fill.style.width = `${pct}%`;
  }
  for (const el of rootEl.querySelectorAll("[data-w]")) {
    el.style.width = `${Number(el.getAttribute("data-w"))}px`;
  }
  for (const el of rootEl.querySelectorAll("[data-h]")) {
    el.style.height = `${Number(el.getAttribute("data-h"))}px`;
  }
  for (const el of rootEl.querySelectorAll("[data-left]")) {
    el.style.left = `${Number(el.getAttribute("data-left"))}px`;
  }
  for (const el of rootEl.querySelectorAll("[data-top]")) {
    el.style.top = `${Number(el.getAttribute("data-top"))}px`;
  }
  const stage = rootEl.querySelector(".tl-stage[data-scale]");
  if (stage) {
    const scale = Number(stage.getAttribute("data-scale")) || 1;
    stage.style.transform = scale === 1 ? "" : `scale(${scale})`;
  }
  bindTimelinePan(rootEl);
}

function bindTimelinePan(rootEl) {
  const vp = rootEl.querySelector("#tl-viewport");
  if (!vp || vp.dataset.panBound === "1") return;
  vp.dataset.panBound = "1";
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;

  vp.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button, a, input")) return;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    origLeft = vp.scrollLeft;
    origTop = vp.scrollTop;
    vp.classList.add("is-dragging");
  });
  vp.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    vp.scrollLeft = origLeft - (e.clientX - startX);
    vp.scrollTop = origTop - (e.clientY - startY);
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    vp.classList.remove("is-dragging");
  };
  vp.addEventListener("pointerup", endDrag);
  vp.addEventListener("pointercancel", endDrag);
  vp.addEventListener("pointerleave", endDrag);
}

function closeMoreMenu() {
  els.moreMenu.hidden = true;
  els.btnMoreMenu.setAttribute("aria-expanded", "false");
}

function updateFreshness() {
  const staleNow = state.lastSuccessAt > 0 && Date.now() - state.lastSuccessAt > STALE_THRESHOLD_MS;
  state.isStale = staleNow;
  if (state.lastSuccessAt) {
    els.moreUpdated.textContent = `更新于 ${formatRelativeTime(new Date(state.lastSuccessAt).toISOString())}`;
  } else {
    els.moreUpdated.textContent = "尚未更新";
  }
  if (state.activeTab === "now" && !els.appShell.hidden) {
    renderActiveTab();
  }
}

function renderActiveTab() {
  for (const btn of els.tabButtons) {
    const isCur = btn.dataset.tab === state.activeTab;
    btn.classList.toggle("on", isCur);
    if (isCur) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }

  const isProjectDetail = state.activeTab === "projects" && Boolean(state.selectedProject);
  els.btnNavBack.hidden = !isProjectDetail;
  els.navRow.classList.toggle("split", isProjectDetail);
  if (isProjectDetail) {
    els.navBackLabel.textContent = "项目";
  }

  els.mainContent.classList.toggle("compact-gap", isProjectDetail);
  els.mainContent.classList.toggle("is-board-wide", state.activeTab === "board");

  let html = "";
  if (state.activeTab === "now") {
    html = renderNowView(state.nowData, state);
  } else if (state.activeTab === "projects") {
    html = isProjectDetail
      ? renderProjectDetailView(state.boardData, state.nowData, state)
      : renderProjectsListView(state.boardData, state.nowData, state);
  } else if (state.activeTab === "board") {
    html = renderBoardView(state.boardData, state);
  } else if (state.activeTab === "members") {
    html = renderMembersView(state.membersData, state.nowData);
  }

  els.mainContent.innerHTML = html;
  hydrateDynamicLayout(els.mainContent);
}

function collectSearchableItems() {
  const byId = new Map();
  for (const lane of state.boardData?.projects || []) {
    for (const t of lane.tasks || []) byId.set(t.job_id, t);
  }
  for (const t of state.nowData?.waiting_on_owner || []) {
    if (!byId.has(t.job_id)) byId.set(t.job_id, t);
  }
  for (const g of state.nowData?.waiting_on_call || []) {
    for (const t of g.items || []) {
      if (!byId.has(t.job_id)) byId.set(t.job_id, t);
    }
  }
  for (const t of state.nowData?.today_summary?.done || []) {
    if (!byId.has(t.job_id)) byId.set(t.job_id, t);
  }
  return [...byId.values()];
}

function updateSearchControlsAndResults() {
  for (const btn of els.searchTypeBtns) {
    btn.classList.toggle("on", (btn.dataset.searchType || "") === state.search.type);
  }

  const projects = new Set();
  for (const lane of state.boardData?.projects || []) {
    projects.add(normalizeProjectName(lane.name));
  }
  for (const p of state.nowData?.projects || []) {
    projects.add(normalizeProjectName(p.name));
  }
  const projOpts = ['<option value="">项目：全部</option>'];
  for (const p of [...projects].sort()) {
    const sel = p === state.search.project ? " selected" : "";
    projOpts.push(`<option value="${p.replace(/"/g, "&quot;")}"${sel}>项目：${p}</option>`);
  }
  els.searchProject.innerHTML = projOpts.join("");
  const chevron =
    '<svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 4l4 4 4-4"></path></svg>';
  els.searchProjectLabel.innerHTML = `项目：${state.search.project || "全部"}${chevron}`;

  const members = new Map();
  for (const m of state.membersData?.members || []) {
    const roles = Array.isArray(m.roles) ? m.roles : [];
    if (!(roles.length === 1 && roles[0] === "viewer")) {
      members.set(m.id, m.display_name || m.id);
    }
  }
  const memOpts = ['<option value="">成员：全部</option>'];
  for (const [id, name] of members.entries()) {
    const sel = id === state.search.member ? " selected" : "";
    memOpts.push(`<option value="${id.replace(/"/g, "&quot;")}"${sel}>成员：${name}</option>`);
  }
  els.searchMember.innerHTML = memOpts.join("");
  const curMemberName = state.search.member
    ? members.get(state.search.member) || state.search.member
    : "全部";
  els.searchMemberLabel.innerHTML = `成员：${curMemberName}${chevron}`;

  els.btnSearchReceipts.classList.toggle("on", state.search.showReceipts);
  els.btnSearchReceipts.setAttribute("aria-checked", String(state.search.showReceipts));

  els.searchResults.innerHTML = renderSearchResults(collectSearchableItems(), state.search);
}

async function openSearchView() {
  closeMoreMenu();
  state.searchOpen = true;
  els.searchView.hidden = false;
  els.searchInput.value = state.search.query;
  updateSearchControlsAndResults();
  els.searchInput.focus();

  if (!state.boardData || !state.membersData) {
    await refreshData(true);
    if (state.searchOpen) updateSearchControlsAndResults();
  }
}

function closeSearchView() {
  state.searchOpen = false;
  els.searchView.hidden = true;
}

function showLogin(errorMsg = "") {
  stopAutoRefresh();
  closeMoreMenu();
  closeSearchView();
  closeDetailSheet();
  els.appShell.hidden = true;
  els.loginView.hidden = false;
  if (errorMsg) {
    els.loginError.textContent = errorMsg;
    els.loginError.hidden = false;
  } else {
    els.loginError.hidden = true;
  }
  els.tokenInput.value = "";
  els.tokenInput.focus();
}

function showApp() {
  els.loginView.hidden = true;
  els.appShell.hidden = false;
  startAutoRefresh();
}

function handleAuthFailure(err) {
  clearToken();
  state.token = "";
  state.nowData = null;
  state.boardData = null;
  state.membersData = null;
  state.lastSuccessAt = 0;
  const friendly =
    err.status === 401
      ? "这枚令牌无效或已停用，请换一枚。"
      : err.status === 403
        ? "这枚令牌没有查看权限，请换一枚。"
        : err.message || "令牌不对，请重试。";
  showLogin(friendly);
}

async function refreshData(forceAll = false) {
  if (!state.token || state.isRefreshing) return;
  state.isRefreshing = true;

  try {
    if (forceAll || state.activeTab === "now" || !state.nowData) {
      state.nowData = await fetchSpaceNow(state.token);
    }
    if (
      forceAll ||
      state.activeTab === "projects" ||
      state.activeTab === "board" ||
      state.searchOpen
    ) {
      state.boardData = await fetchBoardLite(state.token, state.daysBefore, 5);
    }
    if (forceAll || state.activeTab === "members" || state.searchOpen) {
      state.membersData = await fetchSpaceMembers(state.token);
    }
    state.lastSuccessAt = Date.now();
    state.isStale = false;
    updateFreshness();
    renderActiveTab();
    if (state.searchOpen) updateSearchControlsAndResults();
  } catch (err) {
    if (err instanceof AuthError) {
      handleAuthFailure(err);
    } else {
      updateFreshness();
      showToast(err instanceof Error ? err.message : "刷新失败");
    }
  } finally {
    state.isRefreshing = false;
  }
}

function startAutoRefresh() {
  stopAutoRefresh();
  state.refreshTimerId = setInterval(() => {
    if (document.visibilityState === "visible") {
      refreshData(false);
    }
  }, REFRESH_INTERVAL_MS);
  state.freshnessTimerId = setInterval(updateFreshness, 15_000);
}

function stopAutoRefresh() {
  if (state.refreshTimerId) {
    clearInterval(state.refreshTimerId);
    state.refreshTimerId = null;
  }
  if (state.freshnessTimerId) {
    clearInterval(state.freshnessTimerId);
    state.freshnessTimerId = null;
  }
}

async function openDetailSheet(jobId) {
  if (!state.token || !jobId) return;
  closeMoreMenu();
  els.detailTopMeta.textContent = `${jobId} · 加载中`;
  els.detailBody.innerHTML = `<p class="rs">正在加载任务详情...</p>`;
  els.detailScrim.hidden = false;
  els.detailSheet.hidden = false;

  try {
    const detail = await fetchSpaceTask(state.token, jobId);
    els.detailTopMeta.textContent = `${detail.task.job_id} · ${typeLabel(detail.task.type)}`;
    els.detailBody.innerHTML = renderDetailSheetContent(detail);
    hydrateDynamicLayout(els.detailBody);
  } catch (err) {
    if (err instanceof AuthError) {
      handleAuthFailure(err);
    } else {
      els.detailBody.innerHTML = `<p class="login-error">${
        err instanceof Error ? err.message : "无法加载任务详情"
      }</p>`;
    }
  }
}

function closeDetailSheet() {
  els.detailScrim.hidden = true;
  els.detailSheet.hidden = true;
}

async function switchTab(tabName) {
  if (!["now", "projects", "board", "members"].includes(tabName)) return;
  closeMoreMenu();
  closeSearchView();
  state.activeTab = tabName;
  if (tabName !== "projects") {
    state.selectedProject = null;
    state.selectedMilestone = null;
    state.expandDone = false;
  }
  renderActiveTab();

  const needsFetch =
    (tabName === "now" && !state.nowData) ||
    ((tabName === "projects" || tabName === "board") && !state.boardData) ||
    (tabName === "members" && !state.membersData);
  if (needsFetch) {
    await refreshData(false);
  }
}

function logout() {
  clearToken();
  state.token = "";
  state.nowData = null;
  state.boardData = null;
  state.membersData = null;
  state.lastSuccessAt = 0;
  showLogin();
  showToast("已退出并清除令牌");
}

/* ===========================
 * Event Bindings
 * =========================== */
els.loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const raw = els.tokenInput.value.trim();
  if (!raw) return;
  els.loginSubmit.disabled = true;
  els.loginError.hidden = true;

  try {
    const nowData = await fetchSpaceNow(raw);
    saveToken(raw);
    state.token = raw;
    state.nowData = nowData;
    state.lastSuccessAt = Date.now();
    state.isStale = false;
    showApp();
    updateFreshness();
    renderActiveTab();
  } catch (err) {
    const msg =
      err instanceof AuthError && err.status === 401
        ? "这枚令牌已停用或不对，请换一枚。"
        : err instanceof Error
          ? err.message
          : "登录失败";
    els.loginError.textContent = msg;
    els.loginError.hidden = false;
  } finally {
    els.loginSubmit.disabled = false;
  }
});

els.btnOpenSearch.addEventListener("click", openSearchView);
els.btnSearchCancel.addEventListener("click", closeSearchView);

els.btnMoreMenu.addEventListener("click", (e) => {
  e.stopPropagation();
  const nextHidden = !els.moreMenu.hidden;
  els.moreMenu.hidden = nextHidden;
  els.btnMoreMenu.setAttribute("aria-expanded", String(!nextHidden));
});

document.addEventListener("click", (e) => {
  if (!els.moreMenu.hidden && !e.target.closest(".more-wrap")) {
    closeMoreMenu();
  }
});

els.btnNavBack.addEventListener("click", () => {
  state.selectedProject = null;
  state.selectedMilestone = null;
  state.expandDone = false;
  renderActiveTab();
});

for (const btn of els.tabButtons) {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
}

// Search Controls
els.searchInput.addEventListener("input", () => {
  state.search.query = els.searchInput.value;
  updateSearchControlsAndResults();
});

for (const btn of els.searchTypeBtns) {
  btn.addEventListener("click", () => {
    state.search.type = btn.dataset.searchType || "";
    persistSearch(state.search);
    updateSearchControlsAndResults();
  });
}

els.searchProject.addEventListener("change", () => {
  state.search.project = els.searchProject.value;
  persistSearch(state.search);
  updateSearchControlsAndResults();
});

els.searchMember.addEventListener("change", () => {
  state.search.member = els.searchMember.value;
  persistSearch(state.search);
  updateSearchControlsAndResults();
});

els.btnSearchReceipts.addEventListener("click", () => {
  state.search.showReceipts = !state.search.showReceipts;
  persistSearch(state.search);
  updateSearchControlsAndResults();
});

// Detail Sheet Close + Swipe Down to Dismiss
els.btnDetailClose.addEventListener("click", closeDetailSheet);
els.detailScrim.addEventListener("click", closeDetailSheet);

let touchStartY = 0;
els.detailSheet.addEventListener(
  "touchstart",
  (e) => {
    if (els.detailBody.scrollTop <= 0 && e.touches[0]) {
      touchStartY = e.touches[0].clientY;
    } else {
      touchStartY = 0;
    }
  },
  { passive: true },
);
els.detailSheet.addEventListener(
  "touchend",
  (e) => {
    if (touchStartY && e.changedTouches[0] && e.changedTouches[0].clientY - touchStartY > 90) {
      closeDetailSheet();
    }
    touchStartY = 0;
  },
  { passive: true },
);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!els.detailSheet.hidden) closeDetailSheet();
    else if (state.searchOpen) closeSearchView();
    else closeMoreMenu();
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.token) {
    refreshData(false);
  }
});

// Global Delegated Clicks
document.addEventListener("click", async (e) => {
  const copyBtn = e.target.closest("[data-copy-raw]");
  if (copyBtn) {
    e.stopPropagation();
    const raw = copyBtn.getAttribute("data-copy-raw") || "";
    try {
      await copyText(raw);
      showToast("已复制");
    } catch {
      showToast("复制失败");
    }
    return;
  }

  const refreshBtn = e.target.closest("[data-refresh-now]");
  if (refreshBtn) {
    closeMoreMenu();
    await refreshData(false);
    showToast("已刷新");
    return;
  }

  const logoutBtn = e.target.closest("[data-logout]");
  if (logoutBtn) {
    logout();
    return;
  }

  const themeBtn = e.target.closest("[data-toggle-theme]");
  if (themeBtn) {
    state.theme = state.theme === "halloween" ? "" : "halloween";
    applyTheme();
    renderActiveTab();
    showToast(state.theme === "halloween" ? "已切换到万圣主题" : "已恢复默认主题");
    return;
  }

  const openSearchBtn = e.target.closest("[data-open-search]");
  if (openSearchBtn) {
    await openSearchView();
    return;
  }

  const scrollBtn = e.target.closest("[data-scroll-to]");
  if (scrollBtn) {
    const id = scrollBtn.getAttribute("data-scroll-to");
    const target = id ? document.getElementById(id) : null;
    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }

  const openTaskBtn = e.target.closest("[data-open-task]");
  if (openTaskBtn) {
    const id = openTaskBtn.getAttribute("data-open-task");
    if (id) await openDetailSheet(id);
    return;
  }

  const expandOwnerBtn = e.target.closest("[data-toggle-expand-owner]");
  if (expandOwnerBtn) {
    state.expandOwner = !state.expandOwner;
    renderActiveTab();
    return;
  }

  const gotoTabBtn = e.target.closest("[data-goto-tab]");
  if (gotoTabBtn) {
    await switchTab(gotoTabBtn.getAttribute("data-goto-tab"));
    return;
  }

  const jumpProjBtn = e.target.closest("[data-jump-project]");
  if (jumpProjBtn) {
    state.selectedProject = jumpProjBtn.getAttribute("data-jump-project");
    state.selectedMilestone = null;
    state.expandDone = false;
    await switchTab("projects");
    return;
  }

  const selectProjBtn = e.target.closest("[data-select-project]");
  if (selectProjBtn) {
    state.selectedProject = selectProjBtn.getAttribute("data-select-project") || null;
    state.selectedMilestone = null;
    state.expandDone = false;
    renderActiveTab();
    return;
  }

  const scopeBtn = e.target.closest("[data-project-scope]");
  if (scopeBtn) {
    state.projectScope = scopeBtn.getAttribute("data-project-scope") || "active";
    renderActiveTab();
    return;
  }

  const msBtn = e.target.closest("[data-select-milestone]");
  if (msBtn) {
    const val = msBtn.getAttribute("data-select-milestone");
    state.selectedMilestone = state.selectedMilestone === val ? null : val;
    renderActiveTab();
    return;
  }

  const toggleDoneBtn = e.target.closest("[data-toggle-done]");
  if (toggleDoneBtn) {
    state.expandDone = !state.expandDone;
    renderActiveTab();
    return;
  }

  const boardModeBtn = e.target.closest("[data-board-mode]");
  if (boardModeBtn) {
    state.boardMode = boardModeBtn.getAttribute("data-board-mode") || "agenda";
    renderActiveTab();
    return;
  }

  const zoomBtn = e.target.closest("[data-board-zoom]");
  if (zoomBtn) {
    const dir = zoomBtn.getAttribute("data-board-zoom");
    if (dir === "in") state.boardZoom = Math.min(1.4, Math.round((state.boardZoom + 0.15) * 100) / 100);
    else if (dir === "out") state.boardZoom = Math.max(0.6, Math.round((state.boardZoom - 0.15) * 100) / 100);
    else state.boardZoom = 1;
    renderActiveTab();
    return;
  }

  const toggleLaneBtn = e.target.closest("[data-toggle-lane]");
  if (toggleLaneBtn) {
    const laneName = toggleLaneBtn.getAttribute("data-toggle-lane");
    if (laneName) {
      if (state.collapsedLanes.has(laneName)) state.collapsedLanes.delete(laneName);
      else state.collapsedLanes.add(laneName);
      renderActiveTab();
    }
    return;
  }

  const loadMoreBtn = e.target.closest("[data-load-more-done]");
  if (loadMoreBtn) {
    if (state.daysBefore < 30) {
      state.daysBefore = state.daysBefore < 7 ? 7 : state.daysBefore < 14 ? 14 : 30;
      state.boardData = null;
      await refreshData(false);
    }
  }
});

// Bootstrap
async function init() {
  applyTheme();
  if (!state.token) {
    showLogin();
    return;
  }
  showApp();
  await refreshData(false);
}

init();
