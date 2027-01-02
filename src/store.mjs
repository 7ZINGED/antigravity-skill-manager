import os from 'node:os';
import path from 'node:path';
import { buildInitialSeedState } from './presets.mjs';
import { createCompatApi } from './store/compat-api.mjs';
import { createConfigCompiler } from './store/compiler.mjs';
import { estimateTokens, parseSkillFrontmatter } from './store/frontmatter.mjs';
import {
  StoreError,
  createLockManager,
  decodeFileUriToPath,
  isPlainObject,
  normalizeFsPath,
  pathKey,
  readJsonStrict,
  toAntigravityConfigPath,
  writeJsonAtomic,
} from './store/fs-utils.mjs';
import { isGitExcluded, resolveGitExcludeFile, syncGitExclude } from './store/git-exclude.mjs';
import { createLegacyManager } from './store/legacy-cleanup.mjs';
import { createProjectDiscovery } from './store/project-discovery.mjs';
import { executeManagedRollback, planManagedRollback } from './store/rollback-managed.mjs';
import { createSkillScanner } from './store/scanner.mjs';
import { DEFAULT_MODEL_TOOL_VISIBILITY } from './store/constants.mjs';
import {
  createStateModel,
  findStateProjectKey,
  isValidStateData,
  normalizeModelToolVisibility,
} from './store/state-model.mjs';
import { createTransactionRunner } from './store/transactions.mjs';
import { createUndoManager } from './store/undo-manager.mjs';

export {
  StoreError,
  decodeFileUriToPath,
  estimateTokens,
  isGitExcluded,
  normalizeFsPath,
  parseSkillFrontmatter,
  pathKey,
  resolveGitExcludeFile,
  syncGitExclude,
  toAntigravityConfigPath,
};

