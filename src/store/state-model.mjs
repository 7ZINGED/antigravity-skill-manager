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

  function assembleStateResponse({
    state,
    mode = 'ready',
    recovery = null,
    sourceCtx,
    legacySkills,
    trashItems,
    extGlobal,
    discoveredProjects,
    projectExternalsMap = null,
    undoAvailable = null,
    undoHistory = [],
    modelToolVisibilityEnv = null,
    envOverrides = null,
  }) {
    const { scan, nameSet, tokenMap } = sourceCtx;
    const { skills, sourceExists, sourceError } = scan;
    const globalEnabledIdSet = new Set(state.globalEnabledGroupIds);
    const globalEnabledSkillSet = new Set();
    const skillGroupsMap = new Map();
    const usedByProjectCount = new Map();
    for (const cfg of Object.values(state.projects || {})) {
      for (const gid of dedupePreserveOrder(cfg?.enabledGlobalGroupIds)) {
        usedByProjectCount.set(gid, (usedByProjectCount.get(gid) || 0) + 1);
      }
    }
    const groupPresentMap = new Map();
    for (const grp of state.globalGroups) {
      const present = uniqueSorted((grp.skills || []).filter((s) => nameSet.has(s)));
      groupPresentMap.set(grp.id, present);
    }
    for (const grp of state.globalGroups) {
      const present = groupPresentMap.get(grp.id) || [];
      for (const s of present) {
        if (!skillGroupsMap.has(s)) skillGroupsMap.set(s, []);
        skillGroupsMap.get(s).push(grp.id);
        if (globalEnabledIdSet.has(grp.id)) globalEnabledSkillSet.add(s);
      }
    }
    const globalGroups = state.globalGroups.map((grp) => {
      const present = groupPresentMap.get(grp.id) || [];
      const missingSkills = (grp.skills || []).filter((s) => !nameSet.has(s));
      const enabled = globalEnabledIdSet.has(grp.id);
      const netAddSkills = present.filter((s) => !globalEnabledSkillSet.has(s));
      return {
        id: grp.id,
        name: grp.name,
        description: grp.description,
        color: grp.color,
        skills: (grp.skills || []).slice(),
        enabled,
        skillCount: present.length,
        missingCount: missingSkills.length,
        missingSkills,
        tokens: computeTokenSum(present, tokenMap),
        netAddCount: netAddSkills.length,
        netAddTokens: computeTokenSum(netAddSkills, tokenMap),
        usedByProjectCount: usedByProjectCount.get(grp.id) || 0,
        updatedAt: grp.updatedAt,
      };
    });

    const enrichedSkills = skills.map((s) => ({
      ...s,
      groupIds: (skillGroupsMap.get(s.name) || []).slice(),
      isGlobalEnabled: globalEnabledSkillSet.has(s.name),
    }));
    const ungroupedCount = enrichedSkills.filter((s) => s.groupIds.length === 0).length;
    const invalidCount = enrichedSkills.filter((s) => !s.valid).length;
    const globalEnabledCount = globalEnabledSkillSet.size;
    const globalEnabledTokens = computeTokenSum(globalEnabledSkillSet, tokenMap);

    let missingRefCount = globalGroups.reduce((acc, g) => acc + g.missingCount, 0);
    for (const cfg of Object.values(state.projects || {})) {
      for (const eg of cfg?.exclusiveGroups || []) {
        for (const s of eg.skills || []) {
          if (!nameSet.has(s)) missingRefCount += 1;
        }
      }
    }

    const projects = discoveredProjects.map((proj) => {
      const pk = proj.pathKey || pathKey(proj.path);
      const key = findStateProjectKey(state, proj.path);
      const cfg = key ? state.projects[key] : null;
      const enabledGlobalGroupIds = cfg ? dedupePreserveOrder(cfg.enabledGlobalGroupIds) : [];
      const exclusiveGroups = (cfg ? cfg.exclusiveGroups || [] : []).map((eg) => {
        const present = uniqueSorted((eg.skills || []).filter((s) => nameSet.has(s)));
        const missingSkills = (eg.skills || []).filter((s) => !nameSet.has(s));
        return {
          id: eg.id,
          name: eg.name,
          description: eg.description,
          color: eg.color,
          enabled: eg.enabled !== false,
          skills: (eg.skills || []).slice(),
          skillCount: present.length,
          missingCount: missingSkills.length,
          missingSkills,
          tokens: computeTokenSum(present, tokenMap),
          updatedAt: eg.updatedAt,
        };
      });

      const overlaySet = new Set();
      for (const gid of enabledGlobalGroupIds) {
        for (const s of groupPresentMap.get(gid) || []) overlaySet.add(s);
      }
      const overlayOnly = new Set();
      const overlayOverlap = new Set();
      for (const s of overlaySet) {
        if (globalEnabledSkillSet.has(s)) overlayOverlap.add(s);
        else overlayOnly.add(s);
      }
      const s1 = new Set([...globalEnabledSkillSet, ...overlaySet]);
      const exclusiveSet = new Set();
      for (const eg of exclusiveGroups) {
        if (!eg.enabled) continue;
        for (const s of eg.skills || []) {
          if (nameSet.has(s)) exclusiveSet.add(s);
        }
      }
      const exclusiveOnly = new Set();
      const exclusiveOverlap = new Set();
      for (const s of exclusiveSet) {
        if (s1.has(s)) exclusiveOverlap.add(s);
        else exclusiveOnly.add(s);
      }
      const s2 = new Set([...s1, ...exclusiveSet]);
      const projectAddedSet = new Set([...overlaySet, ...exclusiveSet]);
      const extProj = proj.hasSkillsJson
        ? (projectExternalsMap?.get(pk) ??
            compiler.inspectExternalSkillsJson(proj.skillsJsonPath, state.managedLayerPaths, 'project'))
        : EMPTY_EXTERNAL_INFO;

      return {
        path: proj.path,
        pathKey: pk,
        name: proj.name,
        antigravityProjectName: proj.antigravityProjectName || '',
        discovered: Boolean(proj.discovered),
        manual: Boolean(proj.manual),
        exists: Boolean(proj.exists),
        isGitRepo: Boolean(proj.isGitRepo),
        gitExclude: cfg ? cfg.gitExclude !== false : state.defaultProjectGitExclude !== false,
        gitExcluded: Boolean(proj.gitExcluded),
        skillsJsonPath: proj.skillsJsonPath,
        hasSkillsJson: Boolean(proj.hasSkillsJson),
        enabledGlobalGroupIds,
        exclusiveGroups,
        external: {
          inheritsCount: extProj.externalInheritsCount,
          entriesCount: extProj.entriesCount,
          bypassEntries: extProj.bypassEntries,
        },
        stats: {
          globalCount: globalEnabledSkillSet.size,
          globalTokens: globalEnabledTokens,
          overlayOnlyCount: overlayOnly.size,
          overlayOverlapCount: overlayOverlap.size,
          overlayTokensDelta: computeTokenSum(overlayOnly, tokenMap),
          exclusiveOnlyCount: exclusiveOnly.size,
          exclusiveOverlapCount: exclusiveOverlap.size,
          exclusiveTokensDelta: computeTokenSum(exclusiveOnly, tokenMap),
          overlayCount: projectAddedSet.size,
          mergedCount: s2.size,
          mergedTokens: computeTokenSum(s2, tokenMap),
        },
      };
    });

    const modelToolVisibility = normalizeModelToolVisibility(
      state.modelToolVisibility,
      DEFAULT_MODEL_TOOL_VISIBILITY
    );
    const effectiveModelToolVisibility = modelToolVisibilityEnv || modelToolVisibility;

    return {
      ok: true,
      revision: state.revision,
      mode,
      recovery,
      tokenBudget: state.tokenBudget,
      budgetWarnPercent: normalizeBudgetWarnPercent(
        state.budgetWarnPercent,
        DEFAULT_BUDGET_WARN_PERCENT
      ),
      defaultProjectGitExclude: state.defaultProjectGitExclude !== false,
      modelToolVisibility,
      effectiveModelToolVisibility,
      modelToolVisibilityEnvOverride: modelToolVisibilityEnv || null,
      envOverrides: envOverrides && typeof envOverrides === 'object' ? { ...envOverrides } : {},
      undoAvailable,
      undoHistory: Array.isArray(undoHistory) ? undoHistory : [],
      paths: {
        sourceSkillsDir: paths.sourceSkillsDir,
        sourceConfigPath: paths.sourceConfigPath,
        geminiConfigDir: paths.geminiConfigDir,
        legacySkillsDir: paths.legacySkillsDir,
        layersDir: paths.layersDir,
        globalSkillsJsonPath: paths.globalSkillsJsonPath,
        dataDir: paths.dataDir,
        statePath: paths.statePath,
        undoDir: paths.undoDir,
        trashDir: paths.trashDir,
      },
      sourceStatus: {
        exists: sourceExists,
        error: sourceError,
        totalSkills: enrichedSkills.length,
        ungroupedCount,
        invalidCount,
        missingRefCount,
        globalEnabledCount,
        globalEnabledTokens,
        externalGlobalInherits: extGlobal.externalInheritsCount,
        externalGlobalEntries: extGlobal.entriesCount,
        bypassEntries: [
          ...extGlobal.bypassEntries,
          ...projects.flatMap((p) => p.external.bypassEntries || []),
        ],
      },
      legacySkills,
      trashItems,
      globalGroups,
      globalEnabledGroupIds: state.globalEnabledGroupIds.slice(),
      projects,
      skills: enrichedSkills,
    };
  }

  return { normalizeState, makeRecoveryInfo, fallbackState, assembleStateResponse };
}
