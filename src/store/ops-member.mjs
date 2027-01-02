import {
  MAX_BUDGET_WARN_PERCENT,
  MIN_BUDGET_WARN_PERCENT,
  VALID_MODEL_TOOL_VISIBILITIES,
} from './constants.mjs';
import {
  StoreError,
  arraysEqual,
  dedupePreserveOrder,
  normalizeFsPath,
  setEquals,
  uniqueSorted,
} from './fs-utils.mjs';
import {
  assertBoolean,
  assertIdField,
  assertSkillName,
  buildWarningsForSkills,
  resolveGroupTarget,
  resolveProjectEntry,
} from './ops-context.mjs';
import {
  globalEnabledSkillSetOf,
  presentSetOf,
  projectMergedSkillSetOf,
} from './state-model.mjs';

function markMembershipCompile(state, scope, projKey, groupId, presentChanged, ctx) {
  if (scope === 'global') {
    if (presentChanged) {
      ctx.compileGlobal = true;
      for (const [key, cfg] of Object.entries(state.projects || {})) {
        if (dedupePreserveOrder(cfg.enabledGlobalGroupIds).includes(groupId)) {
          ctx.markProjectCompile(key);
        }
      }
    }
  } else {
    ctx.affectedProjects.add(normalizeFsPath(projKey));
    if (presentChanged) ctx.markProjectCompile(projKey);
  }
}

