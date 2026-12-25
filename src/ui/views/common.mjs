import { esc, fmtNum, dotColor, switchHtml } from '../dom.mjs';
import { SORT_OPTIONS } from '../state.mjs';
import { icon } from '../icons.mjs';

export const PALETTE = Object.freeze([
  '#2563EB',
  '#7C3AED',
  '#0891B2',
  '#D97706',
  '#059669',
  '#4F46E5',
  '#E11D48',
  '#B45309',
  '#0EA5E9',
  '#64748B',
]);

const BADGE_KINDS = new Set(['', 'ok', 'warn', 'danger', 'accent', 'mono']);

export function badgeHtml(text, kind = '', title = '') {
  const safeKind = BADGE_KINDS.has(kind) ? kind : '';
  const classes = ['sm-badge'];
  if (safeKind) classes.push(`sm-badge--${safeKind}`);
  return `<span class="${classes.join(' ')}" title="${esc(title || text)}">${esc(text)}</span>`;
}

export function dotHtml(color, cls = '') {
  const extra = typeof cls === 'string' ? cls.replace(/[^a-zA-Z0-9 _-]/g, '') : '';
  return `<span class="sm-dot sm-dot-8${extra ? ` ${extra}` : ''}" style="background-color:${dotColor(color)}" aria-hidden="true"></span>`;
}

export function groupDotsInner(groupIds, groupMap, max = 3) {
  const ids = Array.isArray(groupIds) ? groupIds : [];
  const groups = [];
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) continue;
    const g = groupMap?.get(id);
    if (!g) continue;
    seen.add(id);
    groups.push(g);
  }
  if (groups.length === 0) return { html: '', title: '', count: 0 };
  const shown = groups.slice(0, max);
  let html = shown.map((g) => dotHtml(g.color)).join('');
  if (groups.length > shown.length) {
    html += `<span class="sm-dots-more">+${groups.length - shown.length}</span>`;
  }
  return {
    html,
    title: groups.map((g) => g.name || g.id).join('、'),
    count: groups.length,
  };
}

export function groupDotsHtml(groupIds, groupMap, max = 3) {
  const inner = groupDotsInner(groupIds, groupMap, max);
  return `<span class="sm-group-dots" title="${esc(inner.title)}" aria-label="所属分组：${esc(inner.title || '无')}">${inner.html}</span>`;
}

export function controlSwitchHtml(opts) {
  return switchHtml(opts);
}

export function sortSelectHtml(sortBy = 'name', label = '排序方式') {
  const options = SORT_OPTIONS.map(
    (opt) =>
      `<option value="${esc(opt.value)}" ${opt.value === sortBy ? 'selected' : ''}>${esc(opt.label)}</option>`,
  ).join('');
  return `<select class="sm-select sm-sort-select" data-action="sort-change" aria-label="${esc(label)}" title="${esc(label)}">${options}</select>`;
}

export function searchSlotHtml(scope) {
  return `<div class="sm-search-slot" data-search-slot="${esc(scope)}"></div>`;
}

export function chipHtml({ filter, label, count, active = false, action, fid = '' }) {
  const classes = ['sm-chip'];
  if (active) classes.push('active');
  const resolvedFid = fid || `${action}:${filter}`;
  return `<button type="button" class="${classes.join(' ')}" aria-pressed="${active ? 'true' : 'false'}" data-action="${esc(action)}" data-filter="${esc(filter)}" data-fid="${esc(resolvedFid)}"><span class="sm-chip-label">${esc(label)}</span>${count !== undefined ? `<span class="sm-chip-count">${fmtNum(count)}</span>` : ''}</button>`;
}

export function contextBarHtml({ label, name, switchMarkup = '', menuAction = 'open-context-menu' }) {
  return `<div class="sm-context-bar" role="region" aria-label="窄屏上下文栏"><button type="button" class="sm-context-current" data-action="open-context-picker" data-fid="context-current" title="点击切换${esc(label)}"><span class="sm-context-kind">${esc(label)}</span><strong class="sm-context-name">${esc(name || '未选择')}</strong>${icon('chevron-down', 14)}</button><div class="sm-context-switch">${switchMarkup}</div><button type="button" class="sm-icon-btn" data-action="${esc(menuAction)}" data-fid="context-menu-btn" aria-label="更多上下文操作" title="更多操作">${icon('more', 18)}</button></div>`;
}

export function swatchMarkup(selectedColor) {
  return PALETTE.map(
    (color) =>
      `<button type="button" class="sm-swatch${color.toLowerCase() === String(selectedColor || '').toLowerCase() ? ' selected' : ''}" style="background-color:${dotColor(color)}" data-action="pick-color" data-color="${color}" aria-label="选择标识色 ${color}" aria-pressed="${color.toLowerCase() === String(selectedColor || '').toLowerCase()}" title="${color}"></button>`,
  ).join('');
}
