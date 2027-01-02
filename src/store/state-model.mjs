import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_BUDGET_WARN_PERCENT,
  DEFAULT_MODEL_TOOL_VISIBILITY,
  DEFAULT_PROJECT_GIT_EXCLUDE,
  DEFAULT_TOKEN_BUDGET,
  EMPTY_EXTERNAL_INFO,
  HEX_COLOR_RE,
  ID_RE,
  MAX_BUDGET_WARN_PERCENT,
  MAX_REQUEST_CACHE,
  MIN_BUDGET_WARN_PERCENT,
} from './constants.mjs';

export function normalizeBudgetWarnPercent(raw, fallback = DEFAULT_BUDGET_WARN_PERCENT) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const rounded = Math.round(raw);
    if (rounded >= MIN_BUDGET_WARN_PERCENT && rounded <= MAX_BUDGET_WARN_PERCENT) return rounded;
  }
  return fallback;
}

export function normalizeModelToolVisibility(raw, fallback = DEFAULT_MODEL_TOOL_VISIBILITY) {
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim().toLowerCase();
  if (!v) return fallback;
  if (v === 'off' || v === '0' || v === 'false' || v === 'none') return 'off';
  if (v === 'readonly' || v === 'read' || v === 'ro') return 'readonly';
  if (v === 'all' || v === '1' || v === 'true' || v === 'full' || v === 'on') return 'all';
  return fallback;
}
import {
  backupCorruptFile,
  dedupePreserveOrder,
  generateUniqueGroupId,
  isPlainObject,
  normalizeFsPath,
  pathKey,
  pickDefaultColor,
  uniqueSorted,
} from './fs-utils.mjs';

import { assembleStateResponse as assembleStateResponseImpl } from './state-assembler.mjs';

export function findStateProjectKey(state, inputPath) {
  const targetKey = pathKey(inputPath);
  if (!targetKey) return null;
  for (const key of Object.keys(state.projects || {})) {
    if (pathKey(key) === targetKey) return key;
  }
  return null;
}

export function isValidStateData(data) {
  if (!isPlainObject(data)) return false;
  if (!Array.isArray(data.globalGroups)) return false;
  if (data.projects !== undefined && !isPlainObject(data.projects)) return false;
  return true;
}

export function configSignature(state) {
  return JSON.stringify({
    tokenBudget: state.tokenBudget,
    budgetWarnPercent: state.budgetWarnPercent ?? DEFAULT_BUDGET_WARN_PERCENT,
    defaultProjectGitExclude: state.defaultProjectGitExclude !== false,
    modelToolVisibility: state.modelToolVisibility || DEFAULT_MODEL_TOOL_VISIBILITY,
    globalGroups: state.globalGroups,
    globalEnabledGroupIds: state.globalEnabledGroupIds,
    projects: state.projects,
  });
}

export function computeTokenSum(skillNames, tokenMap) {
  let total = 0;
  for (const name of skillNames) {
    total += tokenMap.get(name)?.tokens ?? tokenMap.get(name) ?? 0;
  }
  return total;
}

export function presentSetOf(skills, nameSet) {
  return new Set((skills || []).filter((s) => nameSet.has(s)));
}

export function globalEnabledSkillSetOf(state, nameSet) {
  const set = new Set();
  const enabledIdSet = new Set(state.globalEnabledGroupIds || []);
  for (const grp of state.globalGroups || []) {
    if (!enabledIdSet.has(grp.id)) continue;
    for (const s of grp.skills || []) {
      if (nameSet.has(s)) set.add(s);
    }
  }
  return set;
}

export function projectMergedSkillSetOf(state, cfg, nameSet) {
  const set = globalEnabledSkillSetOf(state, nameSet);
  if (!cfg) return set;
  const globalMap = new Map((state.globalGroups || []).map((g) => [g.id, g]));
  for (const gid of dedupePreserveOrder(cfg.enabledGlobalGroupIds)) {
    const grp = globalMap.get(gid);
    if (!grp) continue;
    for (const s of grp.skills || []) {
      if (nameSet.has(s)) set.add(s);
    }
  }
  for (const eg of cfg.exclusiveGroups || []) {
    if (eg.enabled === false) continue;
    for (const s of eg.skills || []) {
      if (nameSet.has(s)) set.add(s);
    }
  }
  return set;
}

