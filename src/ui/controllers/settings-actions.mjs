import {
  MAX_BUDGET_WARN_PERCENT,
  MIN_BUDGET_WARN_PERCENT,
  VALID_SETTINGS_SECTIONS,
  getBudgetWarnPercent,
  getSettingsDirtyFlags,
  getTokenBudget,
  isSettingsDraftDirty,
  syncSettingsDraft,
} from '../state.mjs';

const VISIBILITY_LABELS = {
  off: '仅面板',
  readonly: '只读查询',
  all: '完整读写',
};

export function createSettingsActions(runtime) {
  const { ui, api, render, toast, overlays, mutations, state } = runtime;
  const { isReadonly } = state;
  const { schedule: scheduleRender, scheduleData: scheduleDataRender } = render;
  const { show: showToast } = toast;
  const { submitOps } = mutations;

  function resetAllDrafts() {
    ui.settingsErrors = {};
    if (ui.settingsDraft) {
      ui.settingsDraft.dirtyBudget = false;
      ui.settingsDraft.dirtyModelTools = false;
      syncSettingsDraft(ui.settingsDraft, ui.data, true);
    }
  }

  function resetBudgetDraft() {
    ui.settingsErrors.budget = '';
    if (ui.settingsDraft && ui.data) {
      ui.settingsDraft.tokenBudget = String(getTokenBudget(ui.data));
      ui.settingsDraft.budgetWarnPercent = String(getBudgetWarnPercent(ui.data));
      ui.settingsDraft.dirtyBudget = false;
    }
    scheduleRender('main');
  }

  function resetModelToolsDraft() {
    ui.settingsErrors.modelTools = '';
    if (ui.settingsDraft && ui.data) {
      ui.settingsDraft.modelToolVisibility = ui.data.modelToolVisibility || 'off';
      ui.settingsDraft.dirtyModelTools = false;
    }
    scheduleRender('main');
  }

  function syncBudgetDirtyDom(rootEl) {
    if (!rootEl) return;
    const dirty = !isReadonly() && getSettingsDirtyFlags(ui.settingsDraft, ui.data).budget;
    const badge = rootEl.querySelector?.('[data-region="settings-budget-dirty"]');
    const resetBtn = rootEl.querySelector?.('[data-action="settings-reset-budget"]');
    if (badge) badge.hidden = !dirty;
    if (resetBtn) resetBtn.hidden = !dirty;
  }

  function guardNavigation(proceed) {
    if (typeof proceed !== 'function') return;
    if (!isSettingsDraftDirty(ui)) {
      proceed();
      return;
    }
    overlays.push({
      type: 'confirm',
      title: '放弃未保存的设置修改？',
      lines: ['当前设置页有尚未保存的修改。离开或切换后这些草稿将被还原。'],
      confirmLabel: '放弃并继续',
      danger: true,
      busy: false,
      onConfirm: () => {
        resetAllDrafts();
        proceed();
        return true;
      },
    });
  }

  function openSettings(section = 'general') {
    ui.view = 'settings';
    ui.settingsSection = VALID_SETTINGS_SECTIONS.has(section) ? section : 'general';
    ui.settingsErrors = {};
    syncSettingsDraft(ui.settingsDraft, ui.data, true);
    scheduleDataRender();
  }

  function closeSettings() {
    guardNavigation(() => {
      ui.view = 'manage';
      resetAllDrafts();
      scheduleDataRender();
    });
  }

  function switchSection(section) {
    if (!VALID_SETTINGS_SECTIONS.has(section) || section === ui.settingsSection) return;
    guardNavigation(() => {
      ui.settingsSection = section;
      scheduleRender('main');
    });
  }

  function confirmLeaveSettings(proceed) {
    guardNavigation(() => {
      resetAllDrafts();
      proceed();
    });
  }

  async function handleBudgetSubmit(form) {
    if (ui.settingsBusy.budget) return;
    const budgetInput = form?.querySelector?.('[data-field="settings-budget-value"]');
    const warnInput = form?.querySelector?.('[data-field="settings-warn-percent"]');
    const rawBudgetStr = budgetInput ? budgetInput.value : ui.settingsDraft.tokenBudget;
    const rawWarnStr = warnInput ? warnInput.value : ui.settingsDraft.budgetWarnPercent;
    ui.settingsDraft.tokenBudget = String(rawBudgetStr ?? '');
    ui.settingsDraft.budgetWarnPercent = String(rawWarnStr ?? '');

    const rawBudget = Number(rawBudgetStr);
    if (!Number.isFinite(rawBudget) || rawBudget < 100 || rawBudget > 10000000) {
      ui.settingsErrors.budget = 'Token 预算需为 100 到 10,000,000 之间的数字';
      scheduleRender('main');
      return;
    }
    const tokenBudget = Math.round(rawBudget);

    const rawWarn = Number(rawWarnStr);
    if (
      !Number.isFinite(rawWarn) ||
      !Number.isInteger(rawWarn) ||
      rawWarn < MIN_BUDGET_WARN_PERCENT ||
      rawWarn > MAX_BUDGET_WARN_PERCENT
    ) {
      ui.settingsErrors.budget = `预警阈值需为 ${MIN_BUDGET_WARN_PERCENT} 到 ${MAX_BUDGET_WARN_PERCENT} 之间的整数百分比`;
      scheduleRender('main');
      return;
    }
    const budgetWarnPercent = rawWarn;

    const ops = [];
    if (tokenBudget !== getTokenBudget(ui.data)) {
      ops.push({ op: 'settings.tokenBudget', tokenBudget });
    }
    if (budgetWarnPercent !== getBudgetWarnPercent(ui.data)) {
      ops.push({ op: 'settings.budgetWarnPercent', budgetWarnPercent });
    }
    if (ops.length === 0) {
      ui.settingsErrors.budget = '';
      ui.settingsDraft.dirtyBudget = false;
      showToast('预算与预警阈值未变化', 'info', { duration: 2400 });
      scheduleRender('main');
      return;
    }

    const label =
      ops.length === 2
        ? `更新预算为 ${tokenBudget.toLocaleString('en-US')}（预警 ${budgetWarnPercent}%）`
        : ops[0].op === 'settings.tokenBudget'
          ? `设置 Token 预算为 ${tokenBudget.toLocaleString('en-US')}`
          : `设置预算预警阈值为 ${budgetWarnPercent}%`;

    ui.settingsBusy.budget = true;
    ui.settingsErrors.budget = '';
    scheduleRender('main');
    const res = await submitOps('settings-budget', ops, label, {
      successMsg: label,
      onSuccess: () => {
        ui.settingsDraft.dirtyBudget = false;
        ui.settingsErrors.budget = '';
      },
      onError: (_err, msg) => {
        ui.settingsErrors.budget = msg;
      },
    });
    ui.settingsBusy.budget = false;
    if (res) syncSettingsDraft(ui.settingsDraft, ui.data, true);
    scheduleDataRender();
  }

  async function handleModelToolsSubmit(form) {
    if (ui.settingsBusy.modelTools) return;
    const checked = form?.querySelector?.('input[name="settings-model-tools-vis"]:checked');
    const visibility = checked?.value || ui.settingsDraft.modelToolVisibility || 'off';
    ui.settingsDraft.modelToolVisibility = visibility;

    ui.settingsBusy.modelTools = true;
    ui.settingsErrors.modelTools = '';
    scheduleRender('main');
    const visName = VISIBILITY_LABELS[visibility] || visibility;
    const res = await submitOps(
      'settings-model-tool-visibility',
      [{ op: 'settings.modelToolVisibility', visibility }],
      `设置 AI 工具可见性为「${visName}」`,
      {
        successMsg: `已保存 AI 工具可见性：${visName}`,
        onSuccess: () => {
          ui.settingsDraft.dirtyModelTools = false;
          ui.settingsErrors.modelTools = '';
        },
        onError: (_err, msg) => {
          ui.settingsErrors.modelTools = msg;
        },
      },
    );
    ui.settingsBusy.modelTools = false;
    if (res) syncSettingsDraft(ui.settingsDraft, ui.data, true);
    scheduleDataRender();
  }

  async function handleSettingsFormSubmit(form) {
    const kind = form?.getAttribute?.('data-form');
    if (kind === 'settings-budget') await handleBudgetSubmit(form);
    else if (kind === 'settings-model-tools') await handleModelToolsSubmit(form);
  }

  async function handleToggleDefaultGitExclude(el) {
    const enabled = Boolean(el.checked);
    const label = enabled ? '开启新项目默认 Git 排除' : '关闭新项目默认 Git 排除';
    await submitOps(
      'settings-default-git-exclude',
      [{ op: 'settings.defaultProjectGitExclude', enabled }],
      label,
      { desiredValue: enabled, successMsg: label },
    );
  }

  async function checkUpdate() {
    const upd = ui.settingsUpdate;
    if (isReadonly() || upd.checking || upd.updating) return;
    upd.checking = true;
    upd.applied = null;
    upd.error = '';
    scheduleRender('main');
    try {
      upd.info = await api.checkUpdate();
    } catch (err) {
      upd.error = err?.serverMessage || err?.message || String(err);
    } finally {
      upd.checking = false;
      scheduleRender('main');
    }
  }

  async function runApplyUpdate() {
    const upd = ui.settingsUpdate;
    if (isReadonly() || upd.checking || upd.updating) return false;
    upd.updating = true;
    upd.error = '';
    scheduleRender('main');
    try {
      const res = await api.applyUpdate();
      upd.info = res;
      upd.applied = res;
      showToast(
        res?.updated ? `${res.message}，请重启 Antigravity 或重载插件` : res?.message || '当前已是最新版本',
        res?.updated ? 'success' : 'info',
        { duration: 6000 },
      );
      return true;
    } catch (err) {
      upd.error = err?.serverMessage || err?.message || String(err);
      showToast(`更新失败：${upd.error}`, 'error', { duration: 5600 });
      return false;
    } finally {
      upd.updating = false;
      scheduleRender('main');
    }
  }

  async function applyUpdate() {
    if (isReadonly() || ui.settingsUpdate.checking || ui.settingsUpdate.updating) return;
    await runApplyUpdate();
  }

  async function openRollbackManaged() {
    if (isReadonly()) {
      showToast('只读恢复模式下不能执行回滚操作', 'warning');
      return;
    }
    const entry = overlays.push({
      type: 'rollback-managed',
      loading: true,
      busy: false,
      preview: null,
      doneResult: null,
      error: '',
      _shellRev: 0,
    });
    try {
      const res = await api.rollbackManagedFiles({ dryRun: true });
      if (!overlays.find((e) => e.instanceId === entry.instanceId)) return;
      entry.preview = res || null;
      entry.loading = false;
      entry._shellRev = (entry._shellRev || 0) + 1;
    } catch (err) {
      if (!overlays.find((e) => e.instanceId === entry.instanceId)) return;
      entry.loading = false;
      entry.error = err?.serverMessage || err?.message || String(err);
      entry._shellRev = (entry._shellRev || 0) + 1;
    }
    scheduleRender('overlay');
  }

  async function confirmRollbackManaged(entry) {
    if (!entry || entry.busy || entry.loading || entry.doneResult || isReadonly()) return;
    entry.busy = true;
    entry.error = '';
    entry._shellRev = (entry._shellRev || 0) + 1;
    scheduleRender('overlay');
    try {
      const res = await api.rollbackManagedFiles({ dryRun: false });
      if (res?.state) runtime.state.applyServerState(res.state);
      entry.busy = false;
      entry.doneResult = res || { ok: true, summary: {} };
      entry._shellRev = (entry._shellRev || 0) + 1;
      showToast('已无损回滚全部托管文件，现在可安全卸载插件', 'success', { duration: 5600 });
      scheduleDataRender();
    } catch (err) {
      entry.busy = false;
      entry.error = err?.serverMessage || err?.message || String(err);
      entry._shellRev = (entry._shellRev || 0) + 1;
      showToast(`回滚失败：${entry.error}`, 'error', { duration: 5600 });
      scheduleRender('overlay');
    }
  }

  return {
    openSettings,
    closeSettings,
    switchSection,
    confirmLeaveSettings,
    resetBudgetDraft,
    resetModelToolsDraft,
    syncBudgetDirtyDom,
    handleSettingsFormSubmit,
    handleToggleDefaultGitExclude,
    checkUpdate,
    applyUpdate,
    openRollbackManaged,
    confirmRollbackManaged,
  };
}
