import fs from 'node:fs';
import path from 'node:path';
import { suggestCategoryForSkill } from '../presets.mjs';
import { AUTO_CLASSIFY_MIN_CONFIDENCE, HEX_COLOR_RE, ID_RE } from './constants.mjs';
import { StoreError, isPlainObject, normalizeFsPath } from './fs-utils.mjs';
import { findStateProjectKey, presentSetOf } from './state-model.mjs';

export function emptyEffects() {
  return { added: [], removed: [], tokensDelta: 0, created: [] };
}

export function createTransactionContext(prevState, nextState, sourceCtx) {
  return {
    prevState,
    nextState,
    sourceCtx,
    warnings: [],
    created: [],
    affectedGroups: new Set(),
    affectedProjects: new Set(),
    compileGlobal: false,
    compileProjects: new Set(),
    afterCompileActions: [],
    netSkillDelta: new Map(),
    defaultLabel: '修改配置',
    forceChanged: false,
    addWarning(message) {
      if (message && !this.warnings.includes(message)) this.warnings.push(message);
    },
    noteSkillDelta(name, delta) {
      this.netSkillDelta.set(name, (this.netSkillDelta.get(name) || 0) + delta);
    },
    noteSetDiff(beforeSet, afterSet) {
      for (const name of afterSet) {
        if (!beforeSet.has(name)) this.noteSkillDelta(name, 1);
      }
      for (const name of beforeSet) {
        if (!afterSet.has(name)) this.noteSkillDelta(name, -1);
      }
    },
    noteMembershipDiff(beforeSkills, afterSkills) {
      const nameSet = this.sourceCtx.nameSet;
      this.noteSetDiff(presentSetOf(beforeSkills, nameSet), presentSetOf(afterSkills, nameSet));
    },
    markProjectCompile(key) {
      if (!key) return;
      this.compileProjects.add(key);
      this.affectedProjects.add(normalizeFsPath(key));
    },
    buildEffects() {
      const tokenMap = this.sourceCtx.tokenMap;
      const added = [];
      const removed = [];
      let tokensDelta = 0;
      for (const [name, delta] of this.netSkillDelta.entries()) {
        if (delta > 0) {
          added.push(name);
          tokensDelta += tokenMap.get(name) || 0;
        } else if (delta < 0) {
          removed.push(name);
          tokensDelta -= tokenMap.get(name) || 0;
        }
      }
      added.sort((a, b) => a.localeCompare(b));
      removed.sort((a, b) => a.localeCompare(b));
      return { added, removed, tokensDelta, created: this.created.slice() };
    },
  };
}

export function assertIdField(id, label = '分组 ID') {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    throw new StoreError('VALIDATION', `非法${label}: ${String(id)}`);
  }
  return id;
}

export function assertScope(scope, opName) {
  if (scope !== 'global' && scope !== 'project') {
    throw new StoreError('VALIDATION', `${opName} 的 scope 非法: ${String(scope)}`);
  }
}

export function resolveGroupTarget(state, { op, scope, projectPath, groupId }) {
  assertScope(scope, op || 'group');
  assertIdField(groupId);
  if (scope === 'project') {
    const proj = resolveProjectEntry(state, projectPath, { createIfMissing: false });
    if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
    const list = proj.cfg.exclusiveGroups;
    const group = list.find((g) => g.id === groupId);
    if (!group) throw new StoreError('NOT_FOUND', '未找到该专属分组');
    return { scope, projKey: proj.key, group, list };
  }
  const list = state.globalGroups;
  const group = list.find((g) => g.id === groupId);
  if (!group) throw new StoreError('NOT_FOUND', '未找到该全局分组');
  return { scope, projKey: null, group, list };
}

export function assertHexColor(color) {
  if (typeof color !== 'string' || !HEX_COLOR_RE.test(color.trim())) {
    throw new StoreError('VALIDATION', `非法颜色值（需为 #RRGGBB）: ${String(color)}`);
  }
  return color.trim();
}

export function assertSkillName(skill) {
  if (typeof skill !== 'string' || !skill.trim()) {
    throw new StoreError('VALIDATION', `非法 Skill 名称: ${String(skill)}`);
  }
  return skill.trim();
}

export function assertBoolean(value, label) {
  if (typeof value !== 'boolean') {
    throw new StoreError('VALIDATION', `${label} 必须为布尔值`);
  }
  return value;
}

