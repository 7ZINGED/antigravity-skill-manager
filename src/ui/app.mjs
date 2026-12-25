import { App } from '@modelcontextprotocol/ext-apps';
import { logoSvg } from './logo.mjs';
import {
  isHexColor,
  pathKey,
  findProjectByPath,
  buildGroupSkillItems,
  getMissingSkillNames,
  collectMissingRefs,
  getRangeNames,
  buildMoveOps,
  globalToggleControlKey,
  projectToggleControlKey,
  memberControlKey,
  gitExcludeControlKey,
  isReadonlyState,
  getTokenBudget,
  normalizeStateData,
} from './state.mjs';
import {
  esc,
  setHtmlPreservingFocus,
  getPersistentSearchInput,
  createImeTracker,
  trapTabKey,
  findVisibleByFid,
} from './dom.mjs';
import {
  createApi,
  extractServerState,
  extractUndoInfo,
  isRevisionConflict,
  createKeyedExecutor,
} from './api.mjs';
import {
  applyHostTheme,
  bindHostTheme,
  isWideViewport,
  onWideViewportChange,
} from './theme.mjs';
import { renderHeader, renderLoadingHeader } from './views/header.mjs';
import { renderAlerts } from './views/alerts.mjs';
import { renderTabs } from './views/tabs.mjs';
import { renderGlobalView } from './views/global.mjs';
import { renderProjectsView } from './views/projects.mjs';
import { renderLibraryView, renderBatchDockHtml } from './views/library.mjs';
import { syncPreviewRail } from './views/preview-rail.mjs';
import { renderOverlayStack } from './views/overlays.mjs';
import { PALETTE } from './views/common.mjs';

const VALID_TABS = new Set(['global', 'projects', 'library']);
const DATA_ROOTS = ['header', 'alert', 'tabs', 'main', 'batch', 'overlay'];

const rootEl = document.getElementById('app') || document.body;
const mounts = {};
for (const name of ['header', 'alert', 'tabs', 'main', 'batch', 'overlay', 'toast']) {
  let el = rootEl.querySelector(`[data-mount="${name}"]`);
  if (!el) {
    el = document.createElement(
      name === 'header' ? 'header' : name === 'main' ? 'main' : name === 'tabs' ? 'nav' : 'div',
    );
    el.setAttribute('data-mount', name);
    rootEl.appendChild(el);
  }
  mounts[name] = el;
}

const app = new App({ name: 'skill-manager', version: '1.0.0' }, {});
const api = createApi(app);
const executor = createKeyedExecutor();
const ime = createImeTracker();

let instanceSeq = 0;
let requestSeq = 0;
let currentRevision;
let lastMutationError = '';
let previewRequestSeq = 0;
let toastTimer = null;
let renderQueued = false;
const dirtyRoots = new Set();
const pendingMap = new Map();
const searchTimers = new Map();

const ui = {
  data: null,
  loadError: '',
  refreshing: false,
  tab: 'global',
  selectedGlobalGroupId: null,
  selectedProjectPath: null,
  selectedProject: null,
  searches: {
    group: '',
    library: '',
    exclusive: '',
    context: '',
  },
  groupFilter: 'all',
  libFilter: 'all',
  sortBy: 'name',
  projectOverlayFilter: 'all',
  selectedSkillNames: new Set(),
  selectionAnchor: null,
  lastLibraryOrder: [],
  batchTargetGroupId: null,
  batchBusy: false,
  autoClassifyBusy: false,
  preview: null,
  overlays: [],
  toast: null,
  _restoreFid: '',
  _focusContextBar: false,
  _focusTabId: '',
  _nextReturnFocusEl: null,
};

function nextInstanceId() {
  instanceSeq += 1;
  return `ov-${Date.now().toString(36)}-${instanceSeq.toString(36)}`;
}

