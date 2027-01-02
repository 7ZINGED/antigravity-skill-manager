import { trapTabKey } from '../dom.mjs';
import { TABS, isHexColor } from '../state.mjs';

export function bindAppEvents(runtime, { handleFormSubmit, handleSwitchChange, handleClick, settingsActions }) {
  const { ui, dom, state, overlays, render, undo, preview } = runtime;
  const { mounts, rootEl, ime } = dom;
  const { schedule: scheduleRender } = render;

  const searchTimers = new Map();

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
    if (field === 'settings-budget-value') {
      ui.settingsDraft.tokenBudget = el.value;
      ui.settingsDraft.dirtyBudget = true;
      settingsActions.syncBudgetDirtyDom(rootEl);
      return;
    }
    if (field === 'settings-warn-percent') {
      ui.settingsDraft.budgetWarnPercent = el.value;
      ui.settingsDraft.dirtyBudget = true;
      settingsActions.syncBudgetDirtyDom(rootEl);
      return;
    }
    const entry = overlays.fromEvent(event);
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
    if (!el) return;
    if (el.name === 'settings-model-tools-vis') {
      ui.settingsDraft.modelToolVisibility = el.value;
      ui.settingsDraft.dirtyModelTools = true;
      scheduleRender('main');
      return;
    }
    if (!el.dataset?.action) return;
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
      action === 'toggle-default-project-git-exclude' ||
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
      const entry = overlays.fromEvent(event);
      if (entry?.type === 'auto-classify') {
        entry.assignments[el.dataset.skill] = el.value || '';
        scheduleRender('overlay');
      }
      return;
    }

    if (action === 'toggle-cleanup-item') {
      const entry = overlays.fromEvent(event);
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
      const entry = overlays.fromEvent(event);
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
        const entry = overlays.find((e) => e.type === 'cleanup-legacy');
        if (entry) entry.openTrash = details.open;
      }
    },
    true,
  );

  rootEl.addEventListener('click', (event) => {
    void handleClick(event);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (event.isComposing || event.keyCode === 229) return;
      if (ui.overlays.length > 0) {
        event.preventDefault();
        overlays.closeTop();
        return;
      }
      if (ui.preview) {
        event.preventDefault();
        ui.preview = null;
        preview.nextSeq();
        scheduleRender('main');
        return;
      }
      if (ui.view === 'settings') {
        event.preventDefault();
        settingsActions.closeSettings();
      }
      return;
    }

    if (event.key === 'Tab' && ui.overlays.length > 0) {
      const layers = mounts.overlay.querySelectorAll('.sm-overlay-layer');
      const topLayer = layers[layers.length - 1];
      if (topLayer) {
        trapTabKey(topLayer.querySelector('[role="dialog"]') || topLayer, event);
      }
      return;
    }

    if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && event.target?.getAttribute?.('role') === 'tab') {
      event.preventDefault();
      const idx = TABS.indexOf(ui.tab);
      const nextIdx = event.key === 'ArrowRight' ? (idx + 1) % TABS.length : (idx - 1 + TABS.length) % TABS.length;
      ui.tab = TABS[nextIdx];
      ui._focusTabId = ui.tab;
      scheduleRender('tabs', 'main');
      return;
    }

    const target = event.target;
    const tag = target?.tagName || '';
    const isEditable =
      tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target?.isContentEditable);
    if (event.isComposing || event.keyCode === 229 || isEditable || ui.overlays.length > 0) return;

    if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (ui.view === 'settings') return;
      const scope = ui.tab === 'library' ? 'library' : ui.tab === 'global' ? 'group' : '';
      const input = scope
        ? mounts.main.querySelector(`[data-role="search"][data-search-scope="${scope}"]`)
        : null;
      if (input) {
        event.preventDefault();
        input.focus();
        input.select?.();
      }
      return;
    }

    if (
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === 'z'
    ) {
      const token = undo.getActiveToken();
      if (token && !state.isReadonly()) {
        event.preventDefault();
        void undo.perform();
      }
    }
  });
}
