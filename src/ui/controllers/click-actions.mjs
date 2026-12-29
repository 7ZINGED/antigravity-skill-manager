import { findVisibleByFid, getPersistentSearchInput } from '../dom.mjs';
import {
  VALID_TABS,
  buildGroupSkillItems,
  buildMoveOps,
  collectMissingRefs,
  findProjectByPath,
  getMissingSkillNames,
  getPreviewActionFlags,
  getRangeNames,
  getTokenBudget,
  isHexColor,
  memberControlKey,
} from '../state.mjs';
import { PALETTE } from '../views/common.mjs';

export function createClickHandler(runtime, workflows, modals) {
  let previewActionBusy = false;
  const { ui, dom, api, render, toast, overlays, mutations, undo, preview: previewCtrl } = runtime;
  const { rootEl } = dom;
  const { schedule: scheduleRender, scheduleData: scheduleDataRender } = render;
  const { show: showToast, clear: clearToast } = toast;
  const { push: pushOverlay, removeById: removeOverlayById, closeTop: closeTopOverlay } = overlays;
  const { submitOps: submitOpsImmediate, loadState } = mutations;

  function handleShiftSelect(skillName) {
    const ordered = ui.lastLibraryOrder || [];
    const desired = !ui.selectedSkillNames.has(skillName);
    const range = ui.selectionAnchor ? getRangeNames(ordered, ui.selectionAnchor, skillName) : [skillName];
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
    if (mode !== 'add' && mode !== 'remove' && mode !== 'move') return;
    if (!target) {
      showToast('请先新建一个全局分组作为目标', 'warning');
      return;
    }
    if (mode === 'add') {
      await workflows.requestBatchPreview(
        [{ op: 'member.bulk', scope: 'global', groupId: target.id, add: selected }],
        `将 ${selected.length} 个 Skill 加入「${target.name}」`,
      );
    } else if (mode === 'remove') {
      await workflows.requestBatchPreview(
        [{ op: 'member.bulk', scope: 'global', groupId: target.id, remove: selected }],
        `从「${target.name}」移出 ${selected.length} 个 Skill`,
      );
    } else {
      await workflows.requestBatchPreview(
        buildMoveOps(groups, target.id, selected),
        `将 ${selected.length} 个 Skill 移动到「${target.name}」`,
      );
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

  return async function handleClick(event) {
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
          ui.tab = actionEl.dataset.tab;
          scheduleRender('tabs', 'main', 'batch');
        }
        break;
      case 'goto-library-filter':
        ui.tab = 'library';
        ui.libFilter = actionEl.dataset.filter || 'ungrouped';
        scheduleRender('tabs', 'main');
        break;
      case 'open-budget':
        pushOverlay({ type: 'budget-form', tokenBudget: getTokenBudget(ui.data), busy: false });
        break;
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
        await workflows.requestBatchPreview([op], `${mode === 'add' ? '加入' : '移出'}「${group.name}」的 ${items.length} 个筛选 Skill`, {
          clearSelection: false,
        });
        break;
      }
      case 'clean-group-missing': {
        const scope = actionEl.dataset.scope === 'project' ? 'project' : 'global';
        const projectPath = actionEl.dataset.projectPath || '';
        const groupId = actionEl.dataset.groupId;
        const group =
          scope === 'project'
            ? findProjectByPath(ui.data.projects, projectPath)?.exclusiveGroups?.find((g) => g.id === groupId)
            : ui.data.globalGroups.find((g) => g.id === groupId);
        if (!group) break;
        const missing = getMissingSkillNames(group, ui.data.skills);
        if (missing.length === 0) {
          showToast('该分组没有失效引用', 'info');
          break;
        }
        const op = { op: 'member.bulk', scope, groupId: group.id, remove: missing };
        if (scope === 'project') op.projectPath = projectPath;
        await workflows.requestBatchPreview([op], `清理「${group.name}」的 ${missing.length} 个失效引用`, {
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
        for (const info of byGroup.values()) {
          const op = { op: 'member.bulk', scope: info.scope, groupId: info.groupId, remove: Array.from(info.names) };
          if (info.scope === 'project') op.projectPath = info.projectPath;
          ops.push(op);
        }
        await workflows.requestBatchPreview(ops, `一键清理全部失效引用（${refs.length} 处引用）`, {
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
        await undo.perform();
        break;
      case 'dismiss-toast':
        clearToast();
        break;
      default:
        break;
    }
  };
}
