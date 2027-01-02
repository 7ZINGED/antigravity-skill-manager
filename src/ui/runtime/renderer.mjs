import { logoSvg } from '../logo.mjs';
import { findProjectByPath } from '../state.mjs';
import { esc, setHtmlPreservingFocus, findVisibleByFid } from '../dom.mjs';
import { isWideViewport } from '../theme.mjs';
import { renderHeader, renderLoadingHeader } from '../views/header.mjs';
import { renderAlerts } from '../views/alerts.mjs';
import { renderTabs } from '../views/tabs.mjs';
import { renderGlobalView } from '../views/global.mjs';
import { renderProjectsView } from '../views/projects.mjs';
import { renderLibraryView, renderBatchDockHtml } from '../views/library.mjs';
import { renderSettingsView } from '../views/settings.mjs';
import { syncPreviewRail } from '../views/preview-rail.mjs';
import { renderOverlayStack } from '../views/overlays.mjs';

export const DATA_ROOTS = ['header', 'alert', 'tabs', 'main', 'batch', 'overlay'];

export function createMounts(rootEl) {
  const mounts = {};
  for (const name of [...DATA_ROOTS, 'toast']) {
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
  return mounts;
}

export function createRenderer({
  rootEl,
  mounts,
  ui,
  isReadonly,
  isPending,
  pendingValue,
  hasPending,
}) {
  let renderQueued = false;
  const dirtyRoots = new Set();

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
        } else if (!hasPending()) ui._restoreFid = '';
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

  return {
    schedule: scheduleRender,
    scheduleData: scheduleDataRender,
    flush: flushRender,
  };
}
