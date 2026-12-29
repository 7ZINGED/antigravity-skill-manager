import { toStringSet } from './query.mjs';

export const PROJECT_OVERLAY_LABELS = Object.freeze({
  off: '未生效',
  'project-only': '仅本项目生效',
  inherited: '随全局生效',
  'redundant-pin': '全局生效 · 冗余叠加',
});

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
