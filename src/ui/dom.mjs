import { isHexColor } from './state.mjs';

const searchCache = new Map();

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function fmtNum(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return Math.round(num).toLocaleString('en-US');
}

export function signedNum(value) {
  const num = Math.round(Number(value) || 0);
  return num > 0 ? `+${fmtNum(num)}` : fmtNum(num);
}

export function dotColor(value, fallback = '#64748B') {
  if (isHexColor(value)) return value;
  return isHexColor(fallback) ? fallback : '#64748B';
}

export function attrData(obj = {}) {
  let out = '';
  for (const [key, val] of Object.entries(obj)) {
    if (val === undefined || val === null) continue;
    if (!/^data-[a-z0-9-]+$/i.test(key)) continue;
    out += ` ${key}="${esc(val)}"`;
  }
  return out;
}

export function findVisibleByFid(root, fid) {
  if (!root || !fid || typeof root.querySelectorAll !== 'function') return null;
  const candidates = root.querySelectorAll('[data-fid]');
  for (const el of candidates) {
    if (el.getAttribute('data-fid') === fid && !el.disabled && el.getClientRects().length > 0) {
      return el;
    }
  }
  return null;
}

function rememberFocus(container) {
  const active = typeof document !== 'undefined' ? document.activeElement : null;
  if (!active || !container.contains(active)) return null;
  const info = {
    fid: active.getAttribute('data-fid') || '',
    action: active.getAttribute('data-action') || '',
    skill: active.getAttribute('data-skill') || '',
    groupId: active.getAttribute('data-group-id') || '',
    filter: active.getAttribute('data-filter') || '',
    selStart: null,
    selEnd: null,
  };
  if (typeof active.selectionStart === 'number') {
    info.selStart = active.selectionStart;
    info.selEnd = active.selectionEnd;
  }
  return info;
}

function restoreFocusIn(container, info) {
  if (!info) return;
  let target = null;
  if (info.fid) target = findVisibleByFid(container, info.fid);
  if (!target && info.action) {
    const candidates = container.querySelectorAll('[data-action]');
    for (const el of candidates) {
      if (el.disabled || el.getClientRects().length === 0) continue;
      if (
        el.getAttribute('data-action') === info.action &&
        (el.getAttribute('data-skill') || '') === info.skill &&
        (el.getAttribute('data-group-id') || '') === info.groupId &&
        (el.getAttribute('data-filter') || '') === info.filter
      ) {
        target = el;
        break;
      }
    }
  }
  if (target && typeof target.focus === 'function') {
    try {
      target.focus({ preventScroll: true });
      if (info.selStart !== null && typeof target.setSelectionRange === 'function') {
        target.setSelectionRange(info.selStart, info.selEnd ?? info.selStart);
      }
    } catch {
      // Element may have been disabled synchronously.
    }
  }
}

export function setHtmlPreservingFocus(container, html) {
  if (!container) return;
  const info = rememberFocus(container);
  if (container.innerHTML !== html) {
    container.innerHTML = html;
  }
  if (info) restoreFocusIn(container, info);
}

export function reconcileKeyedList(container, items, { getKey, create, update }) {
  if (!container) return;
  const scrollTop = container.scrollTop;
  const scrollLeft = container.scrollLeft;
  const existing = new Map();

  for (const child of Array.from(container.children)) {
    const key = child.getAttribute ? child.getAttribute('data-key') : null;
    if (key !== null && key !== '') existing.set(key, child);
    else child.remove();
  }

  const used = new Set();
  const nextNodes = [];
  for (const item of items) {
    const key = String(getKey(item));
    let node = existing.get(key);
    if (!node || used.has(node)) {
      node = create(item);
      node.setAttribute('data-key', key);
    }
    used.add(node);
    update(node, item);
    nextNodes.push(node);
  }

  for (const node of existing.values()) {
    if (!used.has(node)) node.remove();
  }

  for (let i = 0; i < nextNodes.length; i += 1) {
    const node = nextNodes[i];
    if (container.children[i] !== node) {
      container.insertBefore(node, container.children[i] || null);
    }
  }

  container.scrollTop = scrollTop;
  container.scrollLeft = scrollLeft;
}

export function getPersistentSearchInput(
  scope,
  { placeholder = '', label = '搜索 Skill', value = '' } = {},
) {
  let input = searchCache.get(scope);
  if (!input) {
    input = document.createElement('input');
    const safeScope = String(scope).replace(/[^a-zA-Z0-9_-]/g, '');
    input.type = 'search';
    input.id = `sm-search-${safeScope}`;
    input.className = 'sm-input sm-search-input';
    input.setAttribute('data-role', 'search');
    input.setAttribute('data-search-scope', String(scope));
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    input.value = value || '';
    searchCache.set(scope, input);
  }
  if (input.placeholder !== placeholder) input.placeholder = placeholder;
  if (input.getAttribute('aria-label') !== label) input.setAttribute('aria-label', label);
  return input;
}

