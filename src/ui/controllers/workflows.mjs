import { extractServerState, extractUndoInfo } from '../api.mjs';
import { isWideViewport } from '../theme.mjs';
import { pathKey } from '../state.mjs';

export function createWorkflows(runtime) {
  const { ui, api, executor, state, render, toast, overlays, mutations, preview } = runtime;
  const { isReadonly, getRevision, applyServerState, makeRequestId } = state;
  const { schedule: scheduleRender, scheduleData: scheduleDataRender } = render;
  const { show: showToast } = toast;

  async function openSkillPreview(name, { forceModal = false } = {}) {
    if (!name) return;
    const seq = preview.nextSeq();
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
      overlays.removeByType('skill-preview');
    } else if (!overlays.hasType('skill-preview')) {
      overlays.push({ type: 'skill-preview' });
    }
    scheduleRender('main', 'overlay');

    try {
      const res = await api.previewSkill({ name, maxChars: 65536 });
      if (seq !== preview.getSeq() || ui.preview?.name !== name) return;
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
      if (seq !== preview.getSeq() || ui.preview?.name !== name) return;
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
      if (!overlays.find((e) => e.instanceId === entry.instanceId)) return;
      entry.compiled = res || {};
      entry.loading = false;
      entry.error = '';
    } catch (err) {
      if (!overlays.find((e) => e.instanceId === entry.instanceId)) return;
      entry.loading = false;
      entry.error = `编译预览失败：${err?.serverMessage || err?.message || err}`;
    }
    scheduleRender('overlay');
  }

  function openCompiledPreview(scope, projectPath) {
    const isProject = scope === 'project';
    const entry = overlays.push({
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
      overlays.push({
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
        nextAssignments[item.name] = Object.prototype.hasOwnProperty.call(prevAssignments, item.name)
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
      overlays.removeById(entry.instanceId, { render: false });
      scheduleDataRender();
      const count = res?.classifiedCount ?? assignments.length;
      const undo = extractUndoInfo(res, ui.data);
      const msg = `已自动归类 ${count} 个 Skill${res?.skippedCount ? `（跳过 ${res.skippedCount} 个）` : ''}`;
      if (undo?.token) showToast(msg, 'success', { duration: 6000, undoToken: undo.token });
      else showToast(msg, 'success');
    } catch (err) {
      await mutations.reloadQuietly();
      entry.busy = false;
      entry.error = err?.serverMessage || err?.message || String(err);
      showToast(`自动归类提交失败：${entry.error}`, 'error', { duration: 5600 });
      scheduleDataRender();
    }
  }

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
      overlays.push({
        type: 'batch-preview',
        title: `批量预览：${label}`,
        ops,
        label,
        preview: res?.preview || {},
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
        const origin = overlays.find((e) => e.instanceId === options.originInstanceId);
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
    if (!entry || entry.busy) return null;
    entry.busy = true;
    entry.phase = 'commit';
    entry.error = '';
    scheduleRender('overlay');

    const res = await mutations.run({
      key: 'batch-commit',
      successMsg: entry.label,
      onSuccess: () => {
        overlays.removeWhere(
          (e) =>
            e.instanceId === entry.instanceId ||
            (entry.closeOrigin && e.instanceId === entry.originInstanceId),
          { render: false },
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

  async function submitCleanupLegacy(entry) {
    if (!entry || entry.busy || isReadonly()) return;
    const validNames = new Set((ui.data.legacySkills || []).map((x) => x.name));
    const names = Array.from(new Set((entry.selected || []).filter((n) => validNames.has(n))));
    if (names.length === 0) return;
    entry.busy = true;
    entry.report = null;
    scheduleRender('overlay');

    try {
      const res = await executor.run('legacy-cleanup', () => api.cleanupLegacy({ names }));
      const state = extractServerState(res);
      if (state) applyServerState(state);
      else await mutations.reloadQuietly();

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
        showToast(
          `部分清理失败：删除 ${removed.length}、入回收站 ${trashed.length}、失败 ${errors.length} 项`,
          'error',
          { duration: 6500 },
        );
      } else {
        overlays.removeById(entry.instanceId, { render: false });
        scheduleDataRender();
        showToast(
          `旧目录处理完成：直接删除 ${removed.length} 项，移入回收站 ${trashed.length} 项`,
          'success',
          { duration: 5200 },
        );
      }
    } catch (err) {
      await mutations.reloadQuietly();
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
      else await mutations.reloadQuietly();
      entry.restoringId = '';
      entry._cleanupRev = (entry._cleanupRev || 0) + 1;
      scheduleDataRender();
      showToast(`已恢复「${res?.restoredName || '目录'}」`, 'success', { duration: 4200 });
    } catch (err) {
      entry.restoringId = '';
      await mutations.reloadQuietly();
      scheduleDataRender();
      showToast(`恢复失败：${err?.serverMessage || err?.message || err}`, 'error', { duration: 5600 });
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
    if (ok) overlays.removeById(entry.instanceId);
    else scheduleRender('overlay');
  }

  async function submitProjectRemoveModal(entry) {
    if (!entry || entry.busy || isReadonly()) return;
    entry.busy = true;
    entry.error = '';
    scheduleRender('overlay');
    const removeSkillsJson = Boolean(entry.removeSkillsJson);
    await mutations.run({
      key: `compat:remove-project:${pathKey(entry.projectPath)}`,
      successMsg: removeSkillsJson
        ? '已移除手动项目并清除受管理的 skills.json'
        : '已移除手动项目记录（保留磁盘配置与专属 layer）',
      task: () => api.removeProject({ path: entry.projectPath, removeSkillsJson }),
      onSuccess: () => {
        overlays.removeById(entry.instanceId, { render: false });
      },
      onError: (err, msg) => {
        entry.error = msg;
      },
    });
    entry.busy = false;
    scheduleDataRender();
  }

  async function checkPluginUpdate(entry) {
    if (!entry || entry.checking || entry.updating) return;
    entry.checking = true;
    entry.applied = null;
    entry.error = '';
    scheduleRender('overlay');
    try {
      entry.info = await api.checkUpdate();
    } catch (err) {
      entry.error = err?.serverMessage || err?.message || String(err);
    } finally {
      entry.checking = false;
      scheduleRender('overlay');
    }
  }

  function openUpdateModal() {
    const entry = overlays.push({
      type: 'update-plugin',
      checking: false,
      updating: false,
      info: null,
      applied: null,
      error: '',
    });
    void checkPluginUpdate(entry);
  }

  async function applyPluginUpdate(entry, { forceReset = false } = {}) {
    if (!entry || entry.checking || entry.updating) return;
    entry.updating = true;
    entry.error = '';
    scheduleRender('overlay');
    try {
      const res = await api.applyUpdate({ forceReset });
      entry.info = res;
      entry.applied = res;
      showToast(
        res?.updated ? `${res.message}，请重启 Antigravity 或重载插件` : res?.message || '当前已是最新版本',
        res?.updated ? 'success' : 'info',
        { duration: 6000 },
      );
    } catch (err) {
      entry.error = err?.serverMessage || err?.message || String(err);
      showToast(`更新失败：${entry.error}`, 'error', { duration: 5600 });
    } finally {
      entry.updating = false;
      scheduleRender('overlay');
    }
  }

  return {
    openSkillPreview,
    loadCompiledInto,
    openCompiledPreview,
    startAutoClassifyPreview,
    refreshAutoClassify,
    applyAutoClassify,
    requestBatchPreview,
    repreviewBatch,
    confirmBatchCommit,
    submitCleanupLegacy,
    restoreTrashItem,
    runConfirmModal,
    submitProjectRemoveModal,
    openUpdateModal,
    checkPluginUpdate,
    applyPluginUpdate,
  };
}
