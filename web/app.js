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
import { copyText, formatRelativeTime, typeLabel } from "./js/format.js";
import {
  renderBoardView,
  renderDetailSheetContent,
  renderMembersView,
  renderNowView,
  renderProjectsView,
} from "./js/views.js";

const FILTERS_STORAGE_KEY = "ach_space_filters_v1";
const REFRESH_INTERVAL_MS = 60_000;
const STALE_THRESHOLD_MS = 20 * 60_000;

function loadSavedFilters() {
  try {
    const raw = localStorage.getItem(FILTERS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        project: typeof parsed.project === "string" ? parsed.project : "",
        member: typeof parsed.member === "string" ? parsed.member : "",
        type: typeof parsed.type === "string" ? parsed.type : "",
        search: "",
      };
    }
  } catch {
    // ignore
  }
  return { project: "", member: "", type: "", search: "" };
}

function persistFilters(filters) {
  try {
    localStorage.setItem(
      FILTERS_STORAGE_KEY,
      JSON.stringify({
        project: filters.project,
        member: filters.member,
        type: filters.type,
      }),
    );
  } catch {
    // ignore
  }
}

const state = {
  token: getSavedToken(),
  activeTab: "now",
  boardMode: window.innerWidth >= 900 ? "canvas" : "agenda",
  daysBefore: 2,
  selectedProject: null,
  selectedMilestone: null,
  expandOwner: false,
  expandedCallMember: null,
  filters: loadSavedFilters(),
  nowData: null,
  boardData: null,
  membersData: null,
  lastSuccessAt: 0,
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
  freshnessLabel: document.getElementById("freshness-label"),
  staleBanner: document.getElementById("stale-banner"),
  btnFilterToggle: document.getElementById("btn-filter-toggle"),
  filterBadge: document.getElementById("filter-badge"),
  filterPanel: document.getElementById("filter-panel"),
  filterSearch: document.getElementById("filter-search"),
  filterProject: document.getElementById("filter-project"),
  filterMember: document.getElementById("filter-member"),
  filterType: document.getElementById("filter-type"),
  btnFilterClear: document.getElementById("btn-filter-clear"),
  btnRefresh: document.getElementById("btn-refresh"),
  btnStaleRefresh: document.getElementById("btn-stale-refresh"),
  btnLogout: document.getElementById("btn-logout"),
  mainContent: document.getElementById("main-content"),
  tabButtons: [...document.querySelectorAll(".tab-item")],
  detailBackdrop: document.getElementById("detail-backdrop"),
  detailSheet: document.getElementById("detail-sheet"),
  detailJobId: document.getElementById("detail-job-id"),
  detailTypePill: document.getElementById("detail-type-pill"),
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
  }, 2200);
}

function updateFreshnessUI() {
  if (!state.lastSuccessAt) {
    els.freshnessLabel.textContent = "数据时间：--";
    els.staleBanner.hidden = true;
    return;
  }
  const iso = new Date(state.lastSuccessAt).toISOString();
  els.freshnessLabel.textContent = `数据时间：${formatRelativeTime(iso)}`;
  const isStale = Date.now() - state.lastSuccessAt > STALE_THRESHOLD_MS;
  els.staleBanner.hidden = !isStale;
}

function updateFilterOptions() {
  const projects = new Set();
  for (const p of state.nowData?.projects || []) projects.add(p.name);
  for (const p of state.boardData?.projects || []) projects.add(p.name);

  const currentProject = state.filters.project;
  const projectOpts = ['<option value="">全部项目</option>'];
  for (const name of [...projects].sort()) {
    const sel = name === currentProject ? " selected" : "";
    projectOpts.push(`<option value="${name.replace(/"/g, "&quot;")}"${sel}>${name}</option>`);
  }
  els.filterProject.innerHTML = projectOpts.join("");

  const members = new Map();
  for (const m of state.membersData?.members || []) {
    members.set(m.id, m.display_name || m.id);
  }
  for (const g of state.nowData?.waiting_on_call || []) {
    if (!members.has(g.member)) members.set(g.member, g.display_name || g.member);
  }
  const currentMember = state.filters.member;
  const memberOpts = ['<option value="">全部成员</option>'];
  for (const [id, name] of members.entries()) {
    const sel = id === currentMember ? " selected" : "";
    memberOpts.push(`<option value="${id.replace(/"/g, "&quot;")}"${sel}>${name}</option>`);
  }
  els.filterMember.innerHTML = memberOpts.join("");

  els.filterType.value = state.filters.type;
  els.filterSearch.value = state.filters.search;

  const activeCount = [
    state.filters.project,
    state.filters.member,
    state.filters.type,
    state.filters.search,
  ].filter(Boolean).length;
  els.filterBadge.textContent = String(activeCount);
  els.filterBadge.hidden = activeCount === 0;
}