export function mountPersistentSearch(
  slot,
  scope,
  { placeholder = '', label = '搜索 Skill', value = '', forceValue = false } = {},
) {
  const input = getPersistentSearchInput(scope, { placeholder, label, value });
  if (forceValue && input.value !== value) input.value = value;
  if (slot && input.parentElement !== slot) {
    slot.appendChild(input);
  }
  return input;
}

export function createImeTracker() {
  const composing = new WeakSet();
  return {
    isComposing(el) {
      return composing.has(el);
    },
    start(el) {
      composing.add(el);
    },
    end(el) {
      composing.delete(el);
    },
  };
}

function defaultSwitchFid(action, dataset) {
  return [
    action,
    dataset.groupId,
    dataset.projectPath,
    dataset.kind,
    dataset.skill,
  ]
    .filter((v) => v !== undefined && v !== null && v !== '')
    .join(':');
}

export function switchHtml({
  action,
  checked = false,
  disabled = false,
  pending = false,
  label = '开关',
  title = '',
  fid = '',
  dataset = {},
} = {}) {
  const ds = { ...dataset };
  if (action) ds.action = action;
  const resolvedFid = fid || defaultSwitchFid(action, ds);
  const resolvedTitle = title || label;
  const classes = ['sm-switch'];
  if (pending) classes.push('is-pending');
  if (disabled) classes.push('is-disabled');

  const dataAttrs = Object.fromEntries(
    Object.entries(ds).map(([k, v]) => [
      `data-${k.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}`,
      v,
    ]),
  );
  return `<label class="${classes.join(' ')}" title="${esc(resolvedTitle)}"><input type="checkbox" role="switch" class="sm-switch-input" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} aria-checked="${checked ? 'true' : 'false'}" aria-label="${esc(label)}" data-fid="${esc(resolvedFid)}"${attrData(dataAttrs)} /><span class="sm-switch-track" aria-hidden="true"><span class="sm-switch-thumb"></span></span></label>`;
}

export function createSwitchDom(opts = {}) {
  const label = document.createElement('label');
  label.className = 'sm-switch';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'sm-switch-input';
  input.setAttribute('role', 'switch');
  const track = document.createElement('span');
  track.className = 'sm-switch-track';
  track.setAttribute('aria-hidden', 'true');
  const thumb = document.createElement('span');
  thumb.className = 'sm-switch-thumb';
  track.appendChild(thumb);
  label.append(input, track);
  label._smDatasetKeys = new Set();
  updateSwitchDom(label, opts);
  return label;
}

export function updateSwitchDom(label, {
  action,
  checked = false,
  disabled = false,
  pending = false,
  label: ariaLabel = '开关',
  title = '',
  fid = '',
  dataset = {},
} = {}) {
  const input = label.querySelector('input');
  if (!input) return;
  const nextDs = { ...dataset };
  if (action) nextDs.action = action;
  const resolvedFid = fid || defaultSwitchFid(action, nextDs);

  label.classList.add('sm-switch');
  label.classList.toggle('is-pending', Boolean(pending));
  label.classList.toggle('is-disabled', Boolean(disabled));
  const resolvedTitle = title || ariaLabel;
  if (label.title !== resolvedTitle) label.title = resolvedTitle;

  input.checked = Boolean(checked);
  input.disabled = Boolean(disabled);
  input.setAttribute('aria-checked', checked ? 'true' : 'false');
  input.setAttribute('aria-label', ariaLabel);
  input.setAttribute('data-fid', resolvedFid);

  const nextKeys = new Set();
  for (const [key, value] of Object.entries(nextDs)) {
    if (value === undefined || value === null) continue;
    input.dataset[key] = String(value);
    nextKeys.add(key);
  }
  for (const oldKey of label._smDatasetKeys || []) {
    if (!nextKeys.has(oldKey)) delete input.dataset[oldKey];
  }
  label._smDatasetKeys = nextKeys;
}

export function getFocusable(container) {
  if (!container) return [];
  const nodes = container.querySelectorAll(
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  );
  return Array.from(nodes).filter(
    (el) => !el.closest('[inert]') && (el.getClientRects().length > 0 || el === document.activeElement),
  );
}

export function trapTabKey(container, event) {
  const items = getFocusable(container);
  if (items.length === 0) {
    event.preventDefault();
    container?.focus?.({ preventScroll: true });
    return;
  }
  const first = items[0];
  const last = items[items.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (!container.contains(active) || active === first || active === container) {
      event.preventDefault();
      last.focus({ preventScroll: true });
    }
  } else if (!container.contains(active) || active === last) {
    event.preventDefault();
    first.focus({ preventScroll: true });
  }
}

export function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function formatJsonValue(value) {
  if (value === null || value === undefined || value === '') return '（文件不存在或为空）';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export function formatEntityLabel(item) {
  if (item === null || item === undefined) return '';
  if (typeof item === 'string') return item;
  if (typeof item === 'number') return String(item);
  return String(item.name || item.groupName || item.projectName || item.path || item.id || JSON.stringify(item));
}
