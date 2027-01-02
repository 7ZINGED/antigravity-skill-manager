import { findVisibleByFid, getPersistentSearchInput } from '../dom.mjs';
import {
  VALID_TABS,
  findProjectByPath,
  getPreviewActionFlags,
  isHexColor,
  memberControlKey,
} from '../state.mjs';
import { createBatchActions } from './batch-actions.mjs';

export function createClickHandler(runtime, workflows, modals, settingsActions) {
  let previewActionBusy = false;
  const { ui, dom, api, render, toast, overlays, mutations, undo, preview: previewCtrl } = runtime;
  const { rootEl } = dom;
  const { schedule: scheduleRender, scheduleData: scheduleDataRender } = render;
  const { show: showToast, clear: clearToast } = toast;
  const { push: pushOverlay, removeById: removeOverlayById, closeTop: closeTopOverlay } = overlays;
  const { submitOps: submitOpsImmediate, loadState } = mutations;
  const batch = createBatchActions(runtime, workflows);

  return async function handleClick(event) {
    if (event.shiftKey && !event.isComposing) {
      const hitLabel = event.target?.closest?.('label.sm-skill-hit');
      const cb = hitLabel?.querySelector('input[type="checkbox"][data-action="select-skill"]');
      if (cb && !cb.disabled) {
        event.preventDefault();
        batch.handleShiftSelect(cb.dataset.skill);
        return;
      }
    }

    const actionEl = event.target?.closest?.('[data-action]');
    if (!actionEl || !rootEl.contains(actionEl)) return;
    if (actionEl.disabled || actionEl.getAttribute('aria-disabled') === 'true') return;

    const action = actionEl.dataset.action;
    if (action === 'backdrop-close') {
      if (event.target === actionEl) closeTopOverlay();
      return;
    }
    if (actionEl.matches('input, select, textarea')) return;

    if (actionEl.dataset.closeSheet === '1') {
      overlays.removeWhere((e) => e.type === 'context-menu' || e.type === 'context-picker', { render: false });
      ui._nextReturnFocusEl =
        findVisibleByFid(rootEl, 'context-menu-btn') || findVisibleByFid(rootEl, 'context-current') || null;
    }

    const entry = actionEl.closest('.sm-overlay-layer') ? overlays.fromEvent(event) : null;

    switch (action) {
      case 'refresh':
        await loadState(true);
        break;
      case 'switch-tab':
        if (VALID_TABS.has(actionEl.dataset.tab)) {
          const nextTab = actionEl.dataset.tab;
          settingsActions.confirmLeaveSettings(() => {
            ui.view = 'manage';
            ui.tab = nextTab;
            scheduleRender('header', 'alert', 'tabs', 'main', 'batch');
          });
        }
        break;
      case 'goto-library-filter': {
        const nextFilter = actionEl.dataset.filter || 'ungrouped';
        settingsActions.confirmLeaveSettings(() => {
          ui.view = 'manage';
          ui.tab = 'library';
          ui.libFilter = nextFilter;
          scheduleRender('header', 'alert', 'tabs', 'main', 'batch');
        });
        break;
      }
      case 'open-settings':
        settingsActions.openSettings(actionEl.dataset.section || 'general');
        break;
      case 'close-settings':
        settingsActions.closeSettings();
        break;
      case 'settings-section':
        settingsActions.switchSection(actionEl.dataset.section || 'general');
        break;
      case 'settings-budget-preset': {
        const input = rootEl.querySelector('[data-field="settings-budget-value"]');
        const nextVal = actionEl.dataset.value || '';
        if (nextVal) {
          ui.settingsDraft.tokenBudget = nextVal;
          ui.settingsDraft.dirtyBudget = true;
          if (input) {
            input.value = nextVal;
            input.focus();
          }
          settingsActions.syncBudgetDirtyDom(rootEl);
        }
        break;
      }
      case 'settings-warn-preset': {
        const input = rootEl.querySelector('[data-field="settings-warn-percent"]');
        const nextVal = actionEl.dataset.value || '';
        if (nextVal) {
          ui.settingsDraft.budgetWarnPercent = nextVal;
          ui.settingsDraft.dirtyBudget = true;
          if (input) {
            input.value = nextVal;
            input.focus();
          }
          settingsActions.syncBudgetDirtyDom(rootEl);
        }
        break;
      }
      case 'settings-reset-budget':
        settingsActions.resetBudgetDraft();
        break;
      case 'settings-reset-model-tools':
        settingsActions.resetModelToolsDraft();
        break;
      case 'close-overlay':
        if (entry) removeOverlayById(entry.instanceId);
        else closeTopOverlay();
        break;
      case 'open-context-picker':
        ui.searches.context = '';
        getPersistentSearchInput('context', { value: '' }).value = '';
        pushOverlay({ type: 'context-picker', kind: ui.tab === 'projects' ? 'projects' : 'global' });
        break;
      case 'open-context-menu':
        pushOverlay({ type: 'context-menu', kind: ui.tab === 'projects' ? 'projects' : 'global' });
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
      case 'open-create-global':
        modals.openGroupCreateModal({ scope: 'global' });
        break;
      case 'edit-global':
        modals.openGroupEditModal({ scope: 'global', groupId: actionEl.dataset.groupId || ui.selectedGlobalGroupId });
        break;
      case 'open-duplicate-group':
        modals.openDuplicateModal({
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
        const ids = (ui.data.globalGroups || []).map((g) => g.id);
        const idx = ids.indexOf(groupId);
        const swapIdx = idx + dir;
        if (idx < 0 || swapIdx < 0 || swapIdx >= ids.length) break;
        const nextIds = [...ids];
        [nextIds[idx], nextIds[swapIdx]] = [nextIds[swapIdx], nextIds[idx]];
        await submitOpsImmediate(
          'global-reorder',
          [{ op: 'globalGroup.reorder', groupIds: nextIds }],
          dir < 0 ? '上移全局分组' : '下移全局分组',
          { successMsg: dir < 0 ? '已上移分组' : '已下移分组' },
        );
        break;
      }
      case 'open-delete-global':
        modals.openDeleteGlobalConfirm(actionEl.dataset.groupId || ui.selectedGlobalGroupId);
        break;
      case 'bulk-filtered':
        await batch.handleBulkFiltered(actionEl);
        break;
      case 'clean-group-missing':
        await batch.handleCleanGroupMissing(actionEl);
        break;
      case 'clean-all-missing':
        await batch.handleCleanAllMissing();
        break;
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
          { successMsg: `已移除失效引用「${skill}」`, desiredValue: undefined },
        );
        break;
      }
      case 'preview-skill':
        await workflows.openSkillPreview(actionEl.dataset.skill);
        break;
      case 'close-preview-rail':
        previewCtrl.nextSeq();
        ui.preview = null;
        scheduleRender('main');
        break;
      case 'preview-to-rail':
        if (ui.preview) {
          overlays.removeByType('skill-preview', { render: false });
          scheduleRender('main', 'overlay');
        }
        break;
      case 'open-preview-file': {
        const preview = ui.preview;
        if (previewActionBusy || !getPreviewActionFlags(preview, ui.hostCapabilities).canAct) break;
        previewActionBusy = true;
        try {
          const res = await api.openFileInHost(preview.path);
          if (!res.ok) showToast(res.reason || '当前视图无法在编辑器中打开文件', 'warning', { duration: 4200 });
        } finally {
          previewActionBusy = false;
        }
        break;
      }
      case 'attach-preview-context': {
        const preview = ui.preview;
        if (previewActionBusy || !getPreviewActionFlags(preview, ui.hostCapabilities).canAttach) break;
        const previewName = preview.name;
        previewActionBusy = true;
        try {
          await api.attachSkillToContext(preview);
          showToast(`已将「${previewName}」附到对话上下文`, 'success', { duration: 3200 });
        } catch (err) {
          showToast(`附加失败：${err?.message || err}`, 'error', { duration: 4500 });
        } finally {
          previewActionBusy = false;
        }
        break;
      }
      case 'preview-compiled':
        workflows.openCompiledPreview(
          actionEl.dataset.scope === 'project' ? 'project' : 'global',
          actionEl.dataset.projectPath || ui.selectedProjectPath,
        );
        break;
      case 'reload-compiled-preview':
        if (entry?.type === 'compiled-preview') await workflows.loadCompiledInto(entry);
        break;
      case 'quick-assign':
        pushOverlay({ type: 'quick-assign', skillName: actionEl.dataset.skill || '' });
        break;
      case 'create-group-for-skill':
        if (actionEl.dataset.skill) modals.openGroupCreateModal({ scope: 'global', skillName: actionEl.dataset.skill });
        break;
      case 'open-add-project':
        pushOverlay({ type: 'add-project', path: '', name: '', busy: false });
        break;
      case 'open-create-exclusive': {
        const pPath = actionEl.dataset.projectPath || ui.selectedProjectPath;
        if (pPath) modals.openGroupCreateModal({ scope: 'project', projectPath: pPath });
        break;
      }
      case 'open-edit-exclusive':
        modals.openGroupEditModal({
          scope: 'project',
          projectPath: actionEl.dataset.projectPath || ui.selectedProjectPath,
          groupId: actionEl.dataset.groupId,
        });
        break;
      case 'open-delete-exclusive':
        modals.openDeleteExclusiveConfirm(
          actionEl.dataset.projectPath || ui.selectedProjectPath,
          actionEl.dataset.groupId,
        );
        break;
      case 'open-exclusive-members':
        modals.openExclusiveMembers(
          actionEl.dataset.projectPath || ui.selectedProjectPath,
          actionEl.dataset.groupId,
          actionEl.dataset.filter || 'all',
        );
        break;
      case 'clear-project-config':
        modals.openClearProjectConfigConfirm(actionEl.dataset.projectPath || ui.selectedProjectPath);
        break;
      case 'open-remove-project':
        modals.openRemoveManualProjectModal(actionEl.dataset.projectPath || ui.selectedProjectPath);
        break;
      case 'submit-project-remove':
        await workflows.submitProjectRemoveModal(entry);
        break;
      case 'run-confirm':
        await workflows.runConfirmModal(entry);
        break;
      case 'pick-color':
        if (entry?.type === 'group-form' && isHexColor(actionEl.dataset.color)) {
          entry.color = actionEl.dataset.color;
          entry.customInputValue = actionEl.dataset.color;
          scheduleRender('overlay');
        }
        break;
      case 'auto-classify':
        await workflows.startAutoClassifyPreview();
        break;
      case 'apply-auto-classify':
        await workflows.applyAutoClassify(entry);
        break;
      case 'refresh-auto-classify':
        await workflows.refreshAutoClassify(entry);
        break;
      case 'batch-op':
        await batch.handleBatchOpClick(actionEl.dataset.mode);
        break;
      case 'batch-create-group':
        batch.handleBatchCreateGroup();
        break;
      case 'clear-selection':
        ui.selectedSkillNames = new Set();
        ui.selectionAnchor = null;
        scheduleRender('main', 'batch');
        break;
      case 'toggle-select-visible': {
        const mode = actionEl.dataset.mode;
        const names = (ui.lastLibraryOrder || []).filter((name) => ui.data.skills.some((s) => s.name === name));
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
        await workflows.confirmBatchCommit(entry);
        break;
      case 'repreview-batch':
        await workflows.repreviewBatch(entry);
        break;
      case 'open-cleanup':
        modals.openCleanupModal();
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
        await workflows.submitCleanupLegacy(entry);
        break;
      case 'restore-trash':
        await workflows.restoreTrashItem(entry, actionEl.dataset.id);
        break;
      case 'open-bypass-list':
        pushOverlay({ type: 'bypass-list' });
        break;
      case 'undo-toast':
      case 'undo-latest':
        await undo.perform();
        break;
      case 'undo-snapshot':
        await undo.perform({
          token: actionEl.dataset.token || '',
          allowJump: Number(actionEl.dataset.index) > 0,
        });
        break;
      case 'settings-check-update':
        await settingsActions.checkUpdate();
        break;
      case 'settings-apply-update':
        await settingsActions.applyUpdate();
        break;
      case 'open-rollback-managed':
        await settingsActions.openRollbackManaged();
        break;
      case 'confirm-rollback-managed':
        await settingsActions.confirmRollbackManaged(entry);
        break;
      case 'dismiss-toast':
        clearToast();
        break;
      default:
        break;
    }
  };
}