function hydrateDynamicLayout() {
  // Apply progress bar widths and canvas grid columns via CSSOM (no inline style attributes in HTML)
  for (const fill of els.mainContent.querySelectorAll(".progress-fill[data-pct]")) {
    const pct = Math.max(0, Math.min(100, Number(fill.getAttribute("data-pct")) || 0));
    fill.style.width = `${pct}%`;
  }
  const grid = els.mainContent.querySelector(".canvas-grid[data-canvas-cols]");
  if (grid) {
    const cols = Number(grid.getAttribute("data-canvas-cols")) || 8;
    const template = `160px repeat(${cols}, minmax(110px, 1fr))`;
    for (const row of grid.querySelectorAll("[data-canvas-row]")) {
      row.style.gridTemplateColumns = template;
    }
  }
}

function renderActiveTab() {
  for (const btn of els.tabButtons) {
    const isCurrent = btn.dataset.tab === state.activeTab;
    btn.classList.toggle("is-active", isCurrent);
    if (isCurrent) {
      btn.setAttribute("aria-current", "page");
    } else {
      btn.removeAttribute("aria-current");
    }
  }

  let html = "";
  if (state.activeTab === "now") {
    html = renderNowView(state.nowData, state);
  } else if (state.activeTab === "projects") {
    html = renderProjectsView(state.boardData, state);
  } else if (state.activeTab === "board") {
    html = renderBoardView(state.boardData, state);
  } else if (state.activeTab === "members") {
    html = renderMembersView(state.membersData, state);
  }

  els.mainContent.innerHTML = html;
  hydrateDynamicLayout();
}

function showLogin(errorMessage = "") {
  stopAutoRefresh();
  closeDetailSheet();
  els.appShell.hidden = true;
  els.loginView.hidden = false;
  if (errorMessage) {
    els.loginError.textContent = errorMessage;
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
  showLogin(err.message || "鉴权失败，请重新输入查看令牌。");
}

async function refreshTabData(forceAll = false) {
  if (!state.token || state.isRefreshing) return;
  state.isRefreshing = true;
  els.btnRefresh.classList.add("is-spinning");

  try {
    if (forceAll || state.activeTab === "now" || !state.nowData) {
      state.nowData = await fetchSpaceNow(state.token);
    }
    if (
      forceAll ||
      state.activeTab === "projects" ||
      state.activeTab === "board"
    ) {
      state.boardData = await fetchBoardLite(state.token, state.daysBefore, 5);
    }
    if (forceAll || state.activeTab === "members") {
      state.membersData = await fetchSpaceMembers(state.token);
    }
    state.lastSuccessAt = Date.now();
    updateFreshnessUI();
    updateFilterOptions();
    renderActiveTab();
  } catch (err) {
    if (err instanceof AuthError) {
      handleAuthFailure(err);
    } else {
      updateFreshnessUI();
      showToast(err instanceof Error ? err.message : "刷新失败");
    }
  } finally {
    state.isRefreshing = false;
    els.btnRefresh.classList.remove("is-spinning");
  }
}

function startAutoRefresh() {
  stopAutoRefresh();
  state.refreshTimerId = setInterval(() => {
    if (document.visibilityState === "visible") {
      refreshTabData(false);
    }
  }, REFRESH_INTERVAL_MS);
  state.freshnessTimerId = setInterval(updateFreshnessUI, 15_000);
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
  els.detailJobId.textContent = jobId;
  els.detailTypePill.textContent = "加载中...";
  els.detailBody.innerHTML = `<p class="calm-muted">正在获取任务详情...</p>`;
  els.detailBackdrop.hidden = false;
  els.detailSheet.hidden = false;

  try {
    const detail = await fetchSpaceTask(state.token, jobId);
    els.detailJobId.textContent = detail.task.job_id;
    els.detailTypePill.textContent = typeLabel(detail.task.type);
    els.detailBody.innerHTML = renderDetailSheetContent(detail);
  } catch (err) {
    if (err instanceof AuthError) {
      handleAuthFailure(err);
    } else {
      els.detailBody.innerHTML = `<p class="form-error">${
        err instanceof Error ? err.message : "无法加载任务详情"
      }</p>`;
    }
  }
}

function closeDetailSheet() {
  els.detailBackdrop.hidden = true;
  els.detailSheet.hidden = true;
}

async function switchTab(tabName) {
  if (!["now", "projects", "board", "members"].includes(tabName)) return;
  state.activeTab = tabName;
  renderActiveTab();

  // Lazy-fetch tab dataset if not cached yet (Projects & Board share boardData!)
  const needsFetch =
    (tabName === "now" && !state.nowData) ||
    ((tabName === "projects" || tabName === "board") && !state.boardData) ||
    (tabName === "members" && !state.membersData);

  if (needsFetch) {
    await refreshTabData(false);
  }
}

// Event Listeners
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
    showApp();
    updateFreshnessUI();
    updateFilterOptions();
    renderActiveTab();
  } catch (err) {
    els.loginError.textContent = err instanceof Error ? err.message : "验证失败";
    els.loginError.hidden = false;
  } finally {
    els.loginSubmit.disabled = false;
  }
});

els.btnFilterToggle.addEventListener("click", () => {
  const nextHidden = !els.filterPanel.hidden;
  els.filterPanel.hidden = nextHidden;
  els.btnFilterToggle.setAttribute("aria-expanded", String(!nextHidden));
});

