export {
  SORT_OPTIONS,
  tokenizeQuery,
  matchesQuery,
  filterSkills,
  sortSkills,
  querySkills,
  getRangeNames,
  getMissingSkillNames,
  collectMissingRefs,
  getMissingRefTotal,
  buildGroupSkillItems,
  buildLibraryItems,
  buildMoveOps,
} from './state/query.mjs';

export {
  PROJECT_OVERLAY_LABELS,
  getProjectOverlayState,
  getGitExcludeDisplayState,
  computeTokenDelta,
  previewMembershipChange,
  computeNetAddTokens,
  computeProjectStats,
} from './state/stats.mjs';

export const DEFAULT_TOKEN_BUDGET = 10000;
export const DEFAULT_BUDGET_WARN_PERCENT = 80;
export const MIN_BUDGET_WARN_PERCENT = 50;
export const MAX_BUDGET_WARN_PERCENT = 95;
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const TABS = Object.freeze(['global', 'projects', 'library']);
export const VALID_TABS = new Set(TABS);
export const SETTINGS_SECTIONS = Object.freeze([
  'general',
  'projects',
  'maintenance',
  'diagnostics',
  'about',
]);
export const VALID_SETTINGS_SECTIONS = new Set(SETTINGS_SECTIONS);

export function getPreviewActionFlags(preview, hostCapabilities) {
  const canAct = Boolean(
    preview?.path && preview.exists !== false && !preview.loading && !preview.error,
  );
  const canAttach = canAct && Boolean(hostCapabilities?.updateModelContext);
  return { canAct, canAttach };
}

export function isHexColor(value) {
  return typeof value === 'string' && HEX_COLOR_RE.test(value);
}

export function safeColor(value, fallback = '#64748B') {
  if (isHexColor(value)) return value;
  return isHexColor(fallback) ? fallback : '#64748B';
}

export function isReadonlyState(data) {
  return data?.mode === 'readonly-recovery';
}

export function getTokenBudget(data) {
  const raw = data?.tokenBudget ?? data?.settings?.tokenBudget ?? DEFAULT_TOKEN_BUDGET;
  const num = Number(raw);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : DEFAULT_TOKEN_BUDGET;
}

export function getBudgetWarnPercent(data) {
  const raw = data?.budgetWarnPercent;
  const num = Number(raw);
  if (typeof raw === 'number' && Number.isFinite(num)) {
    const rounded = Math.round(num);
    if (rounded >= MIN_BUDGET_WARN_PERCENT && rounded <= MAX_BUDGET_WARN_PERCENT) return rounded;
  }
  return DEFAULT_BUDGET_WARN_PERCENT;
}

export function getBudgetToneClass(used, budget, warnPercent = DEFAULT_BUDGET_WARN_PERCENT) {
  const safeBudget = Number(budget) || 0;
  if (safeBudget <= 0) return '';
  const ratio = Math.max(0, Number(used) || 0) / safeBudget;
  if (ratio > 1) return 'is-danger';
  if (ratio >= warnPercent / 100) return 'is-warn';
  return '';
}

export function getDefaultProjectGitExclude(data) {
  return data?.defaultProjectGitExclude !== false;
}

export function collectBypassEntries(data) {
  const entries = [];
  const srcList = Array.isArray(data?.sourceStatus?.bypassEntries) ? data.sourceStatus.bypassEntries : [];
  for (const item of srcList) entries.push(item);
  for (const p of data?.projects || []) {
    const own = Array.isArray(p.external?.bypassEntries) ? p.external.bypassEntries : [];
    for (const item of own) {
      const text = typeof item === 'string' ? item : item.entryPath || item.targetPath;
      if (!entries.some((e) => (typeof e === 'string' ? e : e.entryPath || e.targetPath) === text)) {
        entries.push({ scope: 'project', targetPath: p.path, entryPath: text });
      }
    }
  }
  return entries;
}

export function getSettingsAttentionCount(data) {
  return (
    (Array.isArray(data?.legacySkills) ? data.legacySkills.length : 0) +
    (Array.isArray(data?.trashItems) ? data.trashItems.length : 0) +
    collectBypassEntries(data).length
  );
}

export function syncSettingsDraft(draft, data, force = false) {
  if (!draft || !data) return;
  if (force || !draft.dirtyBudget) {
    draft.tokenBudget = String(getTokenBudget(data));
    draft.budgetWarnPercent = String(getBudgetWarnPercent(data));
    draft.dirtyBudget = false;
  }
  if (force || !draft.dirtyModelTools) {
    draft.modelToolVisibility = data.modelToolVisibility || 'off';
    draft.dirtyModelTools = false;
  }
}

export function getSettingsDirtyFlags(draft, data) {
  if (!draft || !data) return { budget: false, modelTools: false, any: false };
  const budget =
    Boolean(draft.dirtyBudget) &&
    (String(draft.tokenBudget ?? '').trim() !== String(getTokenBudget(data)) ||
      String(draft.budgetWarnPercent ?? '').trim() !== String(getBudgetWarnPercent(data)));
  const modelTools =
    Boolean(draft.dirtyModelTools) &&
    (draft.modelToolVisibility || 'off') !== (data.modelToolVisibility || 'off');
  return { budget, modelTools, any: budget || modelTools };
}

export function isSettingsDraftDirty(ui) {
  if (!ui || ui.view !== 'settings' || isReadonlyState(ui.data)) return false;
  return getSettingsDirtyFlags(ui.settingsDraft, ui.data).any;
}

