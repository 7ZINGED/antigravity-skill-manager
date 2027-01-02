import { App } from '@modelcontextprotocol/ext-apps';
import { findProjectByPath, isReadonlyState, normalizeStateData, syncSettingsDraft } from './state.mjs';
import { createImeTracker } from './dom.mjs';
import { createApi, createKeyedExecutor } from './api.mjs';
import { createMounts, createRenderer } from './runtime/renderer.mjs';
import { createMutationController } from './runtime/mutations.mjs';
import { bindHostBridge } from './runtime/host-bridge.mjs';
import { createWorkflows } from './controllers/workflows.mjs';
import { createModalOpeners } from './controllers/modals.mjs';
import { createSettingsActions } from './controllers/settings-actions.mjs';
import { createFormHandlers } from './controllers/forms.mjs';
import { createClickHandler } from './controllers/click-actions.mjs';
import { bindAppEvents } from './controllers/events.mjs';

const rootEl = document.getElementById('app') || document.body;
const mounts = createMounts(rootEl);

const app = new App({ name: 'skill-manager', version: '1.0.0' }, {});
const api = createApi(app);
const executor = createKeyedExecutor();
const ime = createImeTracker();

let instanceSeq = 0;
let requestSeq = 0;
let currentRevision;
let previewRequestSeq = 0;
let toastTimer = null;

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

let mutations;
const renderer = createRenderer({
  rootEl,
  mounts,
  ui,
  isReadonly,
  isPending: (key) => mutations.isPending(key),
  pendingValue: (key, fallback) => mutations.pendingValue(key, fallback),
  hasPending: () => mutations.hasPending(),
});
const { schedule: scheduleRender } = renderer;

function clearToastTimer() {
  if (toastTimer) {
    clearTimeout(toastTimer);
    toastTimer = null;
  }
}

function clearToast() {
  clearToastTimer();
  ui.toast = null;
  scheduleRender('toast');
}

function showToast(message, kind = 'info', { duration = 3600, undoToken = '', undoLabel = '' } = {}) {
  clearToastTimer();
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

const stateApi = { isReadonly, getRevision, applyServerState, makeRequestId };
const toastApi = { show: showToast, clear: clearToast, clearTimer: clearToastTimer };

mutations = createMutationController({
  ui,
  api,
  executor,
  state: stateApi,
  render: renderer,
  toast: toastApi,
});

const runtime = {
  ui,
  dom: { rootEl, mounts, ime },
  api,
  executor,
  state: stateApi,
  render: renderer,
  toast: toastApi,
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
  mutations: {
    run: mutations.run,
    submitOps: mutations.submitOps,
    reloadQuietly: mutations.reloadQuietly,
    loadState: mutations.loadState,
  },
  undo: {
    perform: mutations.performUndo,
    getActiveToken: mutations.getActiveUndoToken,
    isBusy: mutations.isUndoBusy,
  },
  preview: { getSeq: () => previewRequestSeq, nextSeq: () => ++previewRequestSeq },
};

const workflows = createWorkflows(runtime);
const modals = createModalOpeners(runtime);
const settingsActions = createSettingsActions(runtime);
const { handleFormSubmit, handleSwitchChange } = createFormHandlers(runtime, workflows, settingsActions);
const handleClick = createClickHandler(runtime, workflows, modals, settingsActions);
bindAppEvents(runtime, { handleFormSubmit, handleSwitchChange, handleClick, settingsActions });

const boot = bindHostBridge({ app, ui, runtime, loadState: mutations.loadState });
void boot();
