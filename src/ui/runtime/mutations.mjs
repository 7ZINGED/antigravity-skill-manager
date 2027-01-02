import { extractServerState, extractUndoInfo, isRevisionConflict } from '../api.mjs';

export function createMutationController({ ui, api, executor, state, render, toast }) {
  const { isReadonly, getRevision, applyServerState, makeRequestId } = state;
  const { schedule: scheduleRender, scheduleData: scheduleDataRender } = render;
  const { show: showToast, clearTimer: clearToastTimer } = toast;

  const pendingMap = new Map();
  let undoInFlight = false;

  const isPending = (key) => pendingMap.has(key);
  const pendingValue = (key, fallback) => {
    if (!pendingMap.has(key)) return fallback;
    const v = pendingMap.get(key).value;
    return v === undefined ? fallback : v;
  };
  const hasPending = () => pendingMap.size > 0;

  async function reloadStateQuietly() {
    try {
      applyServerState(await api.getState({ refresh: false }));
      return true;
    } catch {
      return false;
    }
  }

  async function runMutation({
    key,
    task,
    desiredValue,
    successMsg = null,
    showUndo = true,
    onSuccess,
    onError,
    silentErrorToast = false,
  }) {
    if (isReadonly()) {
      showToast('当前为只读恢复模式，所有写入已禁用', 'warning');
      return null;
    }
    const pendingId = makeRequestId();
    pendingMap.set(key, { id: pendingId, value: desiredValue });
    const activeFid = document.activeElement?.getAttribute?.('data-fid');
    if (activeFid) ui._restoreFid = activeFid;
    scheduleDataRender();
    try {
      const res = await executor.run(key, () => Promise.resolve().then(task));
      const nextState = extractServerState(res);
      if (nextState) applyServerState(nextState);
      else await reloadStateQuietly();
      if (pendingMap.get(key)?.id === pendingId) pendingMap.delete(key);
      if (typeof onSuccess === 'function') await onSuccess(res);
      scheduleDataRender();
      if (successMsg !== null) {
        const undo = extractUndoInfo(res, ui.data);
        const warnings = Array.isArray(res?.warnings) ? res.warnings : [];
        if (showUndo && undo?.token) {
          showToast(
            warnings.length ? `${successMsg}（${warnings.length} 条警告）` : successMsg,
            warnings.length ? 'warning' : 'success',
            { duration: 6000, undoToken: undo.token },
          );
        } else {
          showToast(successMsg, warnings.length ? 'warning' : 'success', {
            duration: warnings.length ? 5200 : 3200,
          });
        }
      }
      return res;
    } catch (err) {
      if (pendingMap.get(key)?.id === pendingId) pendingMap.delete(key);
      await reloadStateQuietly();
      const rawMsg = err?.serverMessage || err?.message || String(err);
      const detail = isRevisionConflict(err) ? `${rawMsg}（已同步最新版本，请重试）` : rawMsg;
      if (typeof onError === 'function') onError(err, detail);
      if (!silentErrorToast) showToast(`操作失败：${detail}`, 'error', { duration: 5600 });
      scheduleDataRender();
      return null;
    }
  }

  const submitOpsImmediate = (key, ops, label, options = {}) =>
    runMutation({
      key,
      desiredValue: options.desiredValue,
      successMsg: options.successMsg !== undefined ? options.successMsg : label,
      showUndo: options.showUndo !== false,
      onSuccess: options.onSuccess,
      onError: options.onError,
      silentErrorToast: options.silentErrorToast,
      task: () => {
        const args = { requestId: makeRequestId(), dryRun: false, label, ops };
        const rev = getRevision();
        if (typeof rev === 'number') args.expectedRevision = rev;
        return api.applyOps(args);
      },
    });

  async function loadState(refresh = false) {
    if (ui.refreshing) return;
    ui.refreshing = true;
    scheduleRender('header');
    try {
      applyServerState(await api.getState({ refresh }));
      if (refresh) showToast('已重新扫描源目录与项目列表', 'success');
    } catch (err) {
      const msg = err?.serverMessage || err?.message || String(err);
      if (ui.data) showToast(`重新扫描失败：${msg}`, 'error', { duration: 5200 });
      else ui.loadError = `加载失败：${msg}`;
    } finally {
      ui.refreshing = false;
      scheduleDataRender();
    }
  }

  function getActiveUndoToken() {
    return ui.toast?.undoToken || extractUndoInfo(null, ui.data)?.token || ui.data?.undoHistory?.[0]?.token || '';
  }

  async function performUndo({ token: explicitToken = '', allowJump = false } = {}) {
    const token = explicitToken || getActiveUndoToken();
    if (!token || undoInFlight || ui.toast?.busy) return;
    if (isReadonly()) {
      showToast('只读恢复模式下不能执行撤销写入', 'warning');
      return;
    }
    undoInFlight = true;
    if (ui.toast?.undoToken === token) ui.toast.busy = true;
    clearToastTimer();
    scheduleRender('header', 'toast', 'overlay');
    try {
      const res = await executor.run('sm-undo', () => {
        const args = { token };
        if (allowJump) args.allowJump = true;
        const rev = getRevision();
        if (typeof rev === 'number') args.expectedRevision = rev;
        return api.undo(args);
      });
      ui.settingsDraft.dirtyBudget = false;
      ui.settingsDraft.dirtyModelTools = false;
      applyServerState(extractServerState(res) || res);
      ui.toast = null;
      showToast(`已撤销${res?.restoredLabel ? `：${res.restoredLabel}` : ''}`, 'success', { duration: 3600 });
      scheduleDataRender();
    } catch (err) {
      await reloadStateQuietly();
      if (ui.toast?.undoToken === token) ui.toast = null;
      showToast(`撤销失败：${err?.serverMessage || err?.message || err}`, 'error', { duration: 5600 });
      scheduleDataRender();
    } finally {
      undoInFlight = false;
      scheduleRender('header', 'overlay');
    }
  }

  return {
    isPending,
    pendingValue,
    hasPending,
    run: runMutation,
    submitOps: submitOpsImmediate,
    reloadQuietly: reloadStateQuietly,
    loadState,
    getActiveUndoToken,
    performUndo,
    isUndoBusy: () => undoInFlight,
  };
}