export function pathKey(input) {
  let raw = '';
  if (typeof input === 'string') raw = input;
  else if (input && typeof input === 'object') raw = String(input.pathKey || input.path || '');
  raw = raw.trim();
  if (!raw) return '';

  if (/^file:\/\//i.test(raw)) {
    let rest = raw.replace(/^file:\/\//i, '');
    try {
      rest = decodeURIComponent(rest);
    } catch {
      // Keep undecoded URI path when malformed escapes exist.
    }
    raw = rest.replace(/^\/(?=[a-zA-Z]:[\\/])/, '');
  }

  let norm = raw.replace(/\\/g, '/').replace(/\/+/g, '/');
  const isWin = /^[a-zA-Z]:(?:\/|$)/.test(norm);
  if (isWin) norm = norm.toLowerCase();
  while (norm.length > 1 && norm.endsWith('/') && !/^[a-zA-Z]:\/$/.test(norm)) {
    norm = norm.slice(0, -1);
  }
  if (/^[a-zA-Z]:\/$/.test(norm)) norm = norm.slice(0, -1);
  return norm;
}

export function sameProjectPath(a, b) {
  const ka = pathKey(a);
  const kb = pathKey(b);
  return Boolean(ka && kb && ka === kb);
}

export function fsPathToFileUri(fsPath) {
  if (typeof fsPath !== 'string') return '';
  const trimmed = fsPath.trim();
  if (!trimmed) return '';
  if (/^file:\/\//i.test(trimmed)) return trimmed;

  const encodeSegment = (seg) =>
    encodeURIComponent(seg).replace(/[!'()*]/g, (c) =>
      `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );

  // Windows UNC path: \\server\share\path
  if (/^\\\\[^\\]+\\/.test(trimmed)) {
    const rest = trimmed.slice(2).replace(/\\/g, '/');
    const parts = rest.split('/').filter(Boolean);
    if (parts.length === 0) return '';
    const [host, ...segs] = parts;
    return `file://${host}/${segs.map(encodeSegment).join('/')}`;
  }

  const slashes = trimmed.replace(/\\/g, '/');
  // Windows drive path: C:/Users/...
  if (/^[a-zA-Z]:\//.test(slashes)) {
    const drive = slashes.slice(0, 2);
    const rest = slashes.slice(3).split('/').map(encodeSegment).join('/');
    return `file:///${drive}/${rest}`;
  }
  if (/^[a-zA-Z]:$/.test(slashes)) {
    return `file:///${slashes}/`;
  }

  const abs = slashes.startsWith('/') ? slashes : `/${slashes}`;
  return `file://${abs.split('/').map((seg, i) => (i === 0 ? '' : encodeSegment(seg))).join('/')}`;
}

export function findProjectByPath(projects, target) {
  if (!Array.isArray(projects) || !target) return null;
  const key = pathKey(target);
  if (!key) return null;
  return (
    projects.find(
      (p) => pathKey(p?.path) === key || (p?.pathKey && pathKey(p.pathKey) === key),
    ) || null
  );
}

export function globalToggleControlKey(groupId) {
  return `gt:${String(groupId || '')}`;
}

export function projectToggleControlKey(projectPath, kind, groupId) {
  return `pt:${pathKey(projectPath || '')}:${kind === 'exclusive' ? 'exclusive' : 'global'}:${String(groupId || '')}`;
}

export function memberControlKey(scope, projectPath, groupId, skill) {
  const s = scope === 'project' ? 'project' : 'global';
  const pp = s === 'project' ? pathKey(projectPath || '') : '';
  return `m:${s}:${pp}:${String(groupId || '')}:${String(skill || '')}`;
}

export function gitExcludeControlKey(projectPath) {
  return `git:${pathKey(projectPath || '')}`;
}

export function normalizeStateData(raw) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const globalGroups = Array.isArray(data.globalGroups) ? data.globalGroups : [];
  const globalEnabledGroupIds = Array.isArray(data.globalEnabledGroupIds)
    ? data.globalEnabledGroupIds
    : globalGroups.filter((g) => g.enabled).map((g) => g.id);
  const validVis = ['off', 'readonly', 'all'];
  const modelToolVisibility = validVis.includes(data.modelToolVisibility) ? data.modelToolVisibility : 'off';
  const effectiveModelToolVisibility = validVis.includes(data.effectiveModelToolVisibility)
    ? data.effectiveModelToolVisibility
    : modelToolVisibility;
  const undoHistory = Array.isArray(data.undoHistory)
    ? data.undoHistory
    : data.undoAvailable
      ? [data.undoAvailable]
      : [];

  return {
    ...data,
    mode: typeof data.mode === 'string' && data.mode ? data.mode : 'ready',
    tokenBudget: getTokenBudget(data),
    budgetWarnPercent: getBudgetWarnPercent(data),
    defaultProjectGitExclude: getDefaultProjectGitExclude(data),
    modelToolVisibility,
    effectiveModelToolVisibility,
    modelToolVisibilityEnvOverride: data.modelToolVisibilityEnvOverride || null,
    envOverrides: data.envOverrides && typeof data.envOverrides === 'object' ? data.envOverrides : {},
    undoHistory,
    globalGroups,
    globalEnabledGroupIds,
    projects: Array.isArray(data.projects) ? data.projects : [],
    skills: Array.isArray(data.skills) ? data.skills : [],
    legacySkills: Array.isArray(data.legacySkills) ? data.legacySkills : [],
    trashItems: Array.isArray(data.trashItems) ? data.trashItems : [],
    paths: data.paths && typeof data.paths === 'object' ? data.paths : {},
    sourceStatus: data.sourceStatus && typeof data.sourceStatus === 'object' ? data.sourceStatus : {},
  };
}
