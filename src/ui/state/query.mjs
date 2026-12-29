export const SORT_OPTIONS = Object.freeze([
  { value: 'name', label: '名称' },
  { value: 'tokens-desc', label: 'Token↓' },
  { value: 'desc-len-desc', label: '描述长度↓' },
  { value: 'updated-desc', label: '更新时间↓' },
  { value: 'groups-desc', label: '组数' },
]);

export function toStringSet(value) {
  if (value instanceof Set) return new Set(Array.from(value, (v) => String(v)));
  if (Array.isArray(value)) return new Set(value.filter((v) => v != null && v !== '').map(String));
  return new Set();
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
  const selectedSet = selectedNames ? toStringSet(selectedNames) : new Set();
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
