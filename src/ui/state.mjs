export const DEFAULT_TOKEN_BUDGET = 10000;
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export const SORT_OPTIONS = Object.freeze([
  { value: 'name', label: '名称' },
  { value: 'tokens-desc', label: 'Token↓' },
  { value: 'desc-len-desc', label: '描述长度↓' },
  { value: 'updated-desc', label: '更新时间↓' },
  { value: 'groups-desc', label: '组数' },
]);

export const PROJECT_OVERLAY_LABELS = Object.freeze({
  off: '未生效',
  'project-only': '仅本项目生效',
  inherited: '随全局生效',
  'redundant-pin': '全局生效 · 冗余叠加',
});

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

export function tokenizeQuery(query) {
  const text = String(query ?? '').toLowerCase().trim();
  if (!text) return [];
  return Array.from(new Set(text.split(/\s+/).filter(Boolean)));
}

export function matchesQuery(item, queryOrTokens) {
  if (!item) return false;
  const tokens = Array.isArray(queryOrTokens) ? queryOrTokens : tokenizeQuery(queryOrTokens);
  if (tokens.length === 0) return true;
  const haystack = [
    item.name,
    item.displayName,
    item.description,
    item.path,
    item.refBadge,
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

function toStringSet(value) {
  if (value instanceof Set) return new Set(Array.from(value, (v) => String(v)));
  if (Array.isArray(value)) return new Set(value.filter((v) => v != null && v !== '').map(String));
  return new Set();
}

export function filterSkills(skills, options = {}, extra = {}) {
  const opts = typeof options === 'string' ? { ...extra, filter: options } : options || {};
  const list = Array.isArray(skills) ? skills : [];
  const filter = opts.filter || 'all';
  const groupId = opts.groupId ?? null;
  const hasMemberSet = opts.memberNames !== undefined && opts.memberNames !== null;
  const memberSet = toStringSet(opts.memberNames);
  const tokens = tokenizeQuery(opts.query ?? opts.search ?? '');

  const inMember = (s) => {
    if (hasMemberSet) return memberSet.has(s.name);
    if (typeof s.checked === 'boolean' && s.checkAction === 'toggle-member') return s.checked;
    if (groupId) return Array.isArray(s.groupIds) && s.groupIds.includes(groupId);
    return Boolean(s.checked);
  };

  return list.filter((s) => {
    if (!s) return false;
    let ok = true;
    switch (filter) {
      case 'checked':
      case 'member':
      case 'in':
        ok = inMember(s);
        break;
      case 'unchecked':
      case 'available':
      case 'out':
        ok = !inMember(s);
        break;
      case 'ungrouped':
        ok = !s.missing && (Array.isArray(s.groupIds) ? s.groupIds.length === 0 : true);
        break;
      case 'global-enabled':
      case 'global':
        ok = !s.missing && Boolean(s.isGlobalEnabled);
        break;
      case 'invalid':
        ok = !s.missing && s.valid === false;
        break;
      case 'missing':
      case 'ghost':
        ok = Boolean(s.missing);
        break;
      default:
        ok = opts.excludeMissing ? !s.missing : true;
        break;
    }
    return ok && matchesQuery(s, tokens);
  });
}

function compareName(a, b) {
  const rawA = String(a?.name ?? '');
  const rawB = String(b?.name ?? '');
  const lowerA = rawA.toLowerCase();
  const lowerB = rawB.toLowerCase();
  if (lowerA < lowerB) return -1;
  if (lowerA > lowerB) return 1;
  return rawA < rawB ? -1 : rawA > rawB ? 1 : 0;
}

function timeValue(value) {
  if (!value) return 0;
  const ts = Date.parse(value);
  return Number.isFinite(ts) ? ts : 0;
}

export function sortSkills(skills, sortBy = 'name') {
  const list = Array.isArray(skills) ? [...skills] : [];
  switch (sortBy) {
    case 'tokens-desc':
      return list.sort((a, b) => (Number(b.tokens) || 0) - (Number(a.tokens) || 0) || compareName(a, b));
    case 'desc-len-desc':
      return list.sort(
        (a, b) => String(b.description || '').length - String(a.description || '').length || compareName(a, b),
      );
    case 'updated-desc':
      return list.sort((a, b) => timeValue(b.updatedAt) - timeValue(a.updatedAt) || compareName(a, b));
    case 'groups-desc':
      return list.sort(
        (a, b) =>
          (Array.isArray(b.groupIds) ? b.groupIds.length : 0) -
            (Array.isArray(a.groupIds) ? a.groupIds.length : 0) || compareName(a, b),
      );
    default:
      return list.sort(compareName);
  }
}

export function querySkills(skills, options = {}) {
  const opts = typeof options === 'string' ? { filter: options } : options || {};
  return sortSkills(filterSkills(skills, opts), opts.sortBy || 'name');
}

export const filterAndSortSkills = querySkills;

export function getProjectOverlayState(globalEnabled, pinned) {
  let g = globalEnabled;
  let p = pinned;
  if (globalEnabled && typeof globalEnabled === 'object') {
    g = globalEnabled.globalEnabled ?? globalEnabled.globallyEnabled;
    p = globalEnabled.pinned;
  }
  const gb = Boolean(g);
  const pb = Boolean(p);

  let key = 'off';
  let badgeKind = 'neutral';
  let hint = '全局未开启，本项目也未叠加。开启项目叠加可仅在此项目加载。';
  if (!gb && pb) {
    key = 'project-only';
    badgeKind = 'accent';
    hint = '全局未开启，通过项目叠加仅在本项目生效。关闭叠加后本项目不再加载。';
  } else if (gb && !pb) {
    key = 'inherited';
    badgeKind = 'ok';
    hint = '全局已开启并自动继承到本项目，无需重复 pin；也可单独勾选项目叠加。';
  } else if (gb && pb) {
    key = 'redundant-pin';
    badgeKind = 'warn';
    hint = '已写入项目 pin（冗余叠加）。取消项目叠加后仍会随全局生效，此开关不会锁死。';
  }

  return {
    key,
    code: key,
    globalEnabled: gb,
    globallyEnabled: gb,
    pinned: pb,
    effective: gb || pb,
    switchChecked: pb,
    nextPinned: !pb,
    canToggle: true,
    locked: false,
    redundantPin: gb && pb,
    label: PROJECT_OVERLAY_LABELS[key],
    badgeKind,
    hint,
  };
}

export const getProjectGroupState = getProjectOverlayState;
export const projectGroupTruthState = getProjectOverlayState;

export function getGitExcludeDisplayState(input = {}) {
  const hasSkillsJson = Boolean(input?.hasSkillsJson);
  const gitExclude = Boolean(input?.gitExclude);
  const gitExcluded = Boolean(input?.gitExcluded);

  const prefLabel = gitExclude ? '偏好：开启' : '偏好：关闭';
  const prefBadgeKind = gitExclude ? 'accent' : '';

  if (gitExclude && gitExcluded) {
    return {
      state: 'active',
      prefLabel,
      prefBadgeKind,
      actualLabel: '实况：已忽略',
      actualBadgeKind: 'ok',
      hint: '',
      mismatch: false,
      pendingSync: false,
    };
  }
  if (gitExclude && !gitExcluded && !hasSkillsJson) {
    return {
      state: 'pending-skills-json',
      prefLabel,
      prefBadgeKind,
      actualLabel: '实况：待生效',
      actualBadgeKind: '',
      hint: '当前尚未生成 .agents/skills.json，开启项目分组后将自动将配置与 .agents/.sm-skills/ 写入 .git/info/exclude',
      mismatch: false,
      pendingSync: true,
    };
  }
  if (gitExclude && !gitExcluded && hasSkillsJson) {
    return {
      state: 'missing-exclude',
      prefLabel,
      prefBadgeKind,
      actualLabel: '实况：未忽略',
      actualBadgeKind: 'warn',
      hint: '已生成 .agents/skills.json 但磁盘 .git/info/exclude 尚未写入忽略规则（需同时忽略 .agents/skills.json 与 .agents/.sm-skills/），可重新切换上方开关同步',
      mismatch: true,
      pendingSync: false,
    };
  }
  if (!gitExclude && gitExcluded) {
    return {
      state: 'manual-exclude',
      prefLabel,
      prefBadgeKind,
      actualLabel: '实况：已忽略',
      actualBadgeKind: 'warn',
      hint: '磁盘 .git/info/exclude 仍包含忽略规则（可能为手动添加），实况以磁盘为准',
      mismatch: true,
      pendingSync: false,
    };
  }
  return {
    state: 'off',
    prefLabel,
    prefBadgeKind,
    actualLabel: '实况：未忽略',
    actualBadgeKind: '',
    hint: '',
    mismatch: false,
    pendingSync: false,
  };
}

export function computeTokenDelta(skills, currentNames = [], addNames = [], removeNames = []) {
  let current = currentNames;
  let add = addNames;
  let remove = removeNames;
  let list = skills;
  if (skills && !Array.isArray(skills) && typeof skills === 'object' && skills.skills) {
    list = skills.skills;
    current = skills.currentNames ?? skills.current ?? [];
    add = skills.add ?? skills.addNames ?? [];
    remove = skills.remove ?? skills.removeNames ?? [];
  }

  const skillList = Array.isArray(list) ? list : [];
  const tokensByName = new Map();
  for (const s of skillList) {
    if (s && s.name) tokensByName.set(s.name, Math.max(0, Number(s.tokens) || 0));
  }

  const curSet = toStringSet(current);
  const nextSet = new Set(curSet);
  for (const name of toStringSet(remove)) nextSet.delete(name);
  for (const name of toStringSet(add)) nextSet.add(name);

  const addedNames = [];
  const removedNames = [];
  for (const name of nextSet) {
    if (!curSet.has(name)) addedNames.push(name);
  }
  for (const name of curSet) {
    if (!nextSet.has(name)) removedNames.push(name);
  }

  let addedTokens = 0;
  let removedTokens = 0;
  for (const name of addedNames) addedTokens += tokensByName.get(name) || 0;
  for (const name of removedNames) removedTokens += tokensByName.get(name) || 0;

  return {
    added: addedNames.length,
    removed: removedNames.length,
    addedCount: addedNames.length,
    removedCount: removedNames.length,
    addedTokens,
    removedTokens,
    tokensDelta: addedTokens - removedTokens,
    addedNames,
    removedNames,
    next: Array.from(nextSet),
  };
}

export const computeNetTokenDelta = computeTokenDelta;

export function previewMembershipChange(skills, groupMembers, selectedNames) {
  const add = computeTokenDelta(skills, groupMembers, selectedNames, []);
  const remove = computeTokenDelta(skills, groupMembers, [], selectedNames);
  return {
    addCount: add.added,
    addTokensDelta: add.tokensDelta,
    removeCount: remove.removed,
    removeTokensDelta: remove.tokensDelta,
  };
}

export function computeNetAddTokens(skillNames, baselineNames, skills = []) {
  const baseline = toStringSet(baselineNames);
  const tokensByName = new Map(
    (Array.isArray(skills) ? skills : []).map((s) => [s?.name, Math.max(0, Number(s?.tokens) || 0)]),
  );
  let count = 0;
  let tokens = 0;
  for (const name of toStringSet(skillNames)) {
    if (baseline.has(name)) continue;
    count += 1;
    tokens += tokensByName.get(name) || 0;
  }
  return { count, tokens };
}

export function getRangeNames(orderedNames, anchorName, targetName) {
  const list = Array.isArray(orderedNames) ? orderedNames : [];
  const anchorIdx = list.indexOf(anchorName);
  const targetIdx = list.indexOf(targetName);
  if (targetIdx < 0) return [];
  if (anchorIdx < 0) return [list[targetIdx]];
  const start = Math.min(anchorIdx, targetIdx);
  const end = Math.max(anchorIdx, targetIdx);
  return list.slice(start, end + 1);
}

function setFromGroups(groups, tokenMap) {
  const out = new Set();
  for (const g of groups) {
    for (const name of Array.isArray(g?.skills) ? g.skills : []) {
      if (tokenMap.size === 0 || tokenMap.has(name)) out.add(name);
    }
  }
  return out;
}

function diffSet(source, excludeSet) {
  const out = new Set();
  for (const item of source) {
    if (!excludeSet.has(item)) out.add(item);
  }
  return out;
}

function intersectCount(a, b) {
  let n = 0;
  for (const item of a) {
    if (b.has(item)) n += 1;
  }
  return n;
}

function unionSize(a, b) {
  const s = new Set(a);
  for (const item of b) s.add(item);
  return s.size;
}

function sumSetTokens(set, tokenMap) {
  let total = 0;
  for (const name of set) total += tokenMap.get(name) || 0;
  return total;
}

export function computeProjectStats(project, globalGroups = [], skills = []) {
  const st = project?.stats && typeof project.stats === 'object' ? project.stats : {};
  const tokenMap = new Map(
    (Array.isArray(skills) ? skills : []).map((s) => [s?.name, Math.max(0, Number(s?.tokens) || 0)]),
  );
  const allGlobal = Array.isArray(globalGroups) ? globalGroups : [];
  const globalSet = setFromGroups(allGlobal.filter((g) => Boolean(g.enabled)), tokenMap);
  const pinnedIds = new Set(project?.enabledGlobalGroupIds || []);
  const overlaySet = setFromGroups(allGlobal.filter((g) => pinnedIds.has(g.id)), tokenMap);
  const exclusiveAll = Array.isArray(project?.exclusiveGroups) ? project.exclusiveGroups : [];
  const exclusiveSet = setFromGroups(exclusiveAll.filter((g) => Boolean(g.enabled)), tokenMap);

  const overlayOnly = diffSet(overlaySet, globalSet);
  const exclusiveOnly = diffSet(exclusiveSet, new Set([...globalSet, ...overlaySet]));

  const pick = (key, fallback) =>
    typeof st[key] === 'number' && Number.isFinite(st[key]) ? st[key] : fallback;

  const overlayOnlyCount = pick('overlayOnlyCount', overlayOnly.size);
  const exclusiveOnlyCount = pick('exclusiveOnlyCount', exclusiveOnly.size);

  return {
    globalCount: pick('globalCount', globalSet.size),
    globalTokens: pick('globalTokens', sumSetTokens(globalSet, tokenMap)),
    overlayOnlyCount,
    overlayOverlapCount: pick('overlayOverlapCount', intersectCount(overlaySet, globalSet)),
    overlayTokensDelta: pick('overlayTokensDelta', sumSetTokens(overlayOnly, tokenMap)),
    exclusiveOnlyCount,
    exclusiveOverlapCount: pick(
      'exclusiveOverlapCount',
      (exclusiveSet.size || 0) - exclusiveOnly.size,
    ),
    exclusiveTokensDelta: pick('exclusiveTokensDelta', sumSetTokens(exclusiveOnly, tokenMap)),
    overlayCount: pick('overlayCount', overlayOnly.size + exclusiveOnly.size),
    mergedCount: pick(
      'mergedCount',
      unionSize(new Set([...globalSet, ...overlaySet]), exclusiveSet),
    ),
    mergedTokens: pick(
      'mergedTokens',
      sumSetTokens(new Set([...globalSet, ...overlaySet, ...exclusiveSet]), tokenMap),
    ),
  };
}

export function getMissingSkillNames(group, skillsOrNames) {
  const rawGroupSkills = Array.isArray(group?.skills) ? group.skills : [];
  const rawMissing = Array.isArray(group?.missingSkills) ? group.missingSkills : null;
  if (skillsOrNames == null) {
    return Array.from(new Set(rawMissing || rawGroupSkills.filter(Boolean)));
  }
  const known =
    skillsOrNames instanceof Set
      ? skillsOrNames
      : new Set(
          (Array.isArray(skillsOrNames) ? skillsOrNames : [])
            .map((s) => (typeof s === 'string' ? s : s?.name))
            .filter(Boolean),
        );
  const missing = new Set();
  if (rawMissing) {
    for (const name of rawMissing) {
      if (name && !known.has(name)) missing.add(name);
    }
  }
  for (const name of rawGroupSkills) {
    if (name && !known.has(name)) missing.add(name);
  }
  return Array.from(missing);
}

export function collectMissingRefs(data) {
  const refs = [];
  if (!data || typeof data !== 'object') return refs;
  const skillNames = new Set(
    (Array.isArray(data.skills) ? data.skills : []).map((s) => s?.name).filter(Boolean),
  );
  for (const group of data.globalGroups || []) {
    for (const name of getMissingSkillNames(group, skillNames)) {
      refs.push({
        name,
        scope: 'global',
        groupId: group.id,
        groupName: group.name || group.id,
        color: group.color,
      });
    }
  }
  for (const project of data.projects || []) {
    for (const group of project.exclusiveGroups || []) {
      for (const name of getMissingSkillNames(group, skillNames)) {
        refs.push({
          name,
          scope: 'project',
          projectPath: project.path,
          projectName: project.name || project.path,
          groupId: group.id,
          groupName: group.name || group.id,
          color: group.color,
        });
      }
    }
  }
  return refs;
}

export function getMissingRefTotal(data) {
  const computed = collectMissingRefs(data).length;
  const reported = Number(data?.sourceStatus?.missingRefCount);
  if (computed === 0 && Number.isFinite(reported) && reported > 0) return reported;
  return computed;
}

export function buildGroupSkillItems({
  skills = [],
  group = null,
  scope = 'global',
  projectPath = '',
  query = '',
  filter = 'all',
  sortBy = 'name',
  missingNames,
} = {}) {
  const memberNames = Array.isArray(group?.skills) ? group.skills : [];
  const memberSet = new Set(memberNames);
  const gid = group?.id || '';
  const missing = missingNames || getMissingSkillNames(group, skills);

  const realItems = (Array.isArray(skills) ? skills : []).map((s) => ({
    ...s,
    key: `s:${scope}:${projectPath || ''}:${gid}:${s.name}`,
    missing: false,
    checkAction: 'toggle-member',
    hideCheckbox: false,
    checked: memberSet.has(s.name),
    scope,
    projectPath: projectPath || '',
    groupId: gid,
    showQuickAssign: false,
  }));

  const ghosts = missing.map((name) => ({
    key: `ghost:${scope}:${projectPath || ''}:${gid}:${name}`,
    name,
    displayName: name,
    description: '源目录中已不存在该 Skill（失效引用）',
    tokens: 0,
    valid: false,
    issue: '失效引用',
    missing: true,
    groupIds: gid ? [gid] : [],
    isGlobalEnabled: false,
    checkAction: '',
    hideCheckbox: true,
    checked: true,
    scope,
    projectPath: projectPath || '',
    groupId: gid,
    refBadge: '失效引用',
    showQuickAssign: false,
  }));

  return querySkills([...realItems, ...ghosts], {
    filter,
    query,
    sortBy,
    groupId: gid,
    memberNames: memberSet,
  });
}

export function buildLibraryItems({ data, query = '', filter = 'all', sortBy = 'name', selectedNames } = {}) {
  const selectedSet = selectedNames
    ? toStringSet(selectedNames)
    : new Set();
  if (filter === 'missing') {
    const refs = collectMissingRefs(data).map((ref) => ({
      key: `mref:${ref.scope}:${ref.projectPath || ''}:${ref.groupId}:${ref.name}`,
      name: ref.name,
      displayName: ref.name,
      description: '源目录中已不存在该 Skill（失效引用）',
      tokens: 0,
      valid: false,
      issue: '失效引用',
      missing: true,
      groupIds: ref.scope === 'global' ? [ref.groupId] : [],
      isGlobalEnabled: false,
      checkAction: '',
      hideCheckbox: true,
      checked: false,
      scope: ref.scope,
      projectPath: ref.projectPath || '',
      groupId: ref.groupId,
      refBadge:
        ref.scope === 'global'
          ? `全局组 · ${ref.groupName}`
          : `${ref.projectName} · ${ref.groupName}`,
      showQuickAssign: false,
    }));
    return querySkills(refs, { filter: 'missing', query, sortBy });
  }

  const candidates = (Array.isArray(data?.skills) ? data.skills : []).map((s) => ({
    ...s,
    key: `lib:${s.name}`,
    missing: false,
    checkAction: 'select-skill',
    hideCheckbox: false,
    checked: selectedSet.has(s.name),
    selected: selectedSet.has(s.name),
    scope: 'global',
    projectPath: '',
    groupId: '',
    showQuickAssign: true,
  }));
  return querySkills(candidates, { filter, query, sortBy, excludeMissing: true });
}

export function buildMoveOps(globalGroups, targetGroupId, selectedNames) {
  const selected = Array.from(toStringSet(selectedNames));
  const selectedSet = new Set(selected);
  const ops = [];
  for (const g of Array.isArray(globalGroups) ? globalGroups : []) {
    if (!g || g.id === targetGroupId) continue;
    const remove = (Array.isArray(g.skills) ? g.skills : []).filter((name) => selectedSet.has(name));
    if (remove.length > 0) {
      ops.push({ op: 'member.bulk', scope: 'global', groupId: g.id, remove });
    }
  }
  if (selected.length > 0 && targetGroupId) {
    ops.push({
      op: 'member.bulk',
      scope: 'global',
      groupId: targetGroupId,
      add: selected,
    });
  }
  return ops;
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

  return {
    ...data,
    mode: typeof data.mode === 'string' && data.mode ? data.mode : 'ready',
    tokenBudget: getTokenBudget(data),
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
