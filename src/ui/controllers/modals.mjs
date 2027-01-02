import { getPersistentSearchInput } from '../dom.mjs';
import { isHexColor, pathKey, findProjectByPath } from '../state.mjs';
import { PALETTE } from '../views/common.mjs';

export function createModalOpeners(runtime) {
  const { ui, api, overlays, mutations } = runtime;
  const { push: pushOverlay } = overlays;
  const { run: runMutation, submitOps: submitOpsImmediate } = mutations;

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
    const color = isHexColor(group.color) ? group.color : PALETTE[0];
    pushOverlay({
      type: 'group-form',
      mode: 'edit',
      scope,
      projectPath: scope === 'project' ? projectPath : undefined,
      groupId: group.id,
      title: scope === 'project' ? `编辑专属分组：${group.name}` : `编辑全局分组：${group.name}`,
      name: group.name,
      description: group.description || '',
      color,
      customInputValue: color,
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
        '不会删除源目录中的任何 Skill 文件。此操作支持撤销（24 小时内有效）。',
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
          [{ op: 'group.delete', scope: 'project', projectPath: project.path, groupId: group.id }],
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

  return {
    openGroupCreateModal,
    openGroupEditModal,
    openDuplicateModal,
    openDeleteGlobalConfirm,
    openDeleteExclusiveConfirm,
    openClearProjectConfigConfirm,
    openRemoveManualProjectModal,
    openExclusiveMembers,
    openCleanupModal,
  };
}