function makeRequestId() {
  requestSeq += 1;
  return `ui-${Date.now().toString(36)}-${requestSeq.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

function isReadonly() {
  return isReadonlyState(ui.data);
}

function isPending(key) {
  return pendingMap.has(key);
}

function pendingValue(key, fallback) {
  if (!pendingMap.has(key)) return fallback;
  const v = pendingMap.get(key).value;
  return v === undefined ? fallback : v;
}

function getRevision() {
  const raw = ui.data?.revision ?? currentRevision;
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function applyServerState(raw) {
  if (!raw || typeof raw !== 'object') return;
  const data = normalizeStateData(raw);
  ui.data = data;
  ui.loadError = '';

  if (data.revision !== undefined && data.revision !== null) {
    const rev = Number(data.revision);
    if (Number.isFinite(rev)) currentRevision = rev;
  }

  if (!data.globalGroups.some((g) => g.id === ui.selectedGlobalGroupId)) {
    ui.selectedGlobalGroupId = data.globalGroups[0]?.id || null;
  }

  const matchedProject = findProjectByPath(data.projects, ui.selectedProjectPath);
  ui.selectedProjectPath = matchedProject
    ? matchedProject.path
    : data.projects[0]?.path || null;

  if (!data.globalGroups.some((g) => g.id === ui.batchTargetGroupId)) {
    ui.batchTargetGroupId = data.globalGroups[0]?.id || null;
  }

  const validSkillNames = new Set(data.skills.map((s) => s.name));
  let selectionChanged = false;
  for (const name of ui.selectedSkillNames) {
    if (!validSkillNames.has(name)) {
      ui.selectedSkillNames.delete(name);
      selectionChanged = true;
    }
  }
  if (selectionChanged && ui.selectionAnchor && !validSkillNames.has(ui.selectionAnchor)) {
    ui.selectionAnchor = null;
  }
}

function buildCtx() {
  const data = ui.data;
  const groupMap = new Map((data?.globalGroups || []).map((g) => [g.id, g]));
  const selectedProject = data
    ? findProjectByPath(data.projects, ui.selectedProjectPath) || data.projects[0] || null
    : null;
  if (selectedProject) ui.selectedProjectPath = selectedProject.path;
  ui.selectedProject = selectedProject;

  return {
    data,
    ui,
    groupMap,
    selectedProject,
    readonly: isReadonly(),
    isWide: isWideViewport(),
    isPending,
    pendingValue,
  };
}

function syncInert() {
  const hasModal = ui.overlays.length > 0;
  for (const key of ['header', 'alert', 'tabs', 'main', 'batch']) {
    if (mounts[key]) mounts[key].inert = hasModal;
  }
}

function renderLoadingMain() {
  const main = mounts.main;
  const signature = ui.loadError ? `error:${ui.loadError}` : 'loading';
  if (main.getAttribute('data-boot-state') === signature) return;
  main.setAttribute('data-boot-state', signature);
  main.innerHTML = `
    <div class="sm-loading-view">
      <span class="sm-brand-logo">${logoSvg({ size: 26 })}</span>
      <div>${ui.loadError ? `<span class="sm-danger-text">${esc(ui.loadError)}</span>` : '<span>正在连接 Skill 分组管理服务…</span>'}</div>
      ${ui.loadError ? '<button type="button" class="sm-btn primary sm" data-action="refresh">重试连接</button>' : ''}
    </div>
  `;
}

function renderToast(region) {
  const t = ui.toast;
  if (!t) {
    if (region.childNodes.length > 0) region.replaceChildren();
    return;
  }
  const toneClass =
    t.kind === 'success'
      ? 'is-success'
      : t.kind === 'error'
        ? 'is-error'
        : t.kind === 'warning' || t.kind === 'warn'
          ? 'is-warn'
          : '';
  const html = `<div class="sm-toast ${toneClass}" role="${t.kind === 'error' ? 'alert' : 'status'}"><span class="sm-toast-msg">${esc(t.message)}</span>${t.undoToken ? `<button type="button" class="sm-toast-undo" data-action="undo-toast" data-fid="undo-toast-btn" ${t.busy ? 'disabled' : ''}>${t.busy ? '撤销中…' : '撤销'}</button>` : ''}<button type="button" class="sm-toast-close" data-action="dismiss-toast" aria-label="关闭提示" title="关闭">×</button></div>`;
  if (region.innerHTML !== html) region.innerHTML = html;
}

function flushRender() {
  renderQueued = false;
  const set = new Set(dirtyRoots);
  dirtyRoots.clear();
  const ctx = buildCtx();

  if (!ctx.data) {
    if (set.has('header')) renderLoadingHeader(mounts.header, { error: ui.loadError });
    if (set.has('main')) renderLoadingMain();
    if (set.has('alert') && mounts.alert.childNodes.length) mounts.alert.replaceChildren();
    if (set.has('tabs') && mounts.tabs.childNodes.length) mounts.tabs.replaceChildren();
    if (set.has('batch') && mounts.batch.childNodes.length) mounts.batch.replaceChildren();
    if (set.has('overlay') && mounts.overlay.childNodes.length) mounts.overlay.replaceChildren();
    if (set.has('toast')) renderToast(mounts.toast);
    rootEl.classList.remove('has-batch');
    return;
  }

  if (mounts.main.hasAttribute('data-boot-state')) {
    mounts.main.removeAttribute('data-boot-state');
    mounts.main.replaceChildren();
  }

  if (set.has('header')) renderHeader(mounts.header, ctx);
  if (set.has('alert')) renderAlerts(mounts.alert, ctx);
  if (set.has('tabs')) renderTabs(mounts.tabs, ctx);
  if (set.has('main')) {
    if (ui.tab === 'global') renderGlobalView(mounts.main, ctx);
    else if (ui.tab === 'projects') renderProjectsView(mounts.main, ctx);
    else renderLibraryView(mounts.main, ctx);
    syncPreviewRail(mounts.main, ctx);
  }
  if (set.has('batch')) {
    setHtmlPreservingFocus(mounts.batch, renderBatchDockHtml(ctx));
  }
  // Release inert on background mounts BEFORE focus is returned from closed dialogs.
  syncInert();
  if (set.has('overlay')) renderOverlayStack(mounts.overlay, ui, ctx);
  if (set.has('toast')) renderToast(mounts.toast);

  syncInert();
  rootEl.classList.toggle('has-batch', ui.selectedSkillNames.size > 0);

  if (ui._focusContextBar) {
    ui._focusContextBar = false;
    const target =
      findVisibleByFid(mounts.main, 'context-current') ||
      findVisibleByFid(mounts.tabs, `tab:${ui.tab}`);
    if (target) target.focus({ preventScroll: true });
  }
  if (ui._focusTabId) {
    const tabId = ui._focusTabId;
    ui._focusTabId = '';
    findVisibleByFid(mounts.tabs, `tab:${tabId}`)?.focus?.({ preventScroll: true });
  }
  if (ui._restoreFid) {
    const fid = ui._restoreFid;
    const active = document.activeElement;
    const canRestore =
      !active || active === document.body || active.getAttribute?.('role') === 'dialog';
    if (canRestore) {
      const target = findVisibleByFid(rootEl, fid);
      if (target) {
        ui._restoreFid = '';
        target.focus({ preventScroll: true });
      } else if (!pendingMap.size) {
        ui._restoreFid = '';
      }
    } else {
      ui._restoreFid = '';
    }
  }
}

function scheduleRender(...roots) {
  const list = roots.length ? roots.flat() : [...DATA_ROOTS, 'toast'];
  for (const r of list) dirtyRoots.add(r);
  if (!renderQueued) {
    renderQueued = true;
    queueMicrotask(flushRender);
  }
}

function scheduleDataRender() {
  // Toast is intentionally NOT scheduled on data renders.
  scheduleRender(DATA_ROOTS);
}

function showToast(
  message,
  kind = 'info',
  { duration = 3600, undoToken = '', undoLabel = '' } = {},
) {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  ui.toast = {
    message: String(message || ''),
    kind,
    undoToken: undoToken || '',
    undoLabel: undoLabel || '',
    busy: false,
  };
  scheduleRender('toast');
  if (duration > 0) {
    toastTimer = setTimeout(() => {
      toastTimer = null;
      ui.toast = null;
      // Toast timer only re-renders the toast mount root — never main list.
      scheduleRender('toast');
    }, duration);
  }
}

// --- Overlay stack management ---

function topOverlay() {
  return ui.overlays[ui.overlays.length - 1] || null;
}

function overlayEntryFromEvent(event) {
  const layer = event.target?.closest?.('.sm-overlay-layer');
  const id = layer?.getAttribute('data-instance-id');
  if (id) {
    const found = ui.overlays.find((e) => String(e.instanceId) === id);
    if (found) return found;
  }
  return topOverlay();
}

function pushOverlay(entry) {
  let returnEl = entry._returnFocus;
  if (returnEl === undefined) {
    returnEl = ui._nextReturnFocusEl || null;
    if (!returnEl && document.activeElement && document.activeElement !== document.body) {
      returnEl = document.activeElement;
    }
  }
  ui._nextReturnFocusEl = null;
  const enriched = {
    ...entry,
    instanceId: nextInstanceId(),
    _returnFocus: returnEl,
  };
  ui.overlays = [...ui.overlays, enriched];
  scheduleRender('overlay');
  return enriched;
}

function removeOverlayById(instanceId) {
  ui.overlays = ui.overlays.filter((e) => e.instanceId !== instanceId);
  scheduleRender('overlay');
}

function closeTopOverlay() {
  if (ui.overlays.length === 0) return;
  ui.overlays = ui.overlays.slice(0, -1);
  scheduleRender('overlay');
}

// --- Core immediate write pipeline (serial queue by key + expectedRevision) ---

async function runMutation({
  key,
  task,
  desiredValue,
  successMsg = null,
  showUndo = true,
  onSuccess,
  onError,
  silentErrorToast = false,
}) {
  lastMutationError = '';
  if (isReadonly()) {
    lastMutationError = '当前为只读恢复模式，所有写入已禁用';
    showToast(lastMutationError, 'warning');
    return null;
  }

  const pendingId = makeRequestId();
  pendingMap.set(key, { id: pendingId, value: desiredValue });
  const activeFid = document.activeElement?.getAttribute?.('data-fid');
  if (activeFid) ui._restoreFid = activeFid;
  scheduleDataRender();

  try {
    const res = await executor.run(key, () => Promise.resolve().then(task));
    const nextState = extractServerState(res);
    if (nextState) {
      applyServerState(nextState);
    } else {
      try {
        const fresh = await api.getState({ refresh: false });
        applyServerState(fresh);
      } catch {
        // Keep current state if refresh also fails.
      }
    }
    if (pendingMap.get(key)?.id === pendingId) pendingMap.delete(key);

    if (typeof onSuccess === 'function') await onSuccess(res);
    scheduleDataRender();

    if (successMsg !== null) {
      const undo = extractUndoInfo(res, ui.data);
      const warnings = Array.isArray(res?.warnings) ? res.warnings : [];
      if (showUndo && undo?.token) {
        showToast(warnings.length ? `${successMsg}（${warnings.length} 条警告）` : successMsg, warnings.length ? 'warning' : 'success', {
          duration: 6000,
          undoToken: undo.token,
        });
      } else {
        showToast(successMsg, warnings.length ? 'warning' : 'success', {
          duration: warnings.length ? 5200 : 3200,
        });
      }
    }
    return res;
  } catch (err) {
    if (pendingMap.get(key)?.id === pendingId) pendingMap.delete(key);
    // Roll back pending control state and re-pull authoritative state.
    try {
      const fresh = await api.getState({ refresh: false });
      applyServerState(fresh);
    } catch {
      // Ignore secondary reload failure.
    }
    lastMutationError = err?.serverMessage || err?.message || String(err);
    const detail = isRevisionConflict(err) ? `${lastMutationError}（已同步最新版本，请重试）` : lastMutationError;
    if (typeof onError === 'function') onError(err, detail);
    if (!silentErrorToast) showToast(`操作失败：${detail}`, 'error', { duration: 5600 });
    scheduleDataRender();
    return null;
  }
}

function submitOpsImmediate(key, ops, label, options = {}) {
  return runMutation({
    key,
    desiredValue: options.desiredValue,
    successMsg: options.successMsg !== undefined ? options.successMsg : label,
    showUndo: options.showUndo !== false,
    onSuccess: options.onSuccess,
    onError: options.onError,
    silentErrorToast: options.silentErrorToast,
    task: () => {
      const args = {
        requestId: makeRequestId(),
        dryRun: false,
        label,
        ops,
      };
      const rev = getRevision();
      if (typeof rev === 'number') args.expectedRevision = rev;
      return api.applyOps(args);
    },
  });
}

async function reloadStateQuietly() {
  try {
    const fresh = await api.getState({ refresh: false });
    applyServerState(fresh);
    return true;
  } catch {
    return false;
  }
}

async function loadState(refresh = false) {
  if (ui.refreshing) return;
  ui.refreshing = true;
  scheduleRender('header');
  try {
    const res = await api.getState({ refresh });
    applyServerState(res);
    if (refresh) showToast('已重新扫描源目录与项目列表', 'success');
  } catch (err) {
    const msg = err?.serverMessage || err?.message || String(err);
    if (ui.data) showToast(`重新扫描失败：${msg}`, 'error', { duration: 5200 });
    else ui.loadError = `加载失败：${msg}`;
  } finally {
    ui.refreshing = false;
    scheduleDataRender();
  }
}

async function performUndo() {
  const t = ui.toast;
  if (!t?.undoToken || t.busy) return;
  if (isReadonly()) {
    showToast('只读恢复模式下不能执行撤销写入', 'warning');
    return;
  }
  const token = t.undoToken;
  t.busy = true;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  scheduleRender('toast');

  try {
    const res = await executor.run('sm-undo', () => {
      const args = { token };
      const rev = getRevision();
      if (typeof rev === 'number') args.expectedRevision = rev;
      return api.undo(args);
    });
    applyServerState(extractServerState(res) || res);
    ui.toast = null;
    const restored = res?.restoredLabel ? `：${res.restoredLabel}` : '';
    showToast(`已撤销${restored}`, 'success', { duration: 3600 });
    scheduleDataRender();
  } catch (err) {
    await reloadStateQuietly();
    if (ui.toast?.undoToken === token) ui.toast = null;
    const msg = err?.serverMessage || err?.message || String(err);
    showToast(`撤销失败：${msg}`, 'error', { duration: 5600 });
    scheduleDataRender();
  }
}

// --- Preview flows ---

async function openSkillPreview(name, { forceModal = false } = {}) {
  if (!name) return;
  const seq = ++previewRequestSeq;
  ui.preview = {
    name,
    loading: true,
    exists: true,
    path: '',
    content: '',
    truncated: false,
    error: '',
  };

  const useRail = !forceModal && isWideViewport();
  if (useRail) {
    if (ui.overlays.some((e) => e.type === 'skill-preview')) {
      ui.overlays = ui.overlays.filter((e) => e.type !== 'skill-preview');
      scheduleRender('overlay');
    }
  } else if (!ui.overlays.some((e) => e.type === 'skill-preview')) {
    pushOverlay({ type: 'skill-preview' });
  }
  scheduleRender('main', 'overlay');

  try {
    const res = await api.previewSkill({ name, maxChars: 65536 });
    if (seq !== previewRequestSeq || ui.preview?.name !== name) return;
    ui.preview = {
      name: res?.name || name,
      loading: false,
      exists: res?.exists !== false,
      path: res?.path || '',
      content: typeof res?.content === 'string' ? res.content : '',
      truncated: Boolean(res?.truncated),
      error: '',
    };
  } catch (err) {
    if (seq !== previewRequestSeq || ui.preview?.name !== name) return;
    ui.preview = {
      name,
      loading: false,
      exists: true,
      path: '',
      content: '',
      truncated: false,
      error: `读取失败：${err?.serverMessage || err?.message || err}`,
    };
  }
  scheduleRender('main', 'overlay');
}

async function loadCompiledInto(entry) {
  entry.loading = true;
  entry.error = '';
  scheduleRender('overlay');
  try {
    const res = await api.previewCompiledConfig({
      scope: entry.scope === 'project' ? 'project' : 'global',
      projectPath: entry.projectPath,
    });
    if (!ui.overlays.some((e) => e.instanceId === entry.instanceId)) return;
    entry.compiled = res || {};
    entry.loading = false;
    entry.error = '';
  } catch (err) {
    if (!ui.overlays.some((e) => e.instanceId === entry.instanceId)) return;
    entry.loading = false;
    entry.error = `编译预览失败：${err?.serverMessage || err?.message || err}`;
  }
  scheduleRender('overlay');
}

function openCompiledPreview(scope, projectPath) {
  const isProject = scope === 'project';
  const entry = pushOverlay({
    type: 'compiled-preview',
    title: isProject ? '.agents/skills.json 编译预览' : '全局 skills.json 编译预览',
    scope: isProject ? 'project' : 'global',
    projectPath: isProject ? projectPath : undefined,
    loading: true,
    compiled: null,
    error: '',
  });
  void loadCompiledInto(entry);
}

// --- Auto classify (dryRun -> edit per row -> single commit) ---

async function startAutoClassifyPreview() {
  if (isReadonly()) {
    showToast('只读恢复模式下不能执行自动归类', 'warning');
    return;
  }
  if (ui.autoClassifyBusy) return;
  ui.autoClassifyBusy = true;
  scheduleRender('main');
  try {
    const res = await api.autoClassify({ dryRun: true });
    const suggestions = Array.isArray(res?.suggestions) ? res.suggestions : [];
    const assignments = {};
    for (const item of suggestions) {
      if (item?.name) assignments[item.name] = item.suggestedGroupId || '';
    }
    pushOverlay({
      type: 'auto-classify',
      suggestions,
      skippedInvalid: Array.isArray(res?.skippedInvalid) ? res.skippedInvalid : [],
      summary: res?.summary || {},
      assignments,
      busy: false,
      error: '',
      _autoContentRev: 1,
    });
  } catch (err) {
    showToast(`生成归类预览失败：${err?.serverMessage || err?.message || err}`, 'error', { duration: 5200 });
  } finally {
    ui.autoClassifyBusy = false;
    scheduleRender('main');
  }
}

async function refreshAutoClassify(entry) {
  if (!entry || entry.busy) return;
  entry.busy = true;
  entry.error = '';
  scheduleRender('overlay');
  try {
    const res = await api.autoClassify({ dryRun: true });
    const prevAssignments = entry.assignments || {};
    const suggestions = Array.isArray(res?.suggestions) ? res.suggestions : [];
    const nextAssignments = {};
    for (const item of suggestions) {
      if (!item?.name) continue;
      nextAssignments[item.name] =
        Object.prototype.hasOwnProperty.call(prevAssignments, item.name)
          ? prevAssignments[item.name]
          : item.suggestedGroupId || '';
    }
    entry.suggestions = suggestions;
    entry.skippedInvalid = Array.isArray(res?.skippedInvalid) ? res.skippedInvalid : [];
    entry.summary = res?.summary || {};
    entry.assignments = nextAssignments;
    entry._autoContentRev = (entry._autoContentRev || 0) + 1;
  } catch (err) {
    entry.error = err?.serverMessage || err?.message || String(err);
  } finally {
    entry.busy = false;
    scheduleRender('overlay');
  }
}

async function applyAutoClassify(entry) {
  if (!entry || entry.busy || isReadonly()) return;
  const assignments = Object.entries(entry.assignments || {})
    .filter(([, gid]) => Boolean(gid))
    .map(([name, groupId]) => ({ name, groupId }));
  if (assignments.length === 0) {
    showToast('请至少为一个 Skill 选择目标分组', 'warning');
    return;
  }

  entry.busy = true;
  entry.error = '';
  scheduleRender('overlay');

  try {
    const res = await executor.run('auto-classify-apply', () =>
      api.autoClassify({ dryRun: false, assignments }),
    );
    applyServerState(extractServerState(res) || res);
    ui.overlays = ui.overlays.filter((e) => e.instanceId !== entry.instanceId);
    scheduleDataRender();
    const count = res?.classifiedCount ?? assignments.length;
    const undo = extractUndoInfo(res, ui.data);
    const msg = `已自动归类 ${count} 个 Skill${res?.skippedCount ? `（跳过 ${res.skippedCount} 个）` : ''}`;
    if (undo?.token) {
      showToast(msg, 'success', { duration: 6000, undoToken: undo.token });
    } else {
      showToast(msg, 'success');
    }
  } catch (err) {
    await reloadStateQuietly();
    entry.busy = false;
    entry.error = err?.serverMessage || err?.message || String(err);
    showToast(`自动归类提交失败：${entry.error}`, 'error', { duration: 5600 });
    scheduleDataRender();
  }
}

// --- Batch dryRun preview -> single commit ---

async function requestBatchPreview(ops, label, options = {}) {
  if (isReadonly()) {
    showToast('只读恢复模式下不能执行批量写入', 'warning');
    return;
  }
  if (!Array.isArray(ops) || ops.length === 0) {
    showToast('没有需要执行的批量变更', 'info');
    return;
  }
  ui.batchBusy = true;
  scheduleRender('batch', 'main');

  try {
    const res = await executor.run(
      'batch-dry-run',
      () => api.applyOps({ ops, dryRun: true, label }),
      { serializeGlobal: false },
    );
    const preview = res?.preview || {};
    pushOverlay({
      type: 'batch-preview',
      title: `批量预览：${label}`,
      ops,
      label,
      preview,
      baseRevision: res?.baseRevision ?? getRevision(),
      originInstanceId: options.originInstanceId || '',
      closeOrigin: Boolean(options.closeOrigin),
      clearSelection: options.clearSelection !== false,
      busy: false,
      phase: '',
      error: '',
    });
  } catch (err) {
    const msg = err?.serverMessage || err?.message || String(err);
    if (options.originInstanceId) {
      const origin = ui.overlays.find((e) => e.instanceId === options.originInstanceId);
      if (origin) {
        origin.busy = false;
        origin.error = `批量预演失败：${msg}`;
      }
    }
    showToast(`批量预演失败：${msg}`, 'error', { duration: 5600 });
    scheduleRender('overlay');
  } finally {
    ui.batchBusy = false;
    scheduleRender('batch', 'main');
  }
}

async function repreviewBatch(entry) {
  if (!entry || entry.busy) return;
  entry.busy = true;
  entry.phase = 'preview';
  entry.error = '';
  scheduleRender('overlay');
  try {
    const res = await executor.run(
      'batch-dry-run',
      () => api.applyOps({ ops: entry.ops, dryRun: true, label: entry.label }),
      { serializeGlobal: false },
    );
    entry.preview = res?.preview || {};
    entry.baseRevision = res?.baseRevision ?? getRevision();
    entry.error = '';
    entry._shellRev = (entry._shellRev || 0) + 1;
  } catch (err) {
    entry.error = `重新预演失败：${err?.serverMessage || err?.message || err}`;
  } finally {
    entry.busy = false;
    entry.phase = '';
    scheduleRender('overlay');
  }
}

async function confirmBatchCommit(entry) {
  if (!entry || entry.busy) return;
  entry.busy = true;
  entry.phase = 'commit';
  entry.error = '';
  scheduleRender('overlay');

  const res = await runMutation({
    key: 'batch-commit',
    successMsg: entry.label,
    onSuccess: () => {
      ui.overlays = ui.overlays.filter(
        (e) =>
          e.instanceId !== entry.instanceId &&
          !(entry.closeOrigin && e.instanceId === entry.originInstanceId),
      );
      if (entry.clearSelection) {
        ui.selectedSkillNames = new Set();
        ui.selectionAnchor = null;
      }
    },
    onError: (err, msg) => {
      entry.error = msg || String(err);
    },
    task: () => {
      const rev = entry.baseRevision ?? getRevision();
      const args = {
        requestId: makeRequestId(),
        dryRun: false,
        label: entry.label,
        ops: entry.ops,
      };
      if (typeof rev === 'number') args.expectedRevision = rev;
      return api.applyOps(args);
    },
  });

  entry.busy = false;
  entry.phase = '';
  scheduleRender('overlay');
  return res;
}

function groupScopeInfo(entry) {
  const scope = entry.scope === 'project' ? 'project' : 'global';
  const projectPath = scope === 'project' ? entry.projectPath : undefined;
  return { scope, projectPath };
}

// --- Form submissions ---

function findLayerControl(form, selector) {
  return form?.querySelector?.(selector) || null;
}

async function handleGroupFormSubmit(entry, form) {
  const name = String(findLayerControl(form, '[data-field="group-name"]')?.value ?? entry.name ?? '').trim();
  const description = String(
    findLayerControl(form, '[data-field="group-desc"]')?.value ?? entry.description ?? '',
  );
  const customRaw = String(findLayerControl(form, '[data-field="custom-color"]')?.value ?? '').trim();

  if (!name) {
    entry.error = '分组名称不能为空';
    scheduleRender('overlay');
    findLayerControl(form, '[data-field="group-name"]')?.focus?.();
    return;
  }

  let color = isHexColor(entry.color) ? entry.color : PALETTE[0];
  if (customRaw !== '') {
    if (!isHexColor(customRaw)) {
      entry.error = '标识色必须为 #RRGGBB（# 加 6 位十六进制字符）';
      scheduleRender('overlay');
      findLayerControl(form, '[data-field="custom-color"]')?.focus?.();
      return;
    }
    color = customRaw;
  }

  const { scope, projectPath } = groupScopeInfo(entry);

  if (entry.mode === 'edit') {
    entry.busy = true;
    entry.error = '';
    scheduleRender('overlay');
    const op = { op: 'group.update', scope, groupId: entry.groupId, name, description, color };
    if (projectPath) op.projectPath = projectPath;
    const res = await submitOpsImmediate(`group-meta:${scope}:${entry.groupId}`, [op], `更新分组「${name}」`, {
      successMsg: `已更新分组「${name}」`,
      onError: (err, msg) => {
        entry.error = msg;
      },
    });
    entry.busy = false;
    if (res) removeOverlayById(entry.instanceId);
    else scheduleRender('overlay');
    return;
  }

  const initialSkills = Array.isArray(entry.initialSkills)
    ? Array.from(new Set(entry.initialSkills.filter(Boolean)))
    : [];
  const op = { op: 'group.create', scope, name, description, color };
  if (projectPath) op.projectPath = projectPath;
  if (initialSkills.length > 0) op.skills = initialSkills;

  if (entry.fromBatch) {
    entry.busy = true;
    entry.error = '';
    scheduleRender('overlay');
    entry.busy = false;
    await requestBatchPreview([op], `新建分组「${name}」并加入 ${initialSkills.length} 个 Skill`, {
      originInstanceId: entry.instanceId,
      closeOrigin: true,
      clearSelection: true,
    });
    scheduleRender('overlay');
    return;
  }

  const prevGlobalIds = new Set(ui.data.globalGroups.map((g) => g.id));
  const targetProjectBefore = projectPath ? findProjectByPath(ui.data.projects, projectPath) : null;
  const prevExclusiveIds = new Set((targetProjectBefore?.exclusiveGroups || []).map((g) => g.id));

  entry.busy = true;
  entry.error = '';
  scheduleRender('overlay');

  const res = await submitOpsImmediate(`group-create:${scope}`, [op], `新建分组「${name}」`, {
    successMsg: `已创建分组「${name}」`,
    onSuccess: (r) => {
      ui.overlays = ui.overlays.filter((e) => e.instanceId !== entry.instanceId);
      let createdId = Array.isArray(r?.effects?.created)
        ? r.effects.created.find((c) => c.scope === scope)?.groupId
        : '';
      if (!createdId) {
        if (scope === 'global') {
          createdId = ui.data.globalGroups.find((g) => !prevGlobalIds.has(g.id))?.id || '';
        } else {
          const projAfter = findProjectByPath(ui.data.projects, projectPath);
          createdId = (projAfter?.exclusiveGroups || []).find((g) => !prevExclusiveIds.has(g.id))?.id || '';
        }
      }
      if (scope === 'global') {
        if (createdId) ui.selectedGlobalGroupId = createdId;
        ui.tab = 'global';
      } else {
        if (projectPath) ui.selectedProjectPath = findProjectByPath(ui.data.projects, projectPath)?.path || projectPath;
        ui.tab = 'projects';
        if (createdId && ui.data.mode !== 'readonly-recovery') {
          ui.overlays = [
            ...ui.overlays,
            {
              type: 'exclusive-members',
              instanceId: nextInstanceId(),
              _returnFocus: null,
              projectPath: ui.selectedProjectPath,
              groupId: createdId,
              filter: 'all',
            },
          ];
          ui.searches.exclusive = '';
          getPersistentSearchInput('exclusive', { value: '' }).value = '';
        }
      }
    },
    onError: (err, msg) => {
      entry.error = msg;
    },
  });

  entry.busy = false;
  if (res) scheduleDataRender();
  else scheduleRender('overlay');
}

async function handleFormSubmit(event) {
  const form = event.target;
  const kind = form.getAttribute('data-form');
  const entry = overlayEntryFromEvent(event);
  if (!entry || entry.busy) return;

  if (kind === 'group-form') {
    await handleGroupFormSubmit(entry, form);
    return;
  }

  if (kind === 'duplicate-group') {
    const name = String(findLayerControl(form, '[data-field="dup-name"]')?.value ?? '').trim();
    if (!name) {
      entry.error = '新分组名称不能为空';
      scheduleRender('overlay');
      return;
    }
    const { scope, projectPath } = groupScopeInfo(entry);
    const prevGlobalIds = new Set(ui.data.globalGroups.map((g) => g.id));
    entry.busy = true;
    entry.error = '';
    scheduleRender('overlay');
    const op = { op: 'group.duplicate', scope, groupId: entry.groupId, name };
    if (projectPath) op.projectPath = projectPath;
    const res = await submitOpsImmediate(`group-dup:${scope}:${entry.groupId}`, [op], `复制分组为「${name}」`, {
      successMsg: `已复制为「${name}」`,
      onSuccess: (r) => {
        ui.overlays = ui.overlays.filter((e) => e.instanceId !== entry.instanceId);
        let createdId = Array.isArray(r?.effects?.created)
          ? r.effects.created.find((c) => c.scope === scope)?.groupId
          : '';
        if (!createdId && scope === 'global') {
          createdId = ui.data.globalGroups.find((g) => !prevGlobalIds.has(g.id))?.id || '';
        }
        if (createdId && scope === 'global') ui.selectedGlobalGroupId = createdId;
      },
      onError: (err, msg) => {
        entry.error = msg;
      },
    });
    entry.busy = false;
    scheduleDataRender();
    void res;
    return;
  }

  if (kind === 'merge-group') {
    const targetId = String(
      findLayerControl(form, '[data-field="merge-target"]')?.value || entry.targetGroupId || '',
    );
    if (!targetId || targetId === entry.groupId) {
      entry.error = '请选择一个与源分组不同的目标分组';
      scheduleRender('overlay');
      return;
    }
    entry.busy = true;
    entry.error = '';
    scheduleRender('overlay');
    const sourceId = entry.groupId;
    const res = await submitOpsImmediate(
      'group-merge:global',
      [{ op: 'group.merge', scope: 'global', sourceGroupId: sourceId, targetGroupId: targetId }],
      '合并全局分组',
      {
        successMsg: '已合并全局分组',
        onSuccess: () => {
          if (ui.selectedGlobalGroupId === sourceId) ui.selectedGlobalGroupId = targetId;
          ui.overlays = ui.overlays.filter((e) => e.instanceId !== entry.instanceId);
        },
        onError: (err, msg) => {
          entry.error = msg;
        },
      },
    );
    entry.busy = false;
    scheduleDataRender();
    void res;
    return;
  }

  if (kind === 'budget') {
    const raw = Number(findLayerControl(form, '[data-field="budget-value"]')?.value);
    if (!Number.isFinite(raw) || raw < 100 || raw > 10000000) {
      entry.error = '预算需为 100 到 10,000,000 之间的数字';
      scheduleRender('overlay');
      return;
    }
    const tokenBudget = Math.round(raw);
    entry.busy = true;
    entry.error = '';
    scheduleRender('overlay');
    const res = await submitOpsImmediate(
      'settings-token-budget',
      [{ op: 'settings.tokenBudget', tokenBudget }],
      `设置 Token 预算为 ${tokenBudget.toLocaleString('en-US')}`,
      {
        successMsg: `Token 预算已设为 ${tokenBudget.toLocaleString('en-US')}`,
        onError: (err, msg) => {
          entry.error = msg;
        },
      },
    );
    entry.busy = false;
    if (res) removeOverlayById(entry.instanceId);
    else scheduleRender('overlay');
    return;
  }

  if (kind === 'add-project') {
    const path = String(findLayerControl(form, '[data-field="project-path"]')?.value ?? '').trim();
    const name = String(findLayerControl(form, '[data-field="project-name"]')?.value ?? '').trim();
    if (!path) {
      entry.error = '请输入项目根目录绝对路径';
      scheduleRender('overlay');
      return;
    }
    entry.busy = true;
    entry.error = '';
    scheduleRender('overlay');
    const res = await runMutation({
      key: 'compat:add-project',
      successMsg: '已添加项目目录',
      task: () => api.addProject({ path, ...(name ? { name } : {}) }),
      onSuccess: () => {
        ui.tab = 'projects';
        const matched = findProjectByPath(ui.data.projects, path);
        ui.selectedProjectPath = matched ? matched.path : path;
        ui.overlays = ui.overlays.filter((e) => e.instanceId !== entry.instanceId);
      },
      onError: (err, msg) => {
        entry.error = msg;
      },
    });
    entry.busy = false;
    scheduleDataRender();
    void res;
  }
}

// --- Search IME + 120ms debounce ---

function scheduleSearchCommit(scope, value, delay = 120) {
  if (searchTimers.has(scope)) clearTimeout(searchTimers.get(scope));
  searchTimers.set(
    scope,
    setTimeout(() => {
      searchTimers.delete(scope);
      ui.searches[scope] = value;
      if (scope === 'group' || scope === 'library') scheduleRender('main');
      else scheduleRender('overlay');
    }, delay),
  );
}

// --- Selection & batch helpers ---

function handleShiftSelect(skillName) {
  const ordered = ui.lastLibraryOrder || [];
  const desired = !ui.selectedSkillNames.has(skillName);
  const range = ui.selectionAnchor
    ? getRangeNames(ordered, ui.selectionAnchor, skillName)
    : [skillName];
  const names = range.length ? range : [skillName];
  const next = new Set(ui.selectedSkillNames);
  for (const name of names) {
    if (desired) next.add(name);
    else next.delete(name);
  }
  ui.selectedSkillNames = next;
  ui.selectionAnchor = skillName;
  scheduleRender('main', 'batch');
}

async function handleBatchOpClick(mode) {
  const selected = Array.from(ui.selectedSkillNames);
  if (selected.length === 0 || ui.batchBusy) return;
  const groups = ui.data.globalGroups || [];
  const target = groups.find((g) => g.id === ui.batchTargetGroupId) || groups[0] || null;

  if (mode === 'add' || mode === 'remove' || mode === 'move') {
    if (!target) {
      showToast('请先新建一个全局分组作为目标', 'warning');
      return;
    }
    if (mode === 'add') {
      await requestBatchPreview(
        [{ op: 'member.bulk', scope: 'global', groupId: target.id, add: selected }],
        `将 ${selected.length} 个 Skill 加入「${target.name}」`,
      );
    } else if (mode === 'remove') {
      await requestBatchPreview(
        [{ op: 'member.bulk', scope: 'global', groupId: target.id, remove: selected }],
        `从「${target.name}」移出 ${selected.length} 个 Skill`,
      );
    } else {
      await requestBatchPreview(
        buildMoveOps(groups, target.id, selected),
        `将 ${selected.length} 个 Skill 移动到「${target.name}」`,
      );
    }
  }
}

function handleBatchCreateGroup() {
  const selected = Array.from(ui.selectedSkillNames);
  if (selected.length === 0) return;
  const count = ui.data.globalGroups.length;
  pushOverlay({
    type: 'group-form',
    mode: 'create',
    scope: 'global',
    title: `从选中 ${selected.length} 个 Skill 新建分组`,
    name: '',
    description: '',
    color: PALETTE[count % PALETTE.length],
    customInputValue: PALETTE[count % PALETTE.length],
    initialSkills: selected,
    fromBatch: true,
    busy: false,
  });
}

// --- Modal openers ---

function openGroupCreateModal({ scope = 'global', projectPath, skillName = '' } = {}) {
  const count =
    scope === 'project'
      ? findProjectByPath(ui.data.projects, projectPath)?.exclusiveGroups?.length || 0
      : ui.data.globalGroups.length;
  const color = PALETTE[count % PALETTE.length];
  pushOverlay({
    type: 'group-form',
    mode: 'create',
    scope,
    projectPath: scope === 'project' ? projectPath : undefined,
    title: scope === 'project' ? '新建项目专属分组' : skillName ? `新建分组并加入「${skillName}」` : '新建全局分组',
    name: '',
    description: '',
    color,
    customInputValue: color,
    initialSkills: skillName ? [skillName] : [],
    fromBatch: false,
    busy: false,
  });
}

function openGroupEditModal({ scope = 'global', projectPath, groupId }) {
  let group = null;
  if (scope === 'project') {
    const p = findProjectByPath(ui.data.projects, projectPath);
    group = p?.exclusiveGroups?.find((g) => g.id === groupId) || null;
  } else {
    group = ui.data.globalGroups.find((g) => g.id === groupId) || null;
  }
  if (!group) return;
  pushOverlay({
    type: 'group-form',
    mode: 'edit',
    scope,
    projectPath: scope === 'project' ? projectPath : undefined,
    groupId: group.id,
    title: scope === 'project' ? `编辑专属分组：${group.name}` : `编辑全局分组：${group.name}`,
    name: group.name,
    description: group.description || '',
    color: isHexColor(group.color) ? group.color : PALETTE[0],
    customInputValue: isHexColor(group.color) ? group.color : PALETTE[0],
    busy: false,
  });
}

function openDuplicateModal({ scope = 'global', projectPath, groupId }) {
  const project = scope === 'project' ? findProjectByPath(ui.data.projects, projectPath) : null;
  const group =
    scope === 'project'
      ? project?.exclusiveGroups?.find((g) => g.id === groupId)
      : ui.data.globalGroups.find((g) => g.id === groupId);
  if (!group) return;
  pushOverlay({
    type: 'duplicate-group',
    scope,
    projectPath: scope === 'project' ? project.path : undefined,
    groupId: group.id,
    sourceName: group.name,
    name: `${group.name} 副本`,
    busy: false,
  });
}

function openDeleteGlobalConfirm(groupId) {
  const group = ui.data.globalGroups.find((g) => g.id === groupId);
  if (!group) return;
  const usedCount =
    typeof group.usedByProjectCount === 'number'
      ? group.usedByProjectCount
      : ui.data.projects.filter((p) => (p.enabledGlobalGroupIds || []).includes(group.id)).length;
  pushOverlay({
    type: 'confirm',
    title: '删除全局分组',
    lines: [
      `确定删除全局分组「${group.name}」吗？`,
      `删除后会从 ${usedCount} 个项目移除该分组的叠加引用，并同时从全局开启列表中移除。`,
      '不会删除源目录中的任何 Skill 文件。此操作支持 6 秒撤销。',
    ],
    detail: `将从 ${usedCount} 个项目移除 · 组内 ${group.skillCount ?? (group.skills || []).length} 个 Skill`,
    confirmLabel: '确认删除',
    danger: true,
    busy: false,
    onConfirm: async () => {
      const res = await submitOpsImmediate(
        `group-delete:global:${group.id}`,
        [{ op: 'group.delete', scope: 'global', groupId: group.id }],
        `删除全局分组「${group.name}」`,
        { successMsg: `已删除全局分组「${group.name}」` },
      );
      return Boolean(res);
    },
  });
}

function openDeleteExclusiveConfirm(projectPath, groupId) {
  const project = findProjectByPath(ui.data.projects, projectPath);
  const group = project?.exclusiveGroups?.find((g) => g.id === groupId);
  if (!project || !group) return;
  pushOverlay({
    type: 'confirm',
    title: '删除项目专属分组',
    lines: [
      `确定删除「${project.name}」下的专属分组「${group.name}」吗？`,
      `会从当前项目的专属分组与编译配置中移除该组（组内 ${group.skillCount ?? (group.skills || []).length} 个引用），不会删除源目录 Skill 文件。`,
    ],
    confirmLabel: '确认删除',
    danger: true,
    busy: false,
    onConfirm: async () => {
      const res = await submitOpsImmediate(
        `group-delete:project:${group.id}`,
        [
          {
            op: 'group.delete',
            scope: 'project',
            projectPath: project.path,
            groupId: group.id,
          },
        ],
        `删除专属分组「${group.name}」`,
        { successMsg: `已删除专属分组「${group.name}」` },
      );
      return Boolean(res);
    },
  });
}

function openClearProjectConfigConfirm(projectPath) {
  const project = findProjectByPath(ui.data.projects, projectPath);
  if (!project) return;
  pushOverlay({
    type: 'confirm',
    title: '清除项目配置（保留自动发现）',
    lines: [
      `「${project.name}」由 Antigravity 自动发现，清除配置后项目仍会留在自动发现列表中，不会被隐藏。`,
      '将清空该项目的全局叠加 pin、专属分组配置，并清除受管理的 .agents/skills.json（若含外部保留条目，按后端合并规则处理）。',
    ],
    detail: project.skillsJsonPath || `${project.path}/.agents/skills.json`,
    confirmLabel: '清除项目配置',
    danger: true,
    busy: false,
    onConfirm: async () => {
      const res = await runMutation({
        key: `compat:remove-project:${pathKey(project.path)}`,
        successMsg: '已清除项目配置（保留自动发现）',
        task: () => api.removeProject({ path: project.path, removeSkillsJson: true }),
        onSuccess: () => {
          ui.selectedProjectPath = project.path;
        },
      });
      return Boolean(res);
    },
  });
}

function openRemoveManualProjectModal(projectPath) {
  const project = findProjectByPath(ui.data.projects, projectPath);
  if (!project) return;
  pushOverlay({
    type: 'project-remove',
    projectPath: project.path,
    projectName: project.name,
    removeSkillsJson: false,
    busy: false,
  });
}

function openExclusiveMembers(projectPath, groupId, initialFilter = 'all') {
  const project = findProjectByPath(ui.data.projects, projectPath);
  if (!project) return;
  const group = (project.exclusiveGroups || []).find((g) => g.id === groupId);
  if (!group) return;
  ui.searches.exclusive = '';
  getPersistentSearchInput('exclusive', { value: '' }).value = '';
  pushOverlay({
    type: 'exclusive-members',
    projectPath: project.path,
    groupId: group.id,
    filter: initialFilter,
  });
}

function openCleanupModal() {
  const defaults = (ui.data.legacySkills || [])
    .filter((x) => x.defaultSelected)
    .map((x) => x.name);
  pushOverlay({
    type: 'cleanup-legacy',
    selected: defaults,
    openTrash: ui.data.legacySkills.length === 0 && ui.data.trashItems.length > 0,
    report: null,
    busy: false,
    restoringId: '',
    _cleanupRev: 1,
  });
}

// --- Cleanup & restore ---

async function submitCleanupLegacy(entry) {
  if (!entry || entry.busy || isReadonly()) return;
  const names = Array.from(new Set(entry.selected || []));
  if (names.length === 0) return;
  entry.busy = true;
  entry.report = null;
  scheduleRender('overlay');

  try {
    const res = await executor.run('legacy-cleanup', () => api.cleanupLegacy({ names }));
    const state = extractServerState(res);
    if (state) applyServerState(state);
    else await reloadStateQuietly();

    const removed = Array.isArray(res?.removed) ? res.removed : [];
    const trashed = Array.isArray(res?.trashed) ? res.trashed : [];
    const errors = Array.isArray(res?.errors) ? res.errors : [];
    const hasErrors = errors.length > 0 || res?.ok === false;

    entry.busy = false;
    entry.report = { ok: !hasErrors, removed, trashed, errors };
    const stillOnDisk = new Set(ui.data.legacySkills.map((x) => x.name));
    entry.selected = names.filter((n) => stillOnDisk.has(n));
    entry._cleanupRev = (entry._cleanupRev || 0) + 1;

    scheduleDataRender();
    if (hasErrors) {
      // Keep modal open with honest removed/trashed/errors report when errors exist.
      showToast(`部分清理失败：删除 ${removed.length}、入回收站 ${trashed.length}、失败 ${errors.length} 项`, 'error', {
        duration: 6500,
      });
    } else {
      ui.overlays = ui.overlays.filter((e) => e.instanceId !== entry.instanceId);
      scheduleDataRender();
      showToast(
        `旧目录处理完成：直接删除 ${removed.length} 项，移入回收站 ${trashed.length} 项`,
        'success',
        { duration: 5200 },
      );
    }
  } catch (err) {
    await reloadStateQuietly();
    entry.busy = false;
    const msg = err?.serverMessage || err?.message || String(err);
    entry.report = { ok: false, removed: [], trashed: [], errors: [{ name: '清理请求', error: msg }] };
    entry._cleanupRev = (entry._cleanupRev || 0) + 1;
    scheduleDataRender();
    showToast(`清理旧目录失败：${msg}`, 'error', { duration: 5600 });
  }
}

async function restoreTrashItem(entry, id) {
  if (!entry || entry.restoringId || isReadonly()) return;
  entry.restoringId = id;
  scheduleRender('overlay');
  try {
    const res = await executor.run('legacy-restore-trash', () => api.restoreLegacyTrash({ id }));
    const state = extractServerState(res);
    if (state) applyServerState(state);
    else await reloadStateQuietly();
    entry.restoringId = '';
    entry._cleanupRev = (entry._cleanupRev || 0) + 1;
    scheduleDataRender();
    showToast(`已恢复「${res?.restoredName || '目录'}」`, 'success', { duration: 4200 });
  } catch (err) {
    entry.restoringId = '';
    await reloadStateQuietly();
    scheduleDataRender();
    showToast(`恢复失败：${err?.serverMessage || err?.message || err}`, 'error', { duration: 5600 });
  }
}

// --- Switch & immediate member helpers ---

async function handleSwitchChange(el) {
  const action = el.dataset.action;
  if (action === 'toggle-global-group') {
    const groupId = el.dataset.groupId;
    const group = ui.data.globalGroups.find((g) => g.id === groupId);
    const desired = Boolean(el.checked);
    const label = `${desired ? '开启' : '关闭'}全局分组「${group?.name || groupId}」`;
    await submitOpsImmediate(
      globalToggleControlKey(groupId),
      [{ op: 'globalGroup.toggle', groupId, enabled: desired }],
      label,
      { desiredValue: desired, successMsg: label },
    );
    return;
  }

  if (action === 'toggle-project-group') {
    const projectPath = el.dataset.projectPath || el.dataset.path || '';
    const kind = el.dataset.kind === 'exclusive' ? 'exclusive' : 'global';
    const groupId = el.dataset.groupId;
    const project = findProjectByPath(ui.data.projects, projectPath);
    if (project && project.exists === false) {
      showToast('该项目目录不存在，无法写入项目配置', 'warning');
      scheduleRender('main', 'overlay');
      return;
    }
    const desired = Boolean(el.checked);
    const label = `${desired ? '开启' : '关闭'}项目${kind === 'exclusive' ? '专属' : '叠加'}分组（${project?.name || '项目'}）`;
    await submitOpsImmediate(
      projectToggleControlKey(projectPath, kind, groupId),
      [{ op: 'projectGroup.toggle', projectPath, kind, groupId, enabled: desired }],
      label,
      { desiredValue: desired, successMsg: label },
    );
    return;
  }

  if (action === 'toggle-git-exclude') {
    const projectPath = el.dataset.projectPath || '';
    const desired = Boolean(el.checked);
    const key = `${gitExcludeControlKey(projectPath)}:compat`;
    await runMutation({
      key,
      desiredValue: desired,
      successMsg: desired ? '已开启 .git/info/exclude 自动忽略偏好' : '已关闭 .git/info/exclude 自动忽略偏好',
      task: () => api.setProjectGitExclude({ projectPath, gitExclude: desired }),
    });
    return;
  }

  if (action === 'toggle-member') {
    const scope = el.dataset.scope === 'project' ? 'project' : 'global';
    const projectPath = scope === 'project' ? el.dataset.projectPath || '' : '';
    const groupId = el.dataset.groupId || '';
    const skill = el.dataset.skill || '';
    if (!groupId || !skill) return;
    const present = Boolean(el.checked);
    const op = { op: 'member.set', scope, groupId, skill, present };
    if (scope === 'project') op.projectPath = projectPath;
    const label = `${present ? '加入' : '移出'} Skill「${skill}」`;
    await submitOpsImmediate(memberControlKey(scope, projectPath, groupId, skill), [op], label, {
      desiredValue: present,
      successMsg: label,
    });
  }
}

async function runConfirmModal(entry) {
  if (!entry || entry.busy || typeof entry.onConfirm !== 'function') return;
  entry.busy = true;
  entry.error = '';
  scheduleRender('overlay');
  let ok = false;
  try {
    ok = await entry.onConfirm(entry);
  } catch (err) {
    entry.error = err?.serverMessage || err?.message || String(err);
    ok = false;
  }
  entry.busy = false;
  if (ok) removeOverlayById(entry.instanceId);
  else scheduleRender('overlay');
}

async function submitProjectRemoveModal(entry) {
  if (!entry || entry.busy || isReadonly()) return;
  entry.busy = true;
  entry.error = '';
  scheduleRender('overlay');
  const removeSkillsJson = Boolean(entry.removeSkillsJson);
  const res = await runMutation({
    key: `compat:remove-project:${pathKey(entry.projectPath)}`,
    successMsg: removeSkillsJson
      ? '已移除手动项目并清除受管理的 skills.json'
      : '已移除手动项目记录（保留磁盘配置与专属 layer）',
    task: () => api.removeProject({ path: entry.projectPath, removeSkillsJson }),
    onSuccess: () => {
      ui.overlays = ui.overlays.filter((e) => e.instanceId !== entry.instanceId);
    },
    onError: (err, msg) => {
      entry.error = msg;
    },
  });
  entry.busy = false;
  scheduleDataRender();
  void res;
}

// --- Event handlers ---

rootEl.addEventListener('compositionstart', (event) => {
  const el = event.target;
  if (el?.dataset?.role === 'search') {
    ime.start(el);
    const scope = el.dataset.searchScope;
    if (searchTimers.has(scope)) {
      clearTimeout(searchTimers.get(scope));
      searchTimers.delete(scope);
    }
  }
});

rootEl.addEventListener('compositionend', (event) => {
  const el = event.target;
  if (el?.dataset?.role === 'search') {
    ime.end(el);
    scheduleSearchCommit(el.dataset.searchScope, el.value, 120);
  }
});

rootEl.addEventListener('input', (event) => {
  const el = event.target;
  if (!el || typeof el.getAttribute !== 'function') return;

  if (el.dataset?.role === 'search') {
    if (ime.isComposing(el) || event.isComposing) return;
    scheduleSearchCommit(el.dataset.searchScope, el.value, 120);
    return;
  }

  const field = el.getAttribute('data-field');
  if (!field) return;
  const entry = overlayEntryFromEvent(event);
  if (!entry) return;

  if (field === 'group-name' && entry.type === 'group-form') entry.name = el.value;
  else if (field === 'group-desc' && entry.type === 'group-form') entry.description = el.value;
  else if (field === 'custom-color' && entry.type === 'group-form') {
    entry.customInputValue = el.value;
    if (isHexColor(el.value.trim())) entry.color = el.value.trim();
    scheduleRender('overlay');
  } else if (field === 'dup-name' && entry.type === 'duplicate-group') entry.name = el.value;
});

rootEl.addEventListener('change', (event) => {
  const el = event.target;
  if (!el || !el.dataset?.action) return;
  const action = el.dataset.action;

  if (action === 'select-skill') {
    const skill = el.dataset.skill;
    const next = new Set(ui.selectedSkillNames);
    if (el.checked) next.add(skill);
    else next.delete(skill);
    ui.selectedSkillNames = next;
    ui.selectionAnchor = skill;
    scheduleRender('main', 'batch');
    return;
  }

  if (
    action === 'toggle-global-group' ||
    action === 'toggle-project-group' ||
    action === 'toggle-git-exclude' ||
    action === 'toggle-member'
  ) {
    void handleSwitchChange(el);
    return;
  }

  if (action === 'toggle-context-project-filter') {
    ui.projectOverlayFilter = el.checked ? 'active' : 'all';
    scheduleRender('main');
    return;
  }

  if (action === 'sort-change') {
    ui.sortBy = el.value || 'name';
    scheduleRender('main', 'overlay');
    return;
  }

  if (action === 'batch-target-change') {
    ui.batchTargetGroupId = el.value || null;
    scheduleRender('batch');
    return;
  }

  if (action === 'auto-assign-target') {
    const entry = overlayEntryFromEvent(event);
    if (entry?.type === 'auto-classify') {
      entry.assignments[el.dataset.skill] = el.value || '';
      scheduleRender('overlay');
    }
    return;
  }

  if (action === 'toggle-cleanup-item') {
    const entry = overlayEntryFromEvent(event);
    if (entry?.type === 'cleanup-legacy') {
      const set = new Set(entry.selected || []);
      if (el.checked) set.add(el.dataset.name);
      else set.delete(el.dataset.name);
      entry.selected = Array.from(set);
      el.closest('.sm-legacy-row')?.classList.toggle('is-checked', Boolean(el.checked));
      scheduleRender('overlay');
    }
    return;
  }

  if (action === 'toggle-remove-skills-json') {
    const entry = overlayEntryFromEvent(event);
    if (entry?.type === 'project-remove') {
      entry.removeSkillsJson = Boolean(el.checked);
      scheduleRender('overlay');
    }
  }
});

rootEl.addEventListener('submit', (event) => {
  event.preventDefault();
  void handleFormSubmit(event);
});

mounts.overlay.addEventListener(
  'toggle',
  (event) => {
    const details = event.target;
    if (details?.matches?.('[data-panel-region="trash-details"]')) {
      const entry = ui.overlays.find((e) => e.type === 'cleanup-legacy');
      if (entry) entry.openTrash = details.open;
    }
  },
  true,
);

rootEl.addEventListener('click', async (event) => {
  // Shift+Click range selection on library checkbox labels (prevent native double toggle).
  if (event.shiftKey && !event.isComposing) {
    const hitLabel = event.target?.closest?.('label.sm-skill-hit');
    const cb = hitLabel?.querySelector('input[type="checkbox"][data-action="select-skill"]');
    if (cb && !cb.disabled) {
      event.preventDefault();
      handleShiftSelect(cb.dataset.skill);
      return;
    }
  }

  const actionEl = event.target?.closest?.('[data-action]');
  if (!actionEl || !rootEl.contains(actionEl)) return;
  if (actionEl.disabled || actionEl.getAttribute('aria-disabled') === 'true') return;

  const action = actionEl.dataset.action;
  if (action === 'backdrop-close') {
    if (event.target !== actionEl) return;
    closeTopOverlay();
    return;
  }

  // Native form controls handle click themselves and emit change.
  if (actionEl.matches('input, select, textarea')) return;

  if (actionEl.dataset.closeSheet === '1') {
    ui.overlays = ui.overlays.filter(
      (e) => e.type !== 'context-menu' && e.type !== 'context-picker',
    );
    ui._nextReturnFocusEl =
      findVisibleByFid(rootEl, 'context-menu-btn') ||
      findVisibleByFid(rootEl, 'context-current') ||
      null;
  }

  const entry = actionEl.closest('.sm-overlay-layer') ? overlayEntryFromEvent(event) : null;

  switch (action) {
    case 'refresh':
      await loadState(true);
      break;
    case 'switch-tab':
      if (VALID_TABS.has(actionEl.dataset.tab)) {
        ui.tab = actionEl.dataset.tab;
        scheduleRender('tabs', 'main', 'batch');
      }
      break;
    case 'goto-library-filter':
      ui.tab = 'library';
      ui.libFilter = actionEl.dataset.filter || 'ungrouped';
      scheduleRender('tabs', 'main');
      break;
    case 'open-budget': {
      pushOverlay({
        type: 'budget-form',
        tokenBudget: getTokenBudget(ui.data),
        busy: false,
      });
      break;
    }
    case 'budget-preset': {
      const input = actionEl.closest('.sm-modal')?.querySelector('[data-field="budget-value"]');
      if (input) {
        input.value = actionEl.dataset.value || input.value;
        input.focus();
      }
      break;
    }
    case 'close-overlay':
      if (entry) removeOverlayById(entry.instanceId);
      else closeTopOverlay();
      break;
    case 'open-context-picker': {
      ui.searches.context = '';
      getPersistentSearchInput('context', { value: '' }).value = '';
      pushOverlay({
        type: 'context-picker',
        kind: ui.tab === 'projects' ? 'projects' : 'global',
      });
      break;
    }
    case 'open-context-menu':
      pushOverlay({
        type: 'context-menu',
        kind: ui.tab === 'projects' ? 'projects' : 'global',
      });
      break;
    case 'context-select-group':
      ui.selectedGlobalGroupId = actionEl.dataset.groupId || null;
      removeOverlayById(entry?.instanceId);
      ui._focusContextBar = true;
      scheduleDataRender();
      break;
    case 'context-select-project': {
      const rawPath = actionEl.dataset.projectPath || actionEl.dataset.path || '';
      const matched = findProjectByPath(ui.data.projects, rawPath);
      ui.selectedProjectPath = matched ? matched.path : rawPath;
      if (entry) removeOverlayById(entry.instanceId);
      ui._focusContextBar = true;
      scheduleDataRender();
      break;
    }
    case 'select-global-group':
      ui.selectedGlobalGroupId = actionEl.dataset.groupId || null;
      scheduleRender('main');
      break;
    case 'select-project': {
      const rawPath = actionEl.dataset.projectPath || actionEl.dataset.path || '';
      const matched = findProjectByPath(ui.data.projects, rawPath);
      ui.selectedProjectPath = matched ? matched.path : rawPath;
      scheduleRender('main');
      break;
    }
    case 'group-filter':
      ui.groupFilter = actionEl.dataset.filter || 'all';
      scheduleRender('main');
      break;
    case 'lib-filter':
      ui.libFilter = actionEl.dataset.filter || 'all';
      scheduleRender('main');
      break;
    case 'exclusive-filter':
      if (entry?.type === 'exclusive-members') {
        entry.filter = actionEl.dataset.filter || 'all';
        scheduleRender('overlay');
      }
      break;
    case 'project-overlay-filter':
      ui.projectOverlayFilter = actionEl.dataset.filter || 'all';
      scheduleRender('main');
      break;
    case 'toggle-context-project-filter':
      // Switch handled via native change; this branch never reached for input.
      break;
    case 'open-create-global':
      openGroupCreateModal({ scope: 'global' });
      break;
    case 'edit-global':
      openGroupEditModal({
        scope: 'global',
        groupId: actionEl.dataset.groupId || ui.selectedGlobalGroupId,
      });
      break;
    case 'open-duplicate-group':
      openDuplicateModal({
        scope: actionEl.dataset.scope === 'project' ? 'project' : 'global',
        projectPath: actionEl.dataset.projectPath,
        groupId: actionEl.dataset.groupId,
      });
      break;
    case 'open-merge-global': {
      const groupId = actionEl.dataset.groupId || ui.selectedGlobalGroupId;
      const group = ui.data.globalGroups.find((g) => g.id === groupId);
      if (!group) break;
      const firstOther = ui.data.globalGroups.find((g) => g.id !== group.id);
      pushOverlay({
        type: 'merge-group',
        groupId: group.id,
        sourceName: group.name,
        targetGroupId: firstOther?.id || '',
        busy: false,
      });
      break;
    }
    case 'reorder-global': {
      const groupId = actionEl.dataset.groupId || ui.selectedGlobalGroupId;
      const dir = Number(actionEl.dataset.dir) < 0 ? -1 : 1;
      const groups = ui.data.globalGroups || [];
      const ids = groups.map((g) => g.id);
      const idx = ids.indexOf(groupId);
      const swapIdx = idx + dir;
      if (idx < 0 || swapIdx < 0 || swapIdx >= ids.length) break;
      const nextIds = [...ids];
      const tmp = nextIds[idx];
      nextIds[idx] = nextIds[swapIdx];
      nextIds[swapIdx] = tmp;
      await submitOpsImmediate('global-reorder', [{ op: 'globalGroup.reorder', groupIds: nextIds }], dir < 0 ? '上移全局分组' : '下移全局分组', {
        successMsg: dir < 0 ? '已上移分组' : '已下移分组',
      });
      break;
    }
    case 'open-delete-global':
      openDeleteGlobalConfirm(actionEl.dataset.groupId || ui.selectedGlobalGroupId);
      break;
    case 'bulk-filtered': {
      const groupId = actionEl.dataset.groupId || ui.selectedGlobalGroupId;
      const group = ui.data.globalGroups.find((g) => g.id === groupId);
      if (!group || ui.batchBusy) break;
      const mode = actionEl.dataset.mode === 'remove' ? 'remove' : 'add';
      const items = buildGroupSkillItems({
        skills: ui.data.skills,
        group,
        scope: 'global',
        query: ui.searches.group || '',
        filter: ui.groupFilter,
        sortBy: ui.sortBy,
      })
        .filter((item) => !item.missing)
        .map((item) => item.name);
      if (items.length === 0) {
        showToast('当前筛选下没有可操作的 Skill', 'info');
        break;
      }
      const op = { op: 'member.bulk', scope: 'global', groupId, ...(mode === 'add' ? { add: items } : { remove: items }) };
      await requestBatchPreview([op], `${mode === 'add' ? '加入' : '移出'}「${group.name}」的 ${items.length} 个筛选 Skill`, {
        clearSelection: false,
      });
      break;
    }
    case 'clean-group-missing': {
      const scope = actionEl.dataset.scope === 'project' ? 'project' : 'global';
      const projectPath = actionEl.dataset.projectPath || '';
      const groupId = actionEl.dataset.groupId;
      let group = null;
      if (scope === 'project') {
        group = findProjectByPath(ui.data.projects, projectPath)?.exclusiveGroups?.find((g) => g.id === groupId) || null;
      } else {
        group = ui.data.globalGroups.find((g) => g.id === groupId) || null;
      }
      if (!group) break;
      const missing = getMissingSkillNames(group, ui.data.skills);
      if (missing.length === 0) {
        showToast('该分组没有失效引用', 'info');
        break;
      }
      const op = { op: 'member.bulk', scope, groupId: group.id, remove: missing };
      if (scope === 'project') op.projectPath = projectPath;
      await requestBatchPreview([op], `清理「${group.name}」的 ${missing.length} 个失效引用`, {
        clearSelection: false,
      });
      break;
    }
    case 'clean-all-missing': {
      const refs = collectMissingRefs(ui.data);
      if (refs.length === 0 || ui.batchBusy) break;
      const byGroup = new Map();
      for (const ref of refs) {
        const key = `${ref.scope}:${ref.projectPath || ''}:${ref.groupId}`;
        if (!byGroup.has(key)) {
          byGroup.set(key, { scope: ref.scope, projectPath: ref.projectPath || '', groupId: ref.groupId, names: new Set() });
        }
        byGroup.get(key).names.add(ref.name);
      }
      const ops = [];
      for (const entryInfo of byGroup.values()) {
        const op = { op: 'member.bulk', scope: entryInfo.scope, groupId: entryInfo.groupId, remove: Array.from(entryInfo.names) };
        if (entryInfo.scope === 'project') op.projectPath = entryInfo.projectPath;
        ops.push(op);
      }
      await requestBatchPreview(ops, `一键清理全部失效引用（${refs.length} 处引用）`, {
        clearSelection: false,
      });
      break;
    }
    case 'remove-ghost': {
      const scope = actionEl.dataset.scope === 'project' ? 'project' : 'global';
      const projectPath = scope === 'project' ? actionEl.dataset.projectPath || '' : '';
      const groupId = actionEl.dataset.groupId || '';
      const skill = actionEl.dataset.skill || '';
      if (!groupId || !skill) break;
      const op = { op: 'member.set', scope, groupId, skill, present: false };
      if (scope === 'project') op.projectPath = projectPath;
      await submitOpsImmediate(
        memberControlKey(scope, projectPath, groupId, skill),
        [op],
        `移除失效引用「${skill}」`,
        {
          successMsg: `已移除失效引用「${skill}」`,
          desiredValue: undefined,
        },
      );
      break;
    }
    case 'preview-skill':
      await openSkillPreview(actionEl.dataset.skill);
      break;
    case 'close-preview-rail':
      previewRequestSeq += 1;
      ui.preview = null;
      scheduleRender('main');
      break;
    case 'preview-to-rail':
      if (ui.preview) {
        ui.overlays = ui.overlays.filter((e) => e.type !== 'skill-preview');
        scheduleRender('main', 'overlay');
      }
      break;
    case 'preview-compiled':
      openCompiledPreview(
        actionEl.dataset.scope === 'project' ? 'project' : 'global',
        actionEl.dataset.projectPath || ui.selectedProjectPath,
      );
      break;
    case 'reload-compiled-preview':
      if (entry?.type === 'compiled-preview') await loadCompiledInto(entry);
      break;
    case 'quick-assign':
      pushOverlay({ type: 'quick-assign', skillName: actionEl.dataset.skill || '' });
      break;
    case 'create-group-for-skill':
      if (actionEl.dataset.skill) openGroupCreateModal({ scope: 'global', skillName: actionEl.dataset.skill });
      break;
    case 'open-add-project':
      pushOverlay({ type: 'add-project', path: '', name: '', busy: false });
      break;
    case 'open-create-exclusive': {
      const pPath = actionEl.dataset.projectPath || ui.selectedProjectPath;
      if (pPath) openGroupCreateModal({ scope: 'project', projectPath: pPath });
      break;
    }
    case 'open-edit-exclusive':
      openGroupEditModal({
        scope: 'project',
        projectPath: actionEl.dataset.projectPath || ui.selectedProjectPath,
        groupId: actionEl.dataset.groupId,
      });
      break;
    case 'open-delete-exclusive':
      openDeleteExclusiveConfirm(
        actionEl.dataset.projectPath || ui.selectedProjectPath,
        actionEl.dataset.groupId,
      );
      break;
    case 'open-exclusive-members':
      openExclusiveMembers(
        actionEl.dataset.projectPath || ui.selectedProjectPath,
        actionEl.dataset.groupId,
        actionEl.dataset.filter || 'all',
      );
      break;
    case 'clear-project-config':
      openClearProjectConfigConfirm(actionEl.dataset.projectPath || ui.selectedProjectPath);
      break;
    case 'open-remove-project':
      openRemoveManualProjectModal(actionEl.dataset.projectPath || ui.selectedProjectPath);
      break;
    case 'submit-project-remove':
      await submitProjectRemoveModal(entry);
      break;
    case 'run-confirm':
      await runConfirmModal(entry);
      break;
    case 'pick-color':
      if (entry?.type === 'group-form' && isHexColor(actionEl.dataset.color)) {
        entry.color = actionEl.dataset.color;
        entry.customInputValue = actionEl.dataset.color;
        scheduleRender('overlay');
      }
      break;
    case 'auto-classify':
      await startAutoClassifyPreview();
      break;
    case 'apply-auto-classify':
      await applyAutoClassify(entry);
      break;
    case 'refresh-auto-classify':
      await refreshAutoClassify(entry);
      break;
    case 'batch-op':
      await handleBatchOpClick(actionEl.dataset.mode);
      break;
    case 'batch-create-group':
      handleBatchCreateGroup();
      break;
    case 'clear-selection':
      ui.selectedSkillNames = new Set();
      ui.selectionAnchor = null;
      scheduleRender('main', 'batch');
      break;
    case 'toggle-select-visible': {
      const mode = actionEl.dataset.mode;
      const names = (ui.lastLibraryOrder || []).filter((name) =>
        ui.data.skills.some((s) => s.name === name),
      );
      const next = new Set(ui.selectedSkillNames);
      for (const name of names) {
        if (mode === 'clear') next.delete(name);
        else next.add(name);
      }
      ui.selectedSkillNames = next;
      scheduleRender('main', 'batch');
      break;
    }
    case 'confirm-batch-preview':
      await confirmBatchCommit(entry);
      break;
    case 'repreview-batch':
      await repreviewBatch(entry);
      break;
    case 'open-cleanup':
      openCleanupModal();
      break;
    case 'cleanup-select-defaults':
      if (entry?.type === 'cleanup-legacy') {
        entry.selected = ui.data.legacySkills.filter((x) => x.defaultSelected).map((x) => x.name);
        entry._cleanupRev = (entry._cleanupRev || 0) + 1;
        scheduleRender('overlay');
      }
      break;
    case 'cleanup-select-none':
      if (entry?.type === 'cleanup-legacy') {
        entry.selected = [];
        entry._cleanupRev = (entry._cleanupRev || 0) + 1;
        scheduleRender('overlay');
      }
      break;
    case 'submit-cleanup-legacy':
      await submitCleanupLegacy(entry);
      break;
    case 'restore-trash':
      await restoreTrashItem(entry, actionEl.dataset.id);
      break;
    case 'open-bypass-list':
      pushOverlay({ type: 'bypass-list' });
      break;
    case 'undo-toast':
      await performUndo();
      break;
    case 'dismiss-toast':
      if (toastTimer) {
        clearTimeout(toastTimer);
        toastTimer = null;
      }
      ui.toast = null;
      scheduleRender('toast');
      break;
    default:
      break;
  }
});

// --- Global keyboard & focus trap ---

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    if (event.isComposing || event.keyCode === 229) return;
    if (ui.overlays.length > 0) {
      event.preventDefault();
      closeTopOverlay();
      return;
    }
    if (ui.preview) {
      event.preventDefault();
      ui.preview = null;
      previewRequestSeq += 1;
      scheduleRender('main');
    }
    return;
  }

  if (event.key === 'Tab' && ui.overlays.length > 0) {
    const layers = mounts.overlay.querySelectorAll('.sm-overlay-layer');
    const topLayer = layers[layers.length - 1];
    if (topLayer) {
      const dialog = topLayer.querySelector('[role="dialog"]') || topLayer;
      trapTabKey(dialog, event);
    }
    return;
  }

  if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && event.target?.getAttribute?.('role') === 'tab') {
    event.preventDefault();
    const tabs = ['global', 'projects', 'library'];
    const idx = tabs.indexOf(ui.tab);
    const nextIdx =
      event.key === 'ArrowRight'
        ? (idx + 1) % tabs.length
        : (idx - 1 + tabs.length) % tabs.length;
    ui.tab = tabs[nextIdx];
    ui._focusTabId = ui.tab;
    scheduleRender('tabs', 'main');
  }
});

// --- Host lifecycle (register BEFORE connect) ---

app.ontoolinput = (params) => {
  const args = params?.arguments || {};
  if (VALID_TABS.has(args.tab)) ui.tab = args.tab;
  if (args.projectPath) ui.selectedProjectPath = args.projectPath;
  if (ui.data) scheduleDataRender();
};

app.ontoolresult = (result) => {
  const sc = result?.structuredContent || result?.params?.structuredContent;
  if (sc?.initialTab && VALID_TABS.has(sc.initialTab)) ui.tab = sc.initialTab;
  if (sc?.initialProjectPath) ui.selectedProjectPath = sc.initialProjectPath;
  if (ui.data) scheduleDataRender();
};

bindHostTheme(app);

onWideViewportChange((wide) => {
  if (wide && ui.overlays.some((e) => e.type === 'skill-preview')) {
    ui.overlays = ui.overlays.filter((e) => e.type !== 'skill-preview');
  } else if (!wide && ui.preview && !ui.overlays.some((e) => e.type === 'skill-preview')) {
    ui.overlays = [
      ...ui.overlays,
      { type: 'skill-preview', instanceId: nextInstanceId(), _returnFocus: null },
    ];
  }
  scheduleRender('main', 'overlay');
});

async function boot() {
  scheduleRender('header', 'main', 'alert', 'tabs', 'batch', 'overlay', 'toast');
  try {
    await app.connect();
    try {
      applyHostTheme(app.getHostContext());
    } catch {
      // Theme variables are optional; CSS fallbacks remain AA-safe.
    }
    await loadState(false);
  } catch (err) {
    ui.loadError = `无法连接 MCP 服务：${err?.message || err}`;
    scheduleRender('header', 'main');
  }
}

void boot();