els.filterSearch.addEventListener("input", () => {
  state.filters.search = els.filterSearch.value.trim();
  updateFilterOptions();
  renderActiveTab();
});

els.filterProject.addEventListener("change", () => {
  state.filters.project = els.filterProject.value;
  state.selectedMilestone = null;
  persistFilters(state.filters);
  updateFilterOptions();
  renderActiveTab();
});

els.filterMember.addEventListener("change", () => {
  state.filters.member = els.filterMember.value;
  persistFilters(state.filters);
  updateFilterOptions();
  renderActiveTab();
});

els.filterType.addEventListener("change", () => {
  state.filters.type = els.filterType.value;
  persistFilters(state.filters);
  updateFilterOptions();
  renderActiveTab();
});

els.btnFilterClear.addEventListener("click", () => {
  state.filters = { project: "", member: "", type: "", search: "" };
  state.selectedMilestone = null;
  persistFilters(state.filters);
  updateFilterOptions();
  renderActiveTab();
});

els.btnRefresh.addEventListener("click", () => refreshTabData(false));
els.btnStaleRefresh.addEventListener("click", () => refreshTabData(false));

els.btnLogout.addEventListener("click", () => {
  clearToken();
  state.token = "";
  state.nowData = null;
  state.boardData = null;
  state.membersData = null;
  state.lastSuccessAt = 0;
  showLogin();
  showToast("已退出并清除本机令牌");
});

for (const btn of els.tabButtons) {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
}

els.btnDetailClose.addEventListener("click", closeDetailSheet);
els.detailBackdrop.addEventListener("click", closeDetailSheet);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !els.detailSheet.hidden) {
    closeDetailSheet();
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.token) {
    refreshTabData(false);
  }
});

// Delegated interactions in main content & detail sheet
async function handleDelegatedClick(e) {
  const copySentenceBtn = e.target.closest("[data-copy-sentence]");
  if (copySentenceBtn) {
    e.stopPropagation();
    const id = copySentenceBtn.getAttribute("data-copy-sentence");
    const title = copySentenceBtn.getAttribute("data-copy-title") || "";
    try {
      await copyText(`请处理队列单 ${id}：${title}`);
      showToast(`已复制：请处理队列单 ${id}`);
    } catch {
      showToast("复制失败，请手动复制");
    }
    return;
  }

  const copyIdBtn = e.target.closest("[data-copy-id]");
  if (copyIdBtn) {
    e.stopPropagation();
    const id = copyIdBtn.getAttribute("data-copy-id");
    try {
      await copyText(id);
      showToast(`已复制单号 ${id}`);
    } catch {
      showToast("复制失败");
    }
    return;
  }

  const openTaskEl = e.target.closest("[data-open-task]");
  if (openTaskEl) {
    openDetailSheet(openTaskEl.getAttribute("data-open-task"));
    return;
  }

  const expandOwnerBtn = e.target.closest("[data-toggle-expand-owner]");
  if (expandOwnerBtn) {
    state.expandOwner = !state.expandOwner;
    renderActiveTab();
    return;
  }

  const callMemberBtn = e.target.closest("[data-toggle-call-member]");
  if (callMemberBtn) {
    const member = callMemberBtn.getAttribute("data-toggle-call-member");
    state.expandedCallMember = state.expandedCallMember === member ? null : member;
    renderActiveTab();
    return;
  }

  const gotoTabBtn = e.target.closest("[data-goto-tab]");
  if (gotoTabBtn) {
    switchTab(gotoTabBtn.getAttribute("data-goto-tab"));
    return;
  }

  const jumpProjBtn = e.target.closest("[data-jump-project]");
  if (jumpProjBtn) {
    state.selectedProject = jumpProjBtn.getAttribute("data-jump-project");
    state.selectedMilestone = null;
    switchTab("projects");
    return;
  }

  const selectProjBtn = e.target.closest("[data-select-project]");
  if (selectProjBtn) {
    const val = selectProjBtn.getAttribute("data-select-project");
    state.selectedProject = val || null;
    state.selectedMilestone = null;
    renderActiveTab();
    return;
  }

  const selectMsBtn = e.target.closest("[data-select-milestone]");
  if (selectMsBtn) {
    const val = selectMsBtn.getAttribute("data-select-milestone");
    state.selectedMilestone = val || null;
    renderActiveTab();
    return;
  }

  const boardModeBtn = e.target.closest("[data-board-mode]");
  if (boardModeBtn) {
    state.boardMode = boardModeBtn.getAttribute("data-board-mode");
    renderActiveTab();
    return;
  }

  const loadMoreBtn = e.target.closest("[data-load-more-done]");
  if (loadMoreBtn) {
    if (state.daysBefore < 30) {
      state.daysBefore = state.daysBefore < 7 ? 7 : state.daysBefore < 14 ? 14 : 30;
      state.boardData = null;
      await refreshTabData(false);
    }
  }
}

els.mainContent.addEventListener("click", handleDelegatedClick);
els.detailBody.addEventListener("click", handleDelegatedClick);

// Bootstrap
async function init() {
  if (!state.token) {
    showLogin();
    return;
  }
  showApp();
  await refreshTabData(false);
}

init();
