import {
  buildGroupSkillItems,
  buildMoveOps,
  collectMissingRefs,
  findProjectByPath,
  getMissingSkillNames,
  getRangeNames,
} from '../state.mjs';
import { PALETTE } from '../views/common.mjs';

export function createBatchActions(runtime, workflows) {
  const { ui, render, toast, overlays } = runtime;
  const { schedule: scheduleRender } = render;
  const { show: showToast } = toast;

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
    overlays.push({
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

  async function handleBulkFiltered(actionEl) {
    const groupId = actionEl.dataset.groupId || ui.selectedGlobalGroupId;
    const group = ui.data.globalGroups.find((g) => g.id === groupId);
    if (!group || ui.batchBusy) return;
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
      return;
    }
    const op = {
      op: 'member.bulk',
      scope: 'global',
      groupId,
      ...(mode === 'add' ? { add: items } : { remove: items }),
    };
    await workflows.requestBatchPreview(
      [op],
      `${mode === 'add' ? '加入' : '移出'}「${group.name}」的 ${items.length} 个筛选 Skill`,
      { clearSelection: false },
    );
  }

  async function handleCleanGroupMissing(actionEl) {
    const scope = actionEl.dataset.scope === 'project' ? 'project' : 'global';
    const projectPath = actionEl.dataset.projectPath || '';
    const groupId = actionEl.dataset.groupId;
    const group =
      scope === 'project'
        ? findProjectByPath(ui.data.projects, projectPath)?.exclusiveGroups?.find((g) => g.id === groupId)
        : ui.data.globalGroups.find((g) => g.id === groupId);
    if (!group) return;
    const missing = getMissingSkillNames(group, ui.data.skills);
    if (missing.length === 0) {
      showToast('该分组没有失效引用', 'info');
      return;
    }
    const op = { op: 'member.bulk', scope, groupId: group.id, remove: missing };
    if (scope === 'project') op.projectPath = projectPath;
    await workflows.requestBatchPreview([op], `清理「${group.name}」的 ${missing.length} 个失效引用`, {
      clearSelection: false,
    });
  }

  async function handleCleanAllMissing() {
    const refs = collectMissingRefs(ui.data);
    if (refs.length === 0 || ui.batchBusy) return;
    const byGroup = new Map();
    for (const ref of refs) {
      const key = `${ref.scope}:${ref.projectPath || ''}:${ref.groupId}`;
      if (!byGroup.has(key)) {
        byGroup.set(key, {
          scope: ref.scope,
          projectPath: ref.projectPath || '',
          groupId: ref.groupId,
          names: new Set(),
        });
      }
      byGroup.get(key).names.add(ref.name);
    }
    const ops = [];
    for (const info of byGroup.values()) {
      const op = {
        op: 'member.bulk',
        scope: info.scope,
        groupId: info.groupId,
        remove: Array.from(info.names),
      };
      if (info.scope === 'project') op.projectPath = info.projectPath;
      ops.push(op);
    }
    await workflows.requestBatchPreview(ops, `一键清理全部失效引用（${refs.length} 处引用）`, {
      clearSelection: false,
    });
  }

  return {
    handleShiftSelect,
    handleBatchOpClick,
    handleBatchCreateGroup,
    handleBulkFiltered,
    handleCleanGroupMissing,
    handleCleanAllMissing,
  };
}