export function createStateModel({ paths, compiler }) {
  const recoveryCache = new Map();

  function normalizeState(raw) {
    const now = new Date().toISOString();
    const state = {
      version: 1,
      seeded: Boolean(raw?.seeded ?? true),
      revision: Number.isInteger(raw?.revision) && raw.revision >= 1 ? raw.revision : 1,
      tokenBudget:
        typeof raw?.tokenBudget === 'number' && Number.isFinite(raw.tokenBudget) && raw.tokenBudget > 0
          ? Math.floor(raw.tokenBudget)
          : DEFAULT_TOKEN_BUDGET,
      budgetWarnPercent: normalizeBudgetWarnPercent(
        raw?.budgetWarnPercent,
        DEFAULT_BUDGET_WARN_PERCENT
      ),
      defaultProjectGitExclude:
        typeof raw?.defaultProjectGitExclude === 'boolean'
          ? raw.defaultProjectGitExclude
          : DEFAULT_PROJECT_GIT_EXCLUDE,
      modelToolVisibility: normalizeModelToolVisibility(
        raw?.modelToolVisibility,
        DEFAULT_MODEL_TOOL_VISIBILITY
      ),
      globalGroups: [],
      globalEnabledGroupIds: [],
      projects: {},
      managedLayerPaths: [],
      requestCache: [],
    };

    const rawGlobalGroups = Array.isArray(raw?.globalGroups) ? raw.globalGroups : [];
    const usedGlobalIds = new Set();
    rawGlobalGroups.forEach((g, idx) => {
      let id = typeof g?.id === 'string' && ID_RE.test(g.id.trim()) ? g.id.trim() : '';
      if (!id || usedGlobalIds.has(id)) {
        id = generateUniqueGroupId(g?.name || `group-${idx}`, 'grp', usedGlobalIds);
      }
      usedGlobalIds.add(id);
      const colorRaw = typeof g?.color === 'string' ? g.color.trim() : '';
      const color = HEX_COLOR_RE.test(colorRaw) ? colorRaw : pickDefaultColor(idx, 0);
      state.globalGroups.push({
        id,
        name: typeof g?.name === 'string' && g.name.trim() ? g.name.trim() : '未命名分组',
        description: typeof g?.description === 'string' ? g.description : '',
        color,
        skills: uniqueSorted(g?.skills || []),
        updatedAt: typeof g?.updatedAt === 'string' && g.updatedAt ? g.updatedAt : now,
      });
    });
    state.globalEnabledGroupIds = dedupePreserveOrder(raw?.globalEnabledGroupIds).filter((id) =>
      usedGlobalIds.has(id)
    );

    const rawProjects = isPlainObject(raw?.projects) ? raw.projects : {};
    const projectKeyByPathKey = new Map();
    for (const [rawPath, rawCfg] of Object.entries(rawProjects)) {
      const normPath = normalizeFsPath(rawPath);
      if (!normPath) continue;
      const pk = pathKey(normPath);
      const existingKey = projectKeyByPathKey.get(pk) || null;
      const usedExIds = new Set(
        existingKey ? (state.projects[existingKey]?.exclusiveGroups || []).map((g) => g.id) : []
      );
      const rawExclusive = Array.isArray(rawCfg?.exclusiveGroups) ? rawCfg.exclusiveGroups : [];
      const exclusiveGroups = rawExclusive.map((g, idx) => {
        let id = typeof g?.id === 'string' && ID_RE.test(g.id.trim()) ? g.id.trim() : '';
        if (!id || usedExIds.has(id)) {
          id = generateUniqueGroupId(g?.name || `proj-${idx}`, 'pgrp', usedExIds);
        }
        usedExIds.add(id);
        const colorRaw = typeof g?.color === 'string' ? g.color.trim() : '';
        const color = HEX_COLOR_RE.test(colorRaw) ? colorRaw : pickDefaultColor(idx, 2);
        return {
          id,
          name: typeof g?.name === 'string' && g.name.trim() ? g.name.trim() : '专属分组',
          description: typeof g?.description === 'string' ? g.description : '',
          color,
          enabled: g?.enabled !== false,
          skills: uniqueSorted(g?.skills || []),
          updatedAt: typeof g?.updatedAt === 'string' && g.updatedAt ? g.updatedAt : now,
        };
      });
      const enabledIds = dedupePreserveOrder(rawCfg?.enabledGlobalGroupIds).filter((id) =>
        usedGlobalIds.has(id)
      );
      if (existingKey) {
        const target = state.projects[existingKey];
        target.enabledGlobalGroupIds = dedupePreserveOrder([...target.enabledGlobalGroupIds, ...enabledIds]);
        target.exclusiveGroups.push(...exclusiveGroups);
        if (rawCfg?.manual) target.manual = true;
        if (rawCfg?.gitExclude === false) target.gitExclude = false;
      } else {
        state.projects[normPath] = {
          name:
            typeof rawCfg?.name === 'string' && rawCfg.name.trim()
              ? rawCfg.name.trim()
              : path.basename(normPath) || normPath,
          manual: Boolean(rawCfg?.manual),
          enabledGlobalGroupIds: enabledIds,
          gitExclude: rawCfg?.gitExclude !== false,
          exclusiveGroups,
        };
        projectKeyByPathKey.set(pk, normPath);
      }
    }

    if (Array.isArray(raw?.managedLayerPaths)) {
      const seenKeys = new Set();
      const list = [];
      for (const item of raw.managedLayerPaths) {
        if (typeof item !== 'string' || !item.trim()) continue;
        const key = compiler.canonicalConfigKey(item);
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);
        list.push(item.trim());
      }
      state.managedLayerPaths = list;
    } else {
      state.managedLayerPaths = compiler.collectExpectedLayerPaths(state);
    }

    if (Array.isArray(raw?.requestCache)) {
      state.requestCache = raw.requestCache
        .filter((e) => e && typeof e.requestId === 'string' && e.result && typeof e.result === 'object')
        .slice(-MAX_REQUEST_CACHE);
    }

    return state;
  }

  function makeRecoveryInfo(strictResult) {
    let statKey = 'x';
    try {
      const st = fs.statSync(paths.statePath);
      statKey = `${st.mtimeMs}:${st.size}`;
    } catch {
      statKey = 'x';
    }
    const cacheKey = `${statKey}|${strictResult.status}|${strictResult.reason || ''}`;
    if (recoveryCache.has(cacheKey)) return recoveryCache.get(cacheKey);
    const backupPath = backupCorruptFile(paths.statePath);
    const info = {
      reason:
        strictResult.reason ||
        (strictResult.status === 'empty' ? 'state.json 为空文件' : 'state.json 已损坏'),
      backupPath,
      originalPath: paths.statePath,
    };
    recoveryCache.set(cacheKey, info);
    return info;
  }

  function fallbackState() {
    const st = normalizeState({
      version: 1,
      seeded: false,
      revision: 1,
      tokenBudget: DEFAULT_TOKEN_BUDGET,
      globalGroups: [],
      globalEnabledGroupIds: [],
      projects: {},
      managedLayerPaths: [],
    });
    st.revision = 0;
    st.managedLayerPaths = [];
    return st;
  }

  const assembleHelpers = {
    computeTokenSum,
    findStateProjectKey,
    normalizeBudgetWarnPercent,
    normalizeModelToolVisibility,
  };

  function assembleStateResponse(opts) {
    return assembleStateResponseImpl({
      paths,
      compiler,
      helpers: assembleHelpers,
      ...opts,
    });
  }

  return { normalizeState, makeRecoveryInfo, fallbackState, assembleStateResponse };
}
