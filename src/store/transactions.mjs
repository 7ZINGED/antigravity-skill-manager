import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_REQUEST_CACHE, UNDO_TTL_MS } from './constants.mjs';
import {
  StoreError,
  dedupePreserveOrder,
  deepClone,
  isPlainObject,
  normalizeFsPath,
  readJsonStrict,
  uniqueSorted,
  writeJsonAtomic,
} from './fs-utils.mjs';
import {
  computeAutoClassifyPlan,
  createTransactionContext,
  emptyEffects,
} from './ops-context.mjs';
import { applyOpsOnState } from './ops-engine.mjs';
import {
  configSignature,
  findStateProjectKey,
  isValidStateData,
  presentSetOf,
} from './state-model.mjs';
import { computeUndoAffectedProjectKeys, sanitizeSnapshot } from './undo-manager.mjs';

export function createTransactionRunner({
  paths: { globalSkillsJsonPath, statePath, undoDir },
  deps: { acquireLock, scanner, compiler, stateModel, undoMgr },
  stateAccess: {
    readStateForWriteLocked,
    loadStateReadOnlyNoInit,
    buildResponseFromState,
    setLastState,
  },
}) {
  function commitCompiledState(nextState, ctx, { undoMeta = null } = {}) {
    const sourceCtx = ctx.sourceCtx || scanner.prepareSource(false);
    const { nameSet } = sourceCtx;
    const preGlobal = ctx.compileGlobal
      ? compiler.readExistingObjectStrict(globalSkillsJsonPath, { backup: true }).data
      : undefined;
    const preProjects = new Map();
    for (const rawKey of ctx.compileProjects) {
      const key = findStateProjectKey(nextState, rawKey);
      if (!key) continue;
      const normPath = normalizeFsPath(key);
      let stat = null;
      try {
        stat = fs.statSync(normPath);
      } catch {
        stat = null;
      }
      if (!stat || !stat.isDirectory()) continue;
      const sjPath = path.join(normPath, '.agents', 'skills.json');
      preProjects.set(key, compiler.readExistingObjectStrict(sjPath, { backup: true }).data);
    }
    let undoFilePath = null;
    if (undoMeta) {
      fs.mkdirSync(undoDir, { recursive: true, mode: 0o700 });
      undoFilePath = path.join(undoDir, `${undoMeta.token}.json`);
      writeJsonAtomic(undoFilePath, undoMeta, { mode: 0o600 });
    }
    try {
      if (ctx.compileGlobal) compiler.compileGlobal(nextState, { existingData: preGlobal, nameSet });
      for (const rawKey of ctx.compileProjects) {
        const key = findStateProjectKey(nextState, rawKey);
        if (!key) continue;
        compiler.compileProject(nextState, key, { existingData: preProjects.get(key), nameSet });
      }
      while (ctx.afterCompileActions.length > 0) {
        const action = ctx.afterCompileActions.shift();
        try {
          action();
        } catch (err) {
          throw new StoreError('WRITE_FAILED', `事务收尾失败: ${err?.message || err}`, { retryable: true });
        }
      }
      compiler.finalizeManifest(nextState);
      writeJsonAtomic(statePath, nextState, { mode: 0o600 });
    } catch (err) {
      if (undoFilePath) {
        try {
          fs.unlinkSync(undoFilePath);
        } catch {
          // ignore
        }
      }
      if (err instanceof StoreError) throw err;
      throw new StoreError('WRITE_FAILED', `提交事务失败: ${err?.message || err}`, { retryable: true });
    }
    if (undoMeta) undoMgr.pruneUndoFiles();
    setLastState(nextState);
    return undoMeta ? { token: undoMeta.token, label: undoMeta.label, expiresAt: undoMeta.expiresAt } : null;
  }

  function buildCachedResult(state, cached) {
    const r = isPlainObject(cached?.result) ? cached.result : {};
    return {
      ok: true,
      dryRun: false,
      revision: Number.isInteger(r.revision)
        ? r.revision
        : Number.isInteger(cached?.revision)
          ? cached.revision
          : state.revision,
      noOp: Boolean(r.noOp),
      effects: isPlainObject(r.effects) ? r.effects : emptyEffects(),
      undo: r.undo || null,
      warnings: Array.isArray(r.warnings) ? r.warnings : [],
      state: buildResponseFromState(state),
    };
  }

  function runWriteTransaction({ label = '', requestId, expectedRevision, mutate }) {
    const release = acquireLock();
    try {
      const { state: prevState } = readStateForWriteLocked();
      if (typeof requestId === 'string' && requestId) {
        const cached = (prevState.requestCache || []).find((e) => e.requestId === requestId);
        if (cached) return buildCachedResult(prevState, cached);
      }
      if (expectedRevision !== undefined && expectedRevision !== null) {
        const exp = Number(expectedRevision);
        if (!Number.isFinite(exp) || exp !== prevState.revision) {
          throw new StoreError(
            'REVISION_CONFLICT',
            `版本冲突：期望版本 ${expectedRevision}，当前版本 ${prevState.revision}`,
            { currentRevision: prevState.revision, retryable: true }
          );
        }
      }
      const sourceCtx = scanner.prepareSource(false);
      const nextState = deepClone(prevState);
      const ctx = createTransactionContext(prevState, nextState, sourceCtx);
      mutate(nextState, ctx, prevState);
      const changed = Boolean(ctx.forceChanged) || configSignature(prevState) !== configSignature(nextState);
      if (!changed) {
        return {
          ok: true,
          dryRun: false,
          revision: prevState.revision,
          noOp: true,
          effects: emptyEffects(),
          undo: null,
          warnings: ctx.warnings,
          state: buildResponseFromState(prevState),
        };
      }
      nextState.revision = prevState.revision + 1;
      const effects = ctx.buildEffects();
      const now = new Date();
      const token = crypto.randomBytes(12).toString('hex');
      const expiresAt = new Date(now.getTime() + UNDO_TTL_MS).toISOString();
      const undoLabel = label || ctx.defaultLabel || '修改配置';
      const undoMeta = {
        token,
        label: undoLabel,
        createdAt: now.toISOString(),
        expiresAt,
        baseRevision: prevState.revision,
        resultingRevision: nextState.revision,
        affectedProjects: Array.from(ctx.affectedProjects),
        state: sanitizeSnapshot(prevState),
      };
      const undoInfo = { token, label: undoLabel, expiresAt };
      if (typeof requestId === 'string' && requestId) {
        const cacheEntry = {
          requestId,
          revision: nextState.revision,
          result: { revision: nextState.revision, noOp: false, effects, undo: undoInfo, warnings: ctx.warnings },
        };
        nextState.requestCache = [...(prevState.requestCache || []), cacheEntry].slice(-MAX_REQUEST_CACHE);
      }
      commitCompiledState(nextState, ctx, { undoMeta });
      return {
        ok: true,
        dryRun: false,
        revision: nextState.revision,
        noOp: false,
        effects,
        undo: undoInfo,
        warnings: ctx.warnings,
        state: buildResponseFromState(nextState),
      };
    } finally {
      release();
    }
  }

  function applyOps(args = {}) {
    if (!Array.isArray(args.ops)) throw new StoreError('VALIDATION', 'ops 必须是数组');
    if (args.dryRun) {
      const state = loadStateReadOnlyNoInit();
      if (
        args.expectedRevision !== undefined &&
        args.expectedRevision !== null &&
        Number(args.expectedRevision) !== state.revision
      ) {
        throw new StoreError(
          'REVISION_CONFLICT',
          `版本冲突：期望版本 ${args.expectedRevision}，当前版本 ${state.revision}`,
          { currentRevision: state.revision, retryable: true }
        );
      }
      const sourceCtx = scanner.prepareSource(false);
      const working = deepClone(state);
      const ctx = createTransactionContext(state, working, sourceCtx);
      applyOpsOnState(working, args.ops, ctx);
      const effects = ctx.buildEffects();
      return {
        ok: true,
        dryRun: true,
        baseRevision: state.revision,
        preview: {
          added: effects.added,
          removed: effects.removed,
          tokensDelta: effects.tokensDelta,
          affectedGroups: Array.from(ctx.affectedGroups).sort((a, b) => a.localeCompare(b)),
          affectedProjects: Array.from(ctx.affectedProjects)
            .map((p) => normalizeFsPath(p))
            .sort((a, b) => a.localeCompare(b)),
          warnings: ctx.warnings,
        },
      };
    }
    return runWriteTransaction({
      label: typeof args.label === 'string' ? args.label : '',
      requestId: args.requestId,
      expectedRevision: args.expectedRevision,
      mutate: (state, ctx) => applyOpsOnState(state, args.ops, ctx),
    });
  }

  function undo(args = {}) {
    const release = acquireLock();
    try {
      const res = readJsonStrict(statePath);
      if (res.status === 'missing') throw new StoreError('NOT_FOUND', '当前没有可撤销的操作');
      if (res.status !== 'ok' || !isValidStateData(res.data)) {
        const strict = res.status === 'ok' ? { status: 'corrupt', reason: 'state.json 结构无效' } : res;
        const info = stateModel.makeRecoveryInfo(strict);
        throw new StoreError('STATE_CORRUPT', `state.json 已损坏，无法撤销: ${info.reason}`, {
          backupPath: info.backupPath,
          retryable: false,
        });
      }
      const state = stateModel.normalizeState(res.data);
      setLastState(state);
      const files = undoMgr.listUndoFiles();
      let target = null;
      if (args.token !== undefined && args.token !== null && String(args.token).trim() !== '') {
        const t = String(args.token).trim();
        if (!/^[a-fA-F0-9]{4,128}$/.test(t)) throw new StoreError('NOT_FOUND', '未找到对应的撤销快照');
        target = files.find((f) => f.data.token === t || path.basename(f.filePath) === `${t}.json`) || null;
        if (!target) throw new StoreError('NOT_FOUND', '未找到对应的撤销快照');
      } else {
        target = files.find((f) => f.data.token && f.data.state) || null;
        if (!target) throw new StoreError('NOT_FOUND', '当前没有可撤销的操作');
      }
      const meta = target.data;
      if (!isPlainObject(meta) || !meta.state || !isPlainObject(meta.state)) {
        throw new StoreError('NOT_FOUND', '撤销快照无效');
      }
      const exp = Date.parse(meta.expiresAt || '');
      if (!Number.isFinite(exp) || exp <= Date.now()) {
        try {
          fs.unlinkSync(target.filePath);
        } catch {
          // ignore
        }
        throw new StoreError('UNDO_EXPIRED', '撤销快照已过期', { retryable: false });
      }
      if (args.expectedRevision !== undefined && args.expectedRevision !== null) {
        const expRev = Number(args.expectedRevision);
        if (!Number.isFinite(expRev) || expRev !== state.revision) {
          throw new StoreError(
            'UNDO_CONFLICT',
            `撤销冲突：期望版本 ${args.expectedRevision}，当前版本 ${state.revision}`,
            { currentRevision: state.revision, retryable: true }
          );
        }
      }
      const active = undoMgr.listActiveUndoFiles();
      const targetIdx = active.findIndex((f) => f.filePath === target.filePath);
      const allowJump = Boolean(args.allowJump);
      const stackHeadMatches = active.length > 0 && active[0].data.resultingRevision === state.revision;
      if (!allowJump) {
        if (meta.resultingRevision !== state.revision) {
          throw new StoreError(
            'UNDO_CONFLICT',
            `撤销冲突：快照之后状态已变更（当前版本 ${state.revision}）`,
            { currentRevision: state.revision, retryable: true }
          );
        }
      } else if (!stackHeadMatches || targetIdx < 0) {
        throw new StoreError(
          'UNDO_CONFLICT',
          `撤销冲突：撤销栈已与当前版本失步（当前版本 ${state.revision}）`,
          { currentRevision: state.revision, retryable: true }
        );
      }
      const restored = stateModel.normalizeState(meta.state);
      restored.revision = state.revision + 1;
      restored.requestCache = [];
      const mergedManifest = [];
      const seenManifest = new Set();
      for (const p of [...(restored.managedLayerPaths || []), ...(state.managedLayerPaths || [])]) {
        if (typeof p !== 'string' || !p.trim()) continue;
        const key = compiler.canonicalConfigKey(p);
        if (!key || seenManifest.has(key)) continue;
        seenManifest.add(key);
        mergedManifest.push(p);
      }
      restored.managedLayerPaths = mergedManifest;
      const sourceCtx = scanner.prepareSource(false);
      const ctx = createTransactionContext(state, restored, sourceCtx);
      ctx.compileGlobal = true;
      for (const key of computeUndoAffectedProjectKeys(state, restored)) {
        const rKey = findStateProjectKey(restored, key);
        if (rKey) ctx.markProjectCompile(rKey);
      }
      commitCompiledState(restored, ctx, { undoMeta: null });
      const popped = targetIdx >= 0 ? active.slice(0, targetIdx + 1) : [target];
      for (const entry of popped) {
        try {
          fs.unlinkSync(entry.filePath);
        } catch {
          // ignore
        }
      }
      const nextTop = targetIdx >= 0 ? active[targetIdx + 1] : null;
      if (nextTop) {
        undoMgr.reanchorSnapshotRevision(nextTop, restored.revision);
      }
      const undoHistory = undoMgr.listUndoHistory();
      return {
        ok: true,
        revision: restored.revision,
        restoredLabel: typeof meta.label === 'string' && meta.label ? meta.label : '撤销操作',
        undo: undoHistory[0] || null,
        undoHistory,
        state: buildResponseFromState(restored),
      };
    } finally {
      release();
    }
  }

  function autoClassifyUngrouped(args = {}) {
    if (args?.assignments !== undefined && args?.assignments !== null && !Array.isArray(args.assignments)) {
      throw new StoreError('VALIDATION', 'assignments 必须为数组');
    }
    if (args?.dryRun) {
      const state = loadStateReadOnlyNoInit();
      const sourceCtx = scanner.prepareSource(false);
      const plan = computeAutoClassifyPlan(state, sourceCtx, args.assignments, { forWrite: false });
      return {
        ok: true,
        dryRun: true,
        suggestions: plan.suggestions,
        skippedInvalid: plan.skippedInvalid,
        summary: plan.summary,
      };
    }
    let classifiedOut = 0;
    let skippedOut = 0;
    const res = runWriteTransaction({
      label: '自动归类未分组 Skill',
      mutate: (state, ctx) => {
        const sourceCtx = ctx.sourceCtx;
        const plan = computeAutoClassifyPlan(state, sourceCtx, args?.assignments, { forWrite: true });
        const now = new Date().toISOString();
        let classified = 0;
        const groupBeforePresent = new Map();
        for (const [name, gid] of plan.targetMap.entries()) {
          const grp = plan.groupMap.get(gid);
          if (!grp || grp.skills.includes(name)) continue;
          if (!groupBeforePresent.has(gid)) {
            groupBeforePresent.set(gid, presentSetOf(grp.skills, sourceCtx.nameSet));
          }
          const beforeSkills = grp.skills.slice();
          grp.skills = uniqueSorted([...grp.skills, name]);
          grp.updatedAt = now;
          classified += 1;
          ctx.noteMembershipDiff(beforeSkills, grp.skills);
          ctx.affectedGroups.add(gid);
        }
        classifiedOut = classified;
        skippedOut = Math.max(0, plan.totalUngrouped - classified);
        if (classified === 0) return;
        ctx.compileGlobal = true;
        for (const gid of groupBeforePresent.keys()) {
          for (const [key, cfg] of Object.entries(state.projects || {})) {
            if (dedupePreserveOrder(cfg.enabledGlobalGroupIds).includes(gid)) ctx.markProjectCompile(key);
          }
        }
      },
    });
    return {
      ok: true,
      dryRun: false,
      classifiedCount: res.noOp ? 0 : classifiedOut,
      skippedCount: skippedOut,
      undo: res.undo,
      state: res.state,
    };
  }

  return { runWriteTransaction, applyOps, undo, autoClassifyUngrouped };
}
