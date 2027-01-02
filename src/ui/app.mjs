import { App } from '@modelcontextprotocol/ext-apps';
import { logoSvg } from './logo.mjs';
import { VALID_TABS, findProjectByPath, isReadonlyState, normalizeStateData, syncSettingsDraft } from './state.mjs';
import { esc, setHtmlPreservingFocus, createImeTracker, findVisibleByFid } from './dom.mjs';
import {
  createApi,
  extractServerState,
  extractUndoInfo,
  isRevisionConflict,
  createKeyedExecutor,
} from './api.mjs';
import { applyHostTheme, bindHostTheme, isWideViewport, onWideViewportChange } from './theme.mjs';
import { renderHeader, renderLoadingHeader } from './views/header.mjs';
import { renderAlerts } from './views/alerts.mjs';
import { renderTabs } from './views/tabs.mjs';
import { renderGlobalView } from './views/global.mjs';
import { renderProjectsView } from './views/projects.mjs';
import { renderLibraryView, renderBatchDockHtml } from './views/library.mjs';
import { renderSettingsView } from './views/settings.mjs';
import { syncPreviewRail } from './views/preview-rail.mjs';
import { renderOverlayStack } from './views/overlays.mjs';
import { createWorkflows } from './controllers/workflows.mjs';
import { createModalOpeners } from './controllers/modals.mjs';
import { createSettingsActions } from './controllers/settings-actions.mjs';
import { createFormHandlers } from './controllers/forms.mjs';
import { createClickHandler } from './controllers/click-actions.mjs';
import { bindAppEvents } from './controllers/events.mjs';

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
let previewRequestSeq = 0;
let toastTimer = null;
let undoInFlight = false;
let renderQueued = false;
const dirtyRoots = new Set();
const pendingMap = new Map();

const ui = {
  data: null,
  loadError: '',
  refreshing: false,
  view: 'manage',
  settingsSection: 'general',
  settingsUpdate: { checking: false, updating: false, info: null, applied: null, error: '' },
  settingsDraft: { tokenBudget: '10000', budgetWarnPercent: '80', modelToolVisibility: 'off', dirtyBudget: false, dirtyModelTools: false },
  settingsBusy: {},
  settingsErrors: {},
  tab: 'global',
  selectedGlobalGroupId: null,
  selectedProjectPath: null,
  selectedProject: null,
  searches: { group: '', library: '', exclusive: '', context: '' },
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
  hostCapabilities: {},
  overlays: [],
  toast: null,
  _restoreFid: '',
  _focusContextBar: false,
  _focusTabId: '',
  _nextReturnFocusEl: null,
};