export function applyMemberOrToggleOp(state, op, ctx, sourceCtx, now) {
  const { nameSet } = sourceCtx;

  switch (op.op) {
    case 'member.set': {
      assertBoolean(op.present, 'present');
      const skill = assertSkillName(op.skill);
      const { scope, projKey, group } = resolveGroupTarget(state, op);
      const has = group.skills.includes(skill);
      if (op.present === has) return true;
      const beforeSkills = group.skills.slice();
      const beforePresent = presentSetOf(group.skills, nameSet);
      if (op.present) {
        group.skills = uniqueSorted([...group.skills, skill]);
        buildWarningsForSkills([skill], nameSet, ctx);
      } else {
        group.skills = group.skills.filter((s) => s !== skill);
      }
      group.updatedAt = now;
      const presentChanged = !setEquals(beforePresent, presentSetOf(group.skills, nameSet));
      ctx.noteMembershipDiff(beforeSkills, group.skills);
      ctx.affectedGroups.add(group.id);
      markMembershipCompile(state, scope, projKey, group.id, presentChanged, ctx);
      return true;
    }

    case 'member.bulk': {
      if (op.add !== undefined && !Array.isArray(op.add)) {
        throw new StoreError('VALIDATION', 'member.bulk 的 add 必须为数组');
      }
      if (op.remove !== undefined && !Array.isArray(op.remove)) {
        throw new StoreError('VALIDATION', 'member.bulk 的 remove 必须为数组');
      }
      const addSkills = (op.add || []).map(assertSkillName);
      const removeSkills = (op.remove || []).map(assertSkillName);
      const { scope, projKey, group } = resolveGroupTarget(state, op);
      const nextSet = new Set(group.skills);
      for (const s of removeSkills) nextSet.delete(s);
      for (const s of addSkills) nextSet.add(s);
      const nextSkills = uniqueSorted(Array.from(nextSet));
      if (arraysEqual(nextSkills, group.skills)) return true;
      const beforeSkills = group.skills.slice();
      const beforePresent = presentSetOf(group.skills, nameSet);
      group.skills = nextSkills;
      group.updatedAt = now;
      for (const s of addSkills) buildWarningsForSkills([s], nameSet, ctx);
      const presentChanged = !setEquals(beforePresent, presentSetOf(group.skills, nameSet));
      ctx.noteMembershipDiff(beforeSkills, group.skills);
      ctx.affectedGroups.add(group.id);
      markMembershipCompile(state, scope, projKey, group.id, presentChanged, ctx);
      return true;
    }

    case 'globalGroup.toggle': {
      assertIdField(op.groupId);
      assertBoolean(op.enabled, 'enabled');
      const group = state.globalGroups.find((g) => g.id === op.groupId);
      if (!group) throw new StoreError('NOT_FOUND', '未找到该全局分组');
      const has = state.globalEnabledGroupIds.includes(op.groupId);
      if (has === op.enabled) return true;
      const beforeSet = globalEnabledSkillSetOf(state, nameSet);
      if (op.enabled) {
        state.globalEnabledGroupIds = [...state.globalEnabledGroupIds, op.groupId];
        if (presentSetOf(group.skills, nameSet).size === 0) {
          ctx.addWarning(`分组为空，不会写入 inherits: ${group.name}`);
        }
      } else {
        state.globalEnabledGroupIds = state.globalEnabledGroupIds.filter((id) => id !== op.groupId);
      }
      ctx.noteSetDiff(beforeSet, globalEnabledSkillSetOf(state, nameSet));
      ctx.affectedGroups.add(op.groupId);
      ctx.compileGlobal = true;
      return true;
    }

    case 'globalGroup.reorder': {
      if (!Array.isArray(op.groupIds)) {
        throw new StoreError('VALIDATION', 'globalGroup.reorder 的 groupIds 必须为数组');
      }
      const seen = new Set();
      for (const id of op.groupIds) {
        assertIdField(id);
        if (seen.has(id)) throw new StoreError('VALIDATION', `groupIds 包含重复项: ${id}`);
        seen.add(id);
      }
      const existingIds = state.globalGroups.map((g) => g.id);
      if (seen.size !== existingIds.length || existingIds.some((id) => !seen.has(id))) {
        throw new StoreError('VALIDATION', 'groupIds 必须恰好包含全部现有全局分组 ID');
      }
      const byId = new Map(state.globalGroups.map((g) => [g.id, g]));
      const newGroups = op.groupIds.map((id) => byId.get(id));
      const enabledSet = new Set(state.globalEnabledGroupIds);
      const newEnabledOrder = op.groupIds.filter((id) => enabledSet.has(id));
      const changed =
        !arraysEqual(existingIds, op.groupIds) ||
        !arraysEqual(state.globalEnabledGroupIds, newEnabledOrder);
      if (!changed) return true;
      state.globalGroups = newGroups;
      state.globalEnabledGroupIds = newEnabledOrder;
      for (const id of op.groupIds) ctx.affectedGroups.add(id);
      ctx.compileGlobal = true;
      return true;
    }

    case 'projectGroup.toggle': {
      const kind = op.kind;
      if (kind !== 'global' && kind !== 'exclusive') {
        throw new StoreError('VALIDATION', `projectGroup.toggle 的 kind 非法: ${String(kind)}`);
      }
      assertIdField(op.groupId);
      assertBoolean(op.enabled, 'enabled');
      if (kind === 'global') {
        const group = state.globalGroups.find((g) => g.id === op.groupId);
        if (!group) throw new StoreError('NOT_FOUND', '未找到该全局分组');
        let proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
        if (!proj) {
          if (!op.enabled) return true;
          proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: true });
        }
        const cfg = proj.cfg;
        if (cfg.enabledGlobalGroupIds.includes(op.groupId) === op.enabled) return true;
        const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
        if (op.enabled) {
          cfg.enabledGlobalGroupIds = [...cfg.enabledGlobalGroupIds, op.groupId];
          if (presentSetOf(group.skills, nameSet).size === 0) {
            ctx.addWarning(`分组为空，不会生效: ${group.name}`);
          }
        } else {
          cfg.enabledGlobalGroupIds = cfg.enabledGlobalGroupIds.filter((id) => id !== op.groupId);
        }
        ctx.noteSetDiff(beforeMerged, projectMergedSkillSetOf(state, cfg, nameSet));
        ctx.affectedGroups.add(op.groupId);
        ctx.affectedProjects.add(normalizeFsPath(proj.key));
        ctx.compileProjects.add(proj.key);
        return true;
      }
      const proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
      if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
      const cfg = proj.cfg;
      const grp = cfg.exclusiveGroups.find((g) => g.id === op.groupId);
      if (!grp) throw new StoreError('NOT_FOUND', '未找到该专属分组');
      if ((grp.enabled !== false) === op.enabled) return true;
      const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
      grp.enabled = op.enabled;
      grp.updatedAt = now;
      if (op.enabled && presentSetOf(grp.skills, nameSet).size === 0) {
        ctx.addWarning(`分组为空，不会生效: ${grp.name}`);
      }
      ctx.noteSetDiff(beforeMerged, projectMergedSkillSetOf(state, cfg, nameSet));
      ctx.affectedGroups.add(op.groupId);
      ctx.affectedProjects.add(normalizeFsPath(proj.key));
      ctx.compileProjects.add(proj.key);
      return true;
    }

    case 'settings.tokenBudget': {
      const n = op.tokenBudget;
      if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) {
        throw new StoreError('VALIDATION', `tokenBudget 必须为正数: ${String(op.tokenBudget)}`);
      }
      const clean = Math.floor(n);
      if (clean <= 0) throw new StoreError('VALIDATION', `tokenBudget 必须为正数: ${String(op.tokenBudget)}`);
      if (state.tokenBudget === clean) return true;
      state.tokenBudget = clean;
      ctx.defaultLabel = '更新 Token 预算';
      return true;
    }

    case 'settings.modelToolVisibility': {
      if (typeof op.visibility !== 'string' || !VALID_MODEL_TOOL_VISIBILITIES.includes(op.visibility)) {
        throw new StoreError(
          'VALIDATION',
          `visibility 必须为 ${VALID_MODEL_TOOL_VISIBILITIES.join(' / ')}: ${String(op.visibility)}`
        );
      }
      if (state.modelToolVisibility === op.visibility) return true;
      state.modelToolVisibility = op.visibility;
      ctx.defaultLabel = '更新 AI 工具可见性';
      return true;
    }

    case 'settings.budgetWarnPercent': {
      const n = op.budgetWarnPercent;
      if (
        typeof n !== 'number' ||
        !Number.isFinite(n) ||
        !Number.isInteger(n) ||
        n < MIN_BUDGET_WARN_PERCENT ||
        n > MAX_BUDGET_WARN_PERCENT
      ) {
        throw new StoreError(
          'VALIDATION',
          `budgetWarnPercent 必须为 ${MIN_BUDGET_WARN_PERCENT} 到 ${MAX_BUDGET_WARN_PERCENT} 之间的整数: ${String(op.budgetWarnPercent)}`
        );
      }
      if (state.budgetWarnPercent === n) return true;
      state.budgetWarnPercent = n;
      ctx.defaultLabel = '更新预算预警阈值';
      return true;
    }

    case 'settings.defaultProjectGitExclude': {
      const enabled = assertBoolean(op.enabled, 'enabled');
      if ((state.defaultProjectGitExclude !== false) === enabled) return true;
      state.defaultProjectGitExclude = enabled;
      ctx.defaultLabel = enabled ? '开启新项目默认 Git 排除' : '关闭新项目默认 Git 排除';
      return true;
    }

    default:
      return false;
  }
}