export function cleanRequiredName(value, label = '分组名称') {
  if (typeof value !== 'string' || !value.trim()) {
    throw new StoreError('VALIDATION', `${label}不能为空`);
  }
  return value.trim();
}

export function resolveProjectEntry(state, projectPath, { createIfMissing = false } = {}) {
  if (typeof projectPath !== 'string' || !projectPath.trim()) {
    throw new StoreError('VALIDATION', '项目路径不能为空');
  }
  const normPath = normalizeFsPath(projectPath);
  if (!normPath) throw new StoreError('VALIDATION', '无效的项目路径');
  const existingKey = findStateProjectKey(state, normPath);
  if (existingKey) {
    return {
      key: existingKey,
      cfg: state.projects[existingKey],
      created: false,
      normPath: normalizeFsPath(existingKey),
    };
  }
  let stat = null;
  try {
    stat = fs.statSync(normPath);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isDirectory()) {
    throw new StoreError('PROJECT_MISSING', `项目目录不存在: ${normPath}`, { retryable: false });
  }
  if (!createIfMissing) return null;
  const cfg = {
    name: path.basename(normPath) || normPath,
    manual: false,
    enabledGlobalGroupIds: [],
    gitExclude: state.defaultProjectGitExclude !== false,
    exclusiveGroups: [],
  };
  state.projects[normPath] = cfg;
  return { key: normPath, cfg, created: true, normPath };
}

export function buildWarningsForSkills(skills, nameSet, ctx) {
  for (const s of skills) {
    if (!nameSet.has(s)) ctx.addWarning(`Skill 不存在于源目录: ${s}`);
  }
}

export function computeAutoClassifyPlan(state, sourceCtx, assignments, { forWrite = false } = {}) {
  const { scan, nameSet } = sourceCtx;
  const assigned = new Set();
  for (const g of state.globalGroups) {
    for (const s of g.skills || []) assigned.add(s);
  }
  const groupMap = new Map(state.globalGroups.map((g) => [g.id, g]));
  const groupIds = new Set(groupMap.keys());
  const ungrouped = scan.skills.filter((s) => !assigned.has(s.name));
  const ungroupedValid = ungrouped.filter((s) => s.valid === true);
  const skippedInvalid = ungrouped
    .filter((s) => s.valid !== true)
    .map((s) => ({ name: s.name, issue: s.issue || '无效 Skill' }));
  const suggestions = ungroupedValid.map((s) => {
    const sug = suggestCategoryForSkill(s.name, s.description, groupIds);
    return {
      name: s.name,
      suggestedGroupId: sug.suggestedGroupId,
      confidence: sug.confidence,
      reason: sug.reason,
    };
  });
  const suggestedCount = suggestions.filter(
    (item) => item.suggestedGroupId && groupIds.has(item.suggestedGroupId)
  ).length;
  const unmatchedCount = ungroupedValid.length - suggestedCount;
  const summary = {
    totalUngrouped: ungrouped.length,
    suggestedCount,
    unmatchedCount,
    invalidCount: skippedInvalid.length,
  };
  if (!forWrite) {
    return { suggestions, skippedInvalid, summary };
  }
  const targetMap = new Map();
  const validUngroupedSet = new Set(ungroupedValid.map((s) => s.name));
  if (Array.isArray(assignments)) {
    for (const assignment of assignments) {
      if (!isPlainObject(assignment)) continue;
      const name = typeof assignment.name === 'string' ? assignment.name.trim() : '';
      const gid = typeof assignment.groupId === 'string' ? assignment.groupId.trim() : '';
      if (!name || !ID_RE.test(gid) || !groupMap.has(gid) || !nameSet.has(name)) continue;
      if (!validUngroupedSet.has(name)) continue;
      targetMap.set(name, gid);
    }
  } else {
    for (const item of suggestions) {
      if (
        item.suggestedGroupId &&
        groupMap.has(item.suggestedGroupId) &&
        item.confidence >= AUTO_CLASSIFY_MIN_CONFIDENCE
      ) {
        targetMap.set(item.name, item.suggestedGroupId);
      }
    }
  }
  return { ungrouped, targetMap, groupMap, skippedInvalid, summary, totalUngrouped: ungrouped.length };
}