export function createSkillManagerStore(options = {}) {
  const homeDir = normalizeFsPath(options.homeDir || process.env.SKILL_MANAGER_HOME_DIR || os.homedir());
  const sourceSkillsDir = normalizeFsPath(
    options.sourceSkillsDir || process.env.SKILL_MANAGER_SOURCE_DIR || path.join(homeDir, '.cc-switch', 'skills')
  );
  const geminiConfigDir = normalizeFsPath(
    options.geminiConfigDir || process.env.SKILL_MANAGER_GEMINI_CONFIG_DIR || path.join(homeDir, '.gemini', 'config')
  );
  const legacySkillsDir = normalizeFsPath(options.legacySkillsDir || path.join(geminiConfigDir, 'skills'));
  const layersDir = normalizeFsPath(options.layersDir || path.join(geminiConfigDir, 'skill-layers'));
  const globalSkillsJsonPath = normalizeFsPath(
    options.globalSkillsJsonPath || path.join(geminiConfigDir, 'skills.json')
  );
  const projectsIndexDir = normalizeFsPath(options.projectsIndexDir || path.join(geminiConfigDir, 'projects'));

  let resolvedDataDir = options.dataDir;
  if (!resolvedDataDir || String(resolvedDataDir).includes('${PLUGIN_DATA}')) {
    resolvedDataDir = path.join(geminiConfigDir, 'skill-manager-data');
  }
  const dataDir = normalizeFsPath(resolvedDataDir);
  const statePath = path.join(dataDir, 'state.json');
  const metaCachePath = path.join(dataDir, 'meta-cache.json');
  const trashDir = path.join(dataDir, 'trash');
  const undoDir = path.join(dataDir, 'undo');
  const lockDir = path.join(dataDir, '.state.lock');
  const sourceConfigPath = toAntigravityConfigPath(sourceSkillsDir, homeDir);
  const modelToolVisibilityEnv = normalizeModelToolVisibility(process.env.SKILL_MANAGER_MODEL_TOOLS, null);
  const envOverrides = {
    homeDir: process.env.SKILL_MANAGER_HOME_DIR?.trim() || null,
    sourceDir: process.env.SKILL_MANAGER_SOURCE_DIR?.trim() || null,
    geminiConfigDir: process.env.SKILL_MANAGER_GEMINI_CONFIG_DIR?.trim() || null,
    modelTools: modelToolVisibilityEnv || null,
    appHtml: process.env.SKILL_MANAGER_APP_HTML?.trim() || null,
  };

  let lastState = null;
  const setLastState = (st) => {
    lastState = st;
  };

  const acquireLock = createLockManager({ dataDir, lockDir });
  const scanner = createSkillScanner({ sourceSkillsDir, legacySkillsDir, dataDir, metaCachePath });
  const compiler = createConfigCompiler({
    homeDir,
    sourceSkillsDir,
    sourceConfigPath,
    layersDir,
    globalSkillsJsonPath,
  });
  const stateModel = createStateModel({
    paths: {
      sourceSkillsDir,
      sourceConfigPath,
      geminiConfigDir,
      legacySkillsDir,
      layersDir,
      globalSkillsJsonPath,
      dataDir,
      statePath,
      undoDir,
      trashDir,
    },
    compiler,
  });
  const discovery = createProjectDiscovery({
    projectsIndexDir,
    inspectExternalSkillsJsonData: compiler.inspectExternalSkillsJsonData,
  });
  const undoMgr = createUndoManager({ undoDir });
  const legacyMgr = createLegacyManager({
    trashDir,
    legacySkillsDir,
    acquireLock,
    prepareSource: scanner.prepareSource,
    loadStateResponseLocked,
  });

  function initializeStateLocked() {
    const sourceCtx = scanner.prepareSource(false);
    const seed = stateModel.normalizeState(buildInitialSeedState(sourceCtx.scan.skills.map((s) => s.name)));
    seed.revision = 1;
    const existingGlobal = compiler.readExistingObjectStrict(globalSkillsJsonPath, { backup: true }).data;
    compiler.compileGlobal(seed, { existingData: existingGlobal, nameSet: sourceCtx.nameSet });
    compiler.finalizeManifest(seed);
    writeJsonAtomic(statePath, seed, { mode: 0o600 });
    lastState = seed;
    return seed;
  }

  function readStateForWriteLocked() {
    const res = readJsonStrict(statePath);
    if (res.status === 'missing') return { initialized: true, state: initializeStateLocked() };
    if (res.status !== 'ok' || !isValidStateData(res.data)) {
      const strict = res.status === 'ok' ? { status: 'corrupt', reason: 'state.json 结构无效' } : res;
      const info = stateModel.makeRecoveryInfo(strict);
      throw new StoreError('STATE_CORRUPT', `state.json 已损坏，已进入只读恢复模式: ${info.reason}`, {
        backupPath: info.backupPath,
        retryable: false,
      });
    }
    const state = stateModel.normalizeState(res.data);
    lastState = state;
    return { initialized: false, state };
  }

  function loadStateReadOnlyNoInit() {
    const res = readJsonStrict(statePath);
    if (res.status === 'missing') {
      const sourceCtx = scanner.prepareSource(false);
      return stateModel.normalizeState(buildInitialSeedState(sourceCtx.scan.skills.map((s) => s.name)));
    }
    if (res.status !== 'ok' || !isValidStateData(res.data)) {
      const reason = res.status === 'ok' ? 'state.json 结构无效' : res.reason || 'state.json 已损坏';
      throw new StoreError('STATE_CORRUPT', `state.json 已损坏，无法执行操作: ${reason}`, {
        backupPath: null,
        retryable: false,
      });
    }
    return stateModel.normalizeState(res.data);
  }

  function buildResponseFromState(state, { refresh = false, mode = 'ready', recovery = null } = {}) {
    const sourceCtx = scanner.prepareSource(refresh);
    const legacySkills = scanner.scanLegacySkills(sourceCtx.nameSet);
    const trashItems = legacyMgr.listTrashItems({ cleanup: mode === 'ready' });
    const extGlobal = compiler.inspectExternalSkillsJson(globalSkillsJsonPath, state.managedLayerPaths, 'global');
    const discoveredProjects = discovery.discoverProjects(state);
    const undoHistory = mode === 'ready' ? undoMgr.listUndoHistory() : [];
    const undoAvailable = undoHistory[0] || null;
    return stateModel.assembleStateResponse({
      state,
      mode,
      recovery,
      sourceCtx,
      legacySkills,
      trashItems,
      extGlobal,
      discoveredProjects,
      undoAvailable,
      undoHistory,
      modelToolVisibilityEnv,
      envOverrides,
    });
  }

  async function buildResponseFromStateAsync(state, { refresh = false, mode = 'ready', recovery = null } = {}) {
    const [sourceCtx, discoveredResult] = await Promise.all([
      scanner.prepareSourceAsync(refresh),
      discovery.discoverProjectsAsync(state, state.managedLayerPaths),
    ]);
    const legacySkills = scanner.scanLegacySkills(sourceCtx.nameSet);
    const trashItems = legacyMgr.listTrashItems({ cleanup: mode === 'ready' });
    const extGlobal = compiler.inspectExternalSkillsJson(globalSkillsJsonPath, state.managedLayerPaths, 'global');
    const undoHistory = mode === 'ready' ? undoMgr.listUndoHistory() : [];
    const undoAvailable = undoHistory[0] || null;
    return stateModel.assembleStateResponse({
      state,
      mode,
      recovery,
      sourceCtx,
      legacySkills,
      trashItems,
      extGlobal,
      discoveredProjects: discoveredResult.projects,
      projectExternalsMap: discoveredResult.projectExternalsMap,
      undoAvailable,
      undoHistory,
      modelToolVisibilityEnv,
      envOverrides,
    });
  }

  function resolveReadOutcome(res) {
    if (res.status === 'ok' && isValidStateData(res.data)) {
      const st = stateModel.normalizeState(res.data);
      lastState = st;
      return { state: st, mode: 'ready', recovery: null };
    }
    const strict = res.status === 'ok' ? { status: 'corrupt', reason: 'state.json 结构无效' } : res;
    const info = stateModel.makeRecoveryInfo(strict);
    return { state: stateModel.fallbackState(), mode: 'readonly-recovery', recovery: info };
  }

  function readStateWithInitLocked(builder, refresh) {
    let res = readJsonStrict(statePath);
    if (res.status === 'missing') {
      const release = acquireLock();
      try {
        res = readJsonStrict(statePath);
        if (res.status === 'missing') return builder(initializeStateLocked(), { refresh });
        const outcome = resolveReadOutcome(res);
        return builder(outcome.state, { refresh, mode: outcome.mode, recovery: outcome.recovery });
      } finally {
        release();
      }
    }
    const outcome = resolveReadOutcome(res);
    return builder(outcome.state, { refresh, mode: outcome.mode, recovery: outcome.recovery });
  }

  function loadStateResponseLocked() {
    const res = readJsonStrict(statePath);
    if (res.status === 'missing') return buildResponseFromState(initializeStateLocked());
    const outcome = resolveReadOutcome(res);
    return buildResponseFromState(outcome.state, { mode: outcome.mode, recovery: outcome.recovery });
  }

  const tx = createTransactionRunner({
    paths: { globalSkillsJsonPath, statePath, undoDir },
    deps: { acquireLock, scanner, compiler, stateModel, undoMgr },
    stateAccess: {
      readStateForWriteLocked,
      loadStateReadOnlyNoInit,
      buildResponseFromState,
      setLastState,
    },
  });

  const compat = createCompatApi({ runWriteTransaction: tx.runWriteTransaction, compiler });

  function getModelToolVisibility() {
    if (modelToolVisibilityEnv) return modelToolVisibilityEnv;
    const res = readJsonStrict(statePath);
    if (res.status === 'ok' && isPlainObject(res.data)) {
      return normalizeModelToolVisibility(res.data.modelToolVisibility, DEFAULT_MODEL_TOOL_VISIBILITY);
    }
    return DEFAULT_MODEL_TOOL_VISIBILITY;
  }

  return {
    getState: (args = {}) => readStateWithInitLocked(buildResponseFromState, Boolean(args?.refresh)),
    getStateAsync: (args = {}) => readStateWithInitLocked(buildResponseFromStateAsync, Boolean(args?.refresh)),
    getModelToolVisibility,
    async warmup() {
      try {
        await scanner.scanSourceSkillsAsync({ refresh: false });
      } catch {
        // Warm-up is best-effort and strictly read-only on state.json.
      }
    },
    applyOps: tx.applyOps,
    undo: tx.undo,
    autoClassifyUngrouped: tx.autoClassifyUngrouped,
    cleanupLegacySkills: (args = {}) => legacyMgr.cleanupLegacySkills(args),
    restoreLegacyTrash: (args = {}) => legacyMgr.restoreLegacyTrash(args),
    previewCompiledConfig: (args = {}) =>
      compiler.previewCompiledConfig(args, { loadStateReadOnlyNoInit, prepareSource: scanner.prepareSource }),
    previewSkill: (args = {}) => scanner.previewSkill(args),
    rollbackManagedFiles({ dryRun = true } = {}) {
      const rollbackPaths = {
        homeDir,
        sourceSkillsDir,
        layersDir,
        globalSkillsJsonPath,
      };
      if (dryRun !== false) {
        const state = loadStateReadOnlyNoInit();
        const discoveredProjects = discovery.discoverProjects(state);
        return planManagedRollback({ state, paths: rollbackPaths, compiler, discoveredProjects });
      }
      const release = acquireLock();
      try {
        const { state } = readStateForWriteLocked();
        const discoveredProjects = discovery.discoverProjects(state);
        const execRes = executeManagedRollback({
          state,
          paths: rollbackPaths,
          compiler,
          discoveredProjects,
        });
        state.globalEnabledGroupIds = [];
        for (const cfg of Object.values(state.projects || {})) {
          if (!cfg || typeof cfg !== 'object') continue;
          cfg.enabledGlobalGroupIds = [];
          for (const eg of cfg.exclusiveGroups || []) {
            eg.enabled = false;
          }
        }
        state.managedLayerPaths = [];
        state.revision = (Number.isInteger(state.revision) ? state.revision : 1) + 1;
        writeJsonAtomic(statePath, state, { mode: 0o600 });
        lastState = state;
        return {
          ...execRes,
          revision: state.revision,
          state: buildResponseFromState(state),
        };
      } finally {
        release();
      }
    },
    ...compat,
    _internal: {
      loadOrInitState: () => {
        const release = acquireLock();
        try {
          return readStateForWriteLocked().state;
        } finally {
          release();
        }
      },
      compileGlobal: (state, opts = {}) => {
        const sourceCtx = scanner.prepareSource(false);
        const existing = compiler.readExistingObjectStrict(globalSkillsJsonPath, { backup: true }).data;
        compiler.compileGlobal(state, { existingData: opts.existingData ?? existing, nameSet: sourceCtx.nameSet });
      },
      compileProject: (state, key, opts = {}) => {
        const sourceCtx = scanner.prepareSource(false);
        const resolvedKey = findStateProjectKey(state, key) || key;
        let existingData = opts.existingData;
        if (existingData === undefined) {
          const cfg = state.projects?.[resolvedKey];
          if (cfg) {
            const sjPath = path.join(normalizeFsPath(resolvedKey), '.agents', 'skills.json');
            try {
              existingData = compiler.readExistingObjectStrict(sjPath, { backup: false }).data;
            } catch {
              existingData = {};
            }
          } else {
            existingData = {};
          }
        }
        compiler.compileProject(state, resolvedKey, { existingData, nameSet: sourceCtx.nameSet });
      },
      getLastState: () => lastState,
      isManagedLayerPath: (entryPath, manifest) => compiler.isManagedLayerPath(entryPath, manifest),
      sourceSkillsDir,
      legacySkillsDir,
      layersDir,
      globalSkillsJsonPath,
      dataDir,
      statePath,
      trashDir,
      undoDir,
    },
  };
}
