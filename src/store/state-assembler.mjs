import {
  DEFAULT_BUDGET_WARN_PERCENT,
  DEFAULT_MODEL_TOOL_VISIBILITY,
  EMPTY_EXTERNAL_INFO,
} from './constants.mjs';
import { dedupePreserveOrder, pathKey, uniqueSorted } from './fs-utils.mjs';

export function assembleStateResponse({
  paths,
  compiler,
  helpers,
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
  const {
    computeTokenSum,
    findStateProjectKey,
    normalizeBudgetWarnPercent,
    normalizeModelToolVisibility,
  } = helpers;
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
    DEFAULT_MODEL_TOOL_VISIBILITY,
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
      DEFAULT_BUDGET_WARN_PERCENT,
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