const nextInstanceId = () => `ov-${Date.now().toString(36)}-${(++instanceSeq).toString(36)}`;
const makeRequestId = () =>
  `ui-${Date.now().toString(36)}-${(++requestSeq).toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
const isReadonly = () => isReadonlyState(ui.data);
const isPending = (key) => pendingMap.has(key);
const pendingValue = (key, fallback) => {
  if (!pendingMap.has(key)) return fallback;
  const v = pendingMap.get(key).value;
  return v === undefined ? fallback : v;
};
const getRevision = () => {
  const raw = ui.data?.revision ?? currentRevision;
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
};

function applyServerState(raw) {
  if (!raw || typeof raw !== 'object') return;
  const data = normalizeStateData(raw);
  ui.data = data;
  ui.loadError = '';
  syncSettingsDraft(ui.settingsDraft, data);
  if (data.revision !== undefined && data.revision !== null) {
    const rev = Number(data.revision);
    if (Number.isFinite(rev)) currentRevision = rev;
  }
  if (!data.globalGroups.some((g) => g.id === ui.selectedGlobalGroupId)) {
    ui.selectedGlobalGroupId = data.globalGroups[0]?.id || null;
  }
  const matchedProject = findProjectByPath(data.projects, ui.selectedProjectPath);
  ui.selectedProjectPath = matchedProject ? matchedProject.path : data.projects[0]?.path || null;
  if (!data.globalGroups.some((g) => g.id === ui.batchTargetGroupId)) {
    ui.batchTargetGroupId = data.globalGroups[0]?.id || null;
  }
  const validSkillNames = new Set(data.skills.map((s) => s.name));
  let changed = false;
  for (const name of ui.selectedSkillNames) {
    if (!validSkillNames.has(name)) {
      ui.selectedSkillNames.delete(name);
      changed = true;
    }
  }
  if (changed && ui.selectionAnchor && !validSkillNames.has(ui.selectionAnchor)) {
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
    hostCapabilities: ui.hostCapabilities || {},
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
  const sig = ui.loadError ? `error:${ui.loadError}` : 'loading';
  if (main.getAttribute('data-boot-state') === sig) return;
  main.setAttribute('data-boot-state', sig);
  main.innerHTML = `<div class="sm-loading-view"><span class="sm-brand-logo">${logoSvg({ size: 26 })}</span><div>${ui.loadError ? `<span class="sm-danger-text">${esc(ui.loadError)}</span>` : '<span>正在连接 Skill 分组管理服务…</span>'}</div>${ui.loadError ? '<button type="button" class="sm-btn primary sm" data-action="refresh">重试连接</button>' : ''}</div>`;
}

function renderToast(region) {
  const t = ui.toast;
  if (!t) {
    if (region.childNodes.length > 0) region.replaceChildren();
    return;
  }
  const toneClass =
    t.kind === 'success' ? 'is-success' : t.kind === 'error' ? 'is-error' : t.kind === 'warning' || t.kind === 'warn' ? 'is-warn' : '';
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
    for (const k of ['alert', 'tabs', 'batch', 'overlay']) {
      if (set.has(k) && mounts[k].childNodes.length) mounts[k].replaceChildren();
    }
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
  if (set.has('tabs')) {
    if (ui.view === 'settings') mounts.tabs.replaceChildren();
    else renderTabs(mounts.tabs, ctx);
  }
  if (set.has('main')) {
    if (ui.view === 'settings') {
      renderSettingsView(mounts.main, ctx);
    } else {
      if (ui.tab === 'global') renderGlobalView(mounts.main, ctx);
      else if (ui.tab === 'projects') renderProjectsView(mounts.main, ctx);
      else renderLibraryView(mounts.main, ctx);
      syncPreviewRail(mounts.main, ctx);
    }
  }
  if (set.has('batch')) setHtmlPreservingFocus(mounts.batch, renderBatchDockHtml(ctx));
  syncInert();
  if (set.has('overlay')) renderOverlayStack(mounts.overlay, ui, ctx);
  if (set.has('toast')) renderToast(mounts.toast);
  rootEl.classList.toggle('has-batch', ui.view !== 'settings' && ui.selectedSkillNames.size > 0);
  if (ui._focusContextBar) {
    ui._focusContextBar = false;
    (findVisibleByFid(mounts.main, 'context-current') || findVisibleByFid(mounts.tabs, `tab:${ui.tab}`))?.focus({ preventScroll: true });
  }
  if (ui._focusTabId) {
    const tabId = ui._focusTabId;
    ui._focusTabId = '';
    findVisibleByFid(mounts.tabs, `tab:${tabId}`)?.focus?.({ preventScroll: true });
  }
  if (ui._restoreFid) {
    const active = document.activeElement;
    if (!active || active === document.body || active.getAttribute?.('role') === 'dialog') {
      const target = findVisibleByFid(rootEl, ui._restoreFid);
      if (target) {
        ui._restoreFid = '';
        target.focus({ preventScroll: true });
      } else if (!pendingMap.size) ui._restoreFid = '';
    } else ui._restoreFid = '';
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
const scheduleDataRender = () => scheduleRender(DATA_ROOTS);

function clearToast() {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  ui.toast = null;
  scheduleRender('toast');
}

function showToast(message, kind = 'info', { duration = 3600, undoToken = '', undoLabel = '' } = {}) {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  ui.toast = { message: String(message || ''), kind, undoToken: undoToken || '', undoLabel: undoLabel || '', busy: false };
  scheduleRender('toast');
  if (duration > 0) {
    toastTimer = setTimeout(() => {
      toastTimer = null;
      ui.toast = null;
      scheduleRender('toast');
    }, duration);
  }
}

const topOverlay = () => ui.overlays[ui.overlays.length - 1] || null;
const overlayEntryFromEvent = (event) => {
  const id = event.target?.closest?.('.sm-overlay-layer')?.getAttribute('data-instance-id');
  return (id && ui.overlays.find((e) => String(e.instanceId) === id)) || topOverlay();
};
function pushOverlay(entry, { render = true } = {}) {
  let returnEl = entry._returnFocus;
  if (returnEl === undefined) {
    returnEl = ui._nextReturnFocusEl || (document.activeElement !== document.body ? document.activeElement : null);
  }
  ui._nextReturnFocusEl = null;
  const enriched = { ...entry, instanceId: nextInstanceId(), _returnFocus: returnEl };
  ui.overlays = [...ui.overlays, enriched];
  if (render) scheduleRender('overlay');
  return enriched;
}
function removeOverlaysWhere(predicate, { render = true } = {}) {
  const next = ui.overlays.filter((e) => !predicate(e));
  if (next.length === ui.overlays.length) return false;
  ui.overlays = next;
  if (render) scheduleRender('overlay');
  return true;
}
const removeOverlayById = (instanceId, opts) => removeOverlaysWhere((e) => e.instanceId === instanceId, opts);
const removeOverlaysByType = (type, opts) => removeOverlaysWhere((e) => e.type === type, opts);
function closeTopOverlay() {
  if (ui.overlays.length === 0) return;
  ui.overlays = ui.overlays.slice(0, -1);
  scheduleRender('overlay');
}

async function runMutation({ key, task, desiredValue, successMsg = null, showUndo = true, onSuccess, onError, silentErrorToast = false }) {
  if (isReadonly()) {
    showToast('当前为只读恢复模式，所有写入已禁用', 'warning');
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
    if (nextState) applyServerState(nextState);
    else await reloadStateQuietly();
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
        showToast(successMsg, warnings.length ? 'warning' : 'success', { duration: warnings.length ? 5200 : 3200 });
      }
    }
    return res;
  } catch (err) {
    if (pendingMap.get(key)?.id === pendingId) pendingMap.delete(key);
    await reloadStateQuietly();
    const rawMsg = err?.serverMessage || err?.message || String(err);
    const detail = isRevisionConflict(err) ? `${rawMsg}（已同步最新版本，请重试）` : rawMsg;
    if (typeof onError === 'function') onError(err, detail);
    if (!silentErrorToast) showToast(`操作失败：${detail}`, 'error', { duration: 5600 });
    scheduleDataRender();
    return null;
  }
}

const submitOpsImmediate = (key, ops, label, options = {}) =>
  runMutation({
    key,
    desiredValue: options.desiredValue,
    successMsg: options.successMsg !== undefined ? options.successMsg : label,
    showUndo: options.showUndo !== false,
    onSuccess: options.onSuccess,
    onError: options.onError,
    silentErrorToast: options.silentErrorToast,
    task: () => {
      const args = { requestId: makeRequestId(), dryRun: false, label, ops };
      const rev = getRevision();
      if (typeof rev === 'number') args.expectedRevision = rev;
      return api.applyOps(args);
    },
  });

async function reloadStateQuietly() {
  try {
    applyServerState(await api.getState({ refresh: false }));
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
    applyServerState(await api.getState({ refresh }));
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

function getActiveUndoToken() {
  return ui.toast?.undoToken || extractUndoInfo(null, ui.data)?.token || ui.data?.undoHistory?.[0]?.token || '';
}

async function performUndo({ token: explicitToken = '', allowJump = false } = {}) {
  const token = explicitToken || getActiveUndoToken();
  if (!token || undoInFlight || ui.toast?.busy) return;
  if (isReadonly()) {
    showToast('只读恢复模式下不能执行撤销写入', 'warning');
    return;
  }
  undoInFlight = true;
  if (ui.toast?.undoToken === token) ui.toast.busy = true;
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
  scheduleRender('header', 'toast', 'overlay');
  try {
    const res = await executor.run('sm-undo', () => {
      const args = { token };
      if (allowJump) args.allowJump = true;
      const rev = getRevision();
      if (typeof rev === 'number') args.expectedRevision = rev;
      return api.undo(args);
    });
    ui.settingsDraft.dirtyBudget = false;
    ui.settingsDraft.dirtyModelTools = false;
    applyServerState(extractServerState(res) || res);
    ui.toast = null;
    showToast(`已撤销${res?.restoredLabel ? `：${res.restoredLabel}` : ''}`, 'success', { duration: 3600 });
    scheduleDataRender();
  } catch (err) {
    await reloadStateQuietly();
    if (ui.toast?.undoToken === token) ui.toast = null;
    showToast(`撤销失败：${err?.serverMessage || err?.message || err}`, 'error', { duration: 5600 });
    scheduleDataRender();
  } finally {
    undoInFlight = false;
    scheduleRender('header', 'overlay');
  }
}

const runtime = {
  ui,
  dom: { rootEl, mounts, ime },
  api,
  executor,
  state: { isReadonly, getRevision, applyServerState, makeRequestId },
  render: { schedule: scheduleRender, scheduleData: scheduleDataRender },
  toast: { show: showToast, clear: clearToast },
  overlays: {
    top: topOverlay,
    fromEvent: overlayEntryFromEvent,
    find: (pred) => ui.overlays.find(pred) || null,
    hasType: (type) => ui.overlays.some((e) => e.type === type),
    push: pushOverlay,
    removeById: removeOverlayById,
    removeByType: removeOverlaysByType,
    removeWhere: removeOverlaysWhere,
    closeTop: closeTopOverlay,
  },
  mutations: { run: runMutation, submitOps: submitOpsImmediate, reloadQuietly: reloadStateQuietly, loadState },
  undo: { perform: performUndo, getActiveToken: getActiveUndoToken, isBusy: () => undoInFlight },
  preview: { getSeq: () => previewRequestSeq, nextSeq: () => ++previewRequestSeq },
};

const workflows = createWorkflows(runtime);
const modals = createModalOpeners(runtime);
const settingsActions = createSettingsActions(runtime);
const { handleFormSubmit, handleSwitchChange } = createFormHandlers(runtime, workflows, settingsActions);
const handleClick = createClickHandler(runtime, workflows, modals, settingsActions);
bindAppEvents(runtime, { handleFormSubmit, handleSwitchChange, handleClick, settingsActions });

app.ontoolcancelled = () => {
  ui.refreshing = false;
  ui.batchBusy = false;
  ui.autoClassifyBusy = false;
  if (ui.preview?.loading) {
    runtime.preview.nextSeq();
    ui.preview = { ...ui.preview, loading: false, error: '请求已取消' };
  }
  scheduleDataRender();
};
app.ontoolinput = (params) => {
  const args = params?.arguments || {};
  if (VALID_TABS.has(args.tab)) {
    ui.tab = args.tab;
    ui.view = 'manage';
  }
  if (args.projectPath) {
    ui.selectedProjectPath = args.projectPath;
    ui.view = 'manage';
  }
  if (ui.data) scheduleDataRender();
};
app.ontoolresult = (result) => {
  const sc = result?.structuredContent || result?.params?.structuredContent;
  if (sc?.initialTab && VALID_TABS.has(sc.initialTab)) {
    ui.tab = sc.initialTab;
    ui.view = 'manage';
  }
  if (sc?.initialProjectPath) {
    ui.selectedProjectPath = sc.initialProjectPath;
    ui.view = 'manage';
  }
  if (ui.data) scheduleDataRender();
};
bindHostTheme(app);
onWideViewportChange((wide) => {
  if (wide) runtime.overlays.removeByType('skill-preview', { render: false });
  else if (ui.preview && !runtime.overlays.hasType('skill-preview')) {
    runtime.overlays.push({ type: 'skill-preview', _returnFocus: null }, { render: false });
  }
  scheduleRender('main', 'overlay');
});

async function boot() {
  scheduleRender('header', 'main', 'alert', 'tabs', 'batch', 'overlay', 'toast');
  try {
    await app.connect();
    try { ui.hostCapabilities = app.getHostCapabilities?.() || {}; } catch { ui.hostCapabilities = {}; }
    try { applyHostTheme(app.getHostContext()); } catch { /* CSS fallbacks remain AA-safe */ }
    await loadState(false);
  } catch (err) {
    ui.loadError = `无法连接 MCP 服务：${err?.message || err}`;
    scheduleRender('header', 'main');
  }
}

void boot();
