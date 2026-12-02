import { esc, formatHours, formatShortDate, statusLabel, typeLabel } from "./format.js";

export function renderStatusDot(color) {
  const safeColor = ["green", "blue", "orange", "pink"].includes(color) ? color : "orange";
  return `<span class="status-dot ${safeColor}" aria-hidden="true"></span>`;
}

export function renderStatusBadge(color, text) {
  const safeColor = ["green", "blue", "orange", "pink"].includes(color) ? color : "orange";
  return `<span class="status-badge ${safeColor}">${renderStatusDot(safeColor)}${esc(text)}</span>`;
}

export function renderTaskCard(card, timeZone) {
  const color = ["green", "blue", "orange", "pink"].includes(card.board_color)
    ? card.board_color
    : "orange";
  const stepText =
    card.steps_total > 0 ? `步骤 ${card.current_step}/${card.steps_total}` : "";
  const etaText = card.eta ? `ETA ${formatShortDate(card.eta, timeZone)}` : "";
  const overdueText =
    color === "pink" && card.overdue_hours > 0 ? `超时 ${formatHours(card.overdue_hours)}` : "";
  const blockText = card.block_reason ? `卡点：${card.block_reason}` : "";

  return `
    <article class="task-card ${color}" data-open-task="${esc(card.job_id)}" role="button" tabindex="0">
      <div class="task-card-line1">
        <span class="task-card-title">${esc(card.title)}</span>
        ${renderStatusBadge(color, statusLabel(card.status))}
      </div>
      <div class="task-card-line2">
        <span class="mono-id">${esc(card.job_id)}</span>
        <span class="type-pill">${esc(typeLabel(card.type))}</span>
        <span>${esc(card.project)}</span>
        ${card.milestone ? `<span>· ${esc(card.milestone)}</span>` : ""}
        <span>· ${esc(card.assignee_display)}</span>
      </div>
      <div class="task-card-line3">
        <span>${esc([stepText, etaText, overdueText, blockText].filter(Boolean).join(" · ") || `更新于 ${formatShortDate(card.updated_at, timeZone)}`)}</span>
        <button
          type="button"
          class="copy-mini"
          data-copy-sentence="${esc(card.job_id)}"
          data-copy-title="${esc(card.title)}"
          title="复制成一句话"
        >复制</button>
      </div>
    </article>
  `;
}

export function renderCompactActionRow(card, subText) {
  const isPink = card.board_color === "pink";
  return `
    <div class="compact-row ${isPink ? "is-pink" : ""}" data-open-task="${esc(card.job_id)}" role="button" tabindex="0">
      <div class="compact-row-main">
        <div class="compact-row-title">
          ${renderStatusDot(card.board_color)}
          <span>${esc(card.title)}</span>
        </div>
        <div class="compact-row-sub">${esc(subText)}</div>
      </div>
      <button
        type="button"
        class="copy-mini"
        data-copy-sentence="${esc(card.job_id)}"
        data-copy-title="${esc(card.title)}"
      >复制</button>
    </div>
  `;
}

export function renderMilestonePill(pill, selectedName) {
  const isSelected = selectedName && selectedName === pill.name;
  const cls = ["released", "in_progress", "planned"].includes(pill.status) ? pill.status : "planned";
  return `
    <button
      type="button"
      class="milestone-pill ${cls} ${isSelected ? "is-selected" : ""}"
      data-select-milestone="${esc(pill.name)}"
    >
      <span>${esc(pill.name)}</span>
      <span>${pill.done}/${pill.total}</span>
    </button>
  `;
}

export function renderEmptyState(text, calmGreen = false) {
  return `<p class="${calmGreen ? "calm-ok" : "calm-muted"}">${esc(text)}</p>`;
}
