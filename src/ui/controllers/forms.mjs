import { getPersistentSearchInput } from '../dom.mjs';
import {
  isHexColor,
  findProjectByPath,
  globalToggleControlKey,
  projectToggleControlKey,
  memberControlKey,
  gitExcludeControlKey,
} from '../state.mjs';
import { PALETTE } from '../views/common.mjs';

function groupScopeInfo(entry) {
  const scope = entry.scope === 'project' ? 'project' : 'global';
  return { scope, projectPath: scope === 'project' ? entry.projectPath : undefined };
}

function findLayerControl(form, selector) {
  return form?.querySelector?.(selector) || null;
}

export function createFormHandlers(runtime, workflows) {
  const { ui, api, render, toast, overlays, mutations } = runtime;
  const { schedule: scheduleRender, scheduleData: scheduleDataRender } = render;
  const { show: showToast } = toast;
  const { run: runMutation, submitOps: submitOpsImmediate } = mutations;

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
      if (res) overlays.removeById(entry.instanceId);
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
      try {
        await workflows.requestBatchPreview([op], `新建分组「${name}」并加入 ${initialSkills.length} 个 Skill`, {
          originInstanceId: entry.instanceId,
          closeOrigin: true,
          clearSelection: true,
        });
      } finally {
        entry.busy = false;
        scheduleRender('overlay');
      }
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
        overlays.removeById(entry.instanceId, { render: false });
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
          if (projectPath) {
            ui.selectedProjectPath = findProjectByPath(ui.data.projects, projectPath)?.path || projectPath;
          }
          ui.tab = 'projects';
          if (createdId && ui.data.mode !== 'readonly-recovery') {
            overlays.push(
              {
                type: 'exclusive-members',
                _returnFocus: null,
                projectPath: ui.selectedProjectPath,
                groupId: createdId,
                filter: 'all',
              },
              { render: false },
            );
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
    const entry = overlays.fromEvent(event);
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
      await submitOpsImmediate(`group-dup:${scope}:${entry.groupId}`, [op], `复制分组为「${name}」`, {
        successMsg: `已复制为「${name}」`,
        onSuccess: (r) => {
          overlays.removeById(entry.instanceId, { render: false });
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
      await submitOpsImmediate(
        'group-merge:global',
        [{ op: 'group.merge', scope: 'global', sourceGroupId: sourceId, targetGroupId: targetId }],
        '合并全局分组',
        {
          successMsg: '已合并全局分组',
          onSuccess: () => {
            if (ui.selectedGlobalGroupId === sourceId) ui.selectedGlobalGroupId = targetId;
            overlays.removeById(entry.instanceId, { render: false });
          },
          onError: (err, msg) => {
            entry.error = msg;
          },
        },
      );
      entry.busy = false;
      scheduleDataRender();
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
      if (res) overlays.removeById(entry.instanceId);
      else scheduleRender('overlay');
      return;
    }

    if (kind === 'model-tools') {
      const checked = findLayerControl(form, 'input[name="model-tools-vis"]:checked');
      const visibility = checked?.value || entry.visibility || 'off';
      entry.busy = true;
      entry.error = '';
      scheduleRender('overlay');
      const labelMap = { off: '仅面板', readonly: '只读查询', all: '完整读写' };
      const res = await submitOpsImmediate(
        'settings-model-tool-visibility',
        [{ op: 'settings.modelToolVisibility', visibility }],
        `设置 AI 工具可见性为「${labelMap[visibility] || visibility}」`,
        {
          successMsg: `已保存 AI 工具可见性：${labelMap[visibility] || visibility}`,
          onError: (err, msg) => {
            entry.error = msg;
          },
        },
      );
      entry.busy = false;
      if (res) overlays.removeById(entry.instanceId);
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
      await runMutation({
        key: 'compat:add-project',
        successMsg: '已添加项目目录',
        task: () => api.addProject({ path, ...(name ? { name } : {}) }),
        onSuccess: () => {
          ui.tab = 'projects';
          const matched = findProjectByPath(ui.data.projects, path);
          ui.selectedProjectPath = matched ? matched.path : path;
          overlays.removeById(entry.instanceId, { render: false });
        },
        onError: (err, msg) => {
          entry.error = msg;
        },
      });
      entry.busy = false;
      scheduleDataRender();
    }
  }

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
      await runMutation({
        key: `${gitExcludeControlKey(projectPath)}:compat`,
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

  return { handleFormSubmit, handleSwitchChange };
}
