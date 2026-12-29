import {
  StoreError,
  dedupePreserveOrder,
  generateUniqueGroupId,
  normalizeFsPath,
  pickDefaultColor,
  uniqueSorted,
} from './fs-utils.mjs';
import {
  assertHexColor,
  assertIdField,
  assertScope,
  assertSkillName,
  buildWarningsForSkills,
  cleanRequiredName,
  resolveGroupTarget,
  resolveProjectEntry,
} from './ops-context.mjs';
import {
  globalEnabledSkillSetOf,
  presentSetOf,
  projectMergedSkillSetOf,
} from './state-model.mjs';

export function applyGroupOp(state, op, opIndex, ctx, sourceCtx, now) {
  const { nameSet } = sourceCtx;

  switch (op.op) {
    case 'group.create': {
      assertScope(op.scope, 'group.create');
      const name = cleanRequiredName(op.name);
      const description =
        op.description === undefined
          ? ''
          : typeof op.description === 'string'
            ? op.description
            : (() => {
                throw new StoreError('VALIDATION', 'description 必须为字符串');
              })();
      const color = op.color === undefined || op.color === null ? null : assertHexColor(op.color);
      if (op.skills !== undefined && !Array.isArray(op.skills)) {
        throw new StoreError('VALIDATION', 'skills 必须为字符串数组');
      }
      const skills = uniqueSorted((op.skills || []).map(assertSkillName));
      buildWarningsForSkills(skills, nameSet, ctx);

      if (op.scope === 'project') {
        const proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: true });
        const cfg = proj.cfg;
        const list = cfg.exclusiveGroups;
        const id = generateUniqueGroupId(name, 'pgrp', new Set(list.map((g) => g.id)));
        const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
        list.push({
          id,
          name,
          description,
          color: color || pickDefaultColor(list.length, 2),
          enabled: true,
          skills,
          updatedAt: now,
        });
        ctx.noteSetDiff(beforeMerged, projectMergedSkillSetOf(state, cfg, nameSet));
        ctx.affectedGroups.add(id);
        ctx.created.push({ opIndex, groupId: id, scope: op.scope, projectPath: normalizeFsPath(proj.key) });
        ctx.markProjectCompile(proj.key);
        return true;
      }

      const list = state.globalGroups;
      const id = generateUniqueGroupId(name, 'grp', new Set(list.map((g) => g.id)));
      list.push({
        id,
        name,
        description,
        color: color || pickDefaultColor(list.length, 0),
        skills,
        updatedAt: now,
      });
      ctx.noteSetDiff(new Set(), presentSetOf(skills, nameSet));
      ctx.affectedGroups.add(id);
      ctx.compileGlobal = true;
      ctx.created.push({ opIndex, groupId: id, scope: op.scope, projectPath: null });
      return true;
    }

    case 'group.update': {
      const { projKey, group } = resolveGroupTarget(state, op);
      let changed = false;
      if (op.name !== undefined) {
        const cleanName = cleanRequiredName(op.name);
        if (group.name !== cleanName) {
          group.name = cleanName;
          changed = true;
        }
      }
      if (op.description !== undefined) {
        if (typeof op.description !== 'string') {
          throw new StoreError('VALIDATION', 'description 必须为字符串');
        }
        if (group.description !== op.description) {
          group.description = op.description;
          changed = true;
        }
      }
      if (op.color !== undefined) {
        const cleanColor = assertHexColor(op.color);
        if (group.color !== cleanColor) {
          group.color = cleanColor;
          changed = true;
        }
      }
      if (!changed) return true;
      group.updatedAt = now;
      ctx.affectedGroups.add(group.id);
      if (op.scope === 'project' && projKey) ctx.affectedProjects.add(normalizeFsPath(projKey));
      return true;
    }

    case 'group.delete': {
      assertScope(op.scope, 'group.delete');
      assertIdField(op.groupId);
      if (op.scope === 'project') {
        const proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
        if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
        const cfg = proj.cfg;
        const idx = cfg.exclusiveGroups.findIndex((g) => g.id === op.groupId);
        if (idx < 0) throw new StoreError('NOT_FOUND', '未找到该专属分组');
        const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
        const [removedGroup] = cfg.exclusiveGroups.splice(idx, 1);
        ctx.noteSetDiff(beforeMerged, projectMergedSkillSetOf(state, cfg, nameSet));
        ctx.affectedGroups.add(removedGroup.id);
        ctx.affectedProjects.add(normalizeFsPath(proj.key));
        ctx.markProjectCompile(proj.key);
        return true;
      }
      const idx = state.globalGroups.findIndex((g) => g.id === op.groupId);
      if (idx < 0) throw new StoreError('NOT_FOUND', '未找到该全局分组');
      const referencingKeys = [];
      for (const [key, cfg] of Object.entries(state.projects || {})) {
        if (dedupePreserveOrder(cfg.enabledGlobalGroupIds).includes(op.groupId)) referencingKeys.push(key);
      }
      const beforeGlobal = globalEnabledSkillSetOf(state, nameSet);
      const beforeProjSets = new Map();
      for (const key of referencingKeys) {
        beforeProjSets.set(key, projectMergedSkillSetOf(state, state.projects[key], nameSet));
      }
      state.globalGroups.splice(idx, 1);
      state.globalEnabledGroupIds = state.globalEnabledGroupIds.filter((id) => id !== op.groupId);
      for (const cfg of Object.values(state.projects || {})) {
        if (dedupePreserveOrder(cfg.enabledGlobalGroupIds).includes(op.groupId)) {
          cfg.enabledGlobalGroupIds = cfg.enabledGlobalGroupIds.filter((id) => id !== op.groupId);
        }
      }
      ctx.noteSetDiff(beforeGlobal, globalEnabledSkillSetOf(state, nameSet));
      for (const key of referencingKeys) {
        ctx.noteSetDiff(beforeProjSets.get(key), projectMergedSkillSetOf(state, state.projects[key], nameSet));
        ctx.markProjectCompile(key);
      }
      ctx.affectedGroups.add(op.groupId);
      ctx.compileGlobal = true;
      return true;
    }

    case 'group.duplicate': {
      const { projKey, group: source, list } = resolveGroupTarget(state, op);
      const newName = op.name === undefined ? `${source.name} 副本` : cleanRequiredName(op.name);
      const id = generateUniqueGroupId(newName, op.scope === 'project' ? 'pgrp' : 'grp', new Set(list.map((g) => g.id)));
      if (op.scope === 'project') {
        const cfg = state.projects[projKey];
        const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
        list.push({
          id,
          name: newName,
          description: source.description,
          color: source.color,
          enabled: source.enabled !== false,
          skills: source.skills.slice(),
          updatedAt: now,
        });
        ctx.noteSetDiff(beforeMerged, projectMergedSkillSetOf(state, cfg, nameSet));
        ctx.affectedGroups.add(id);
        ctx.created.push({ opIndex, groupId: id, scope: op.scope, projectPath: normalizeFsPath(projKey) });
        ctx.markProjectCompile(projKey);
        return true;
      }
      const newGroup = {
        id,
        name: newName,
        description: source.description,
        color: source.color,
        skills: source.skills.slice(),
        updatedAt: now,
      };
      list.push(newGroup);
      ctx.noteSetDiff(new Set(), presentSetOf(newGroup.skills, nameSet));
      ctx.affectedGroups.add(id);
      ctx.compileGlobal = true;
      ctx.created.push({ opIndex, groupId: id, scope: op.scope, projectPath: null });
      return true;
    }

    case 'group.merge': {
      assertScope(op.scope, 'group.merge');
      assertIdField(op.sourceGroupId, '源分组 ID');
      assertIdField(op.targetGroupId, '目标分组 ID');
      if (op.sourceGroupId === op.targetGroupId) {
        throw new StoreError('VALIDATION', '源分组与目标分组不能相同');
      }
      if (op.scope === 'project') {
        const proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
        if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
        const cfg = proj.cfg;
        const src = cfg.exclusiveGroups.find((g) => g.id === op.sourceGroupId);
        const tgt = cfg.exclusiveGroups.find((g) => g.id === op.targetGroupId);
        if (!src) throw new StoreError('NOT_FOUND', '未找到源分组');
        if (!tgt) throw new StoreError('NOT_FOUND', '未找到目标分组');
        const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
        tgt.skills = uniqueSorted([...(tgt.skills || []), ...(src.skills || [])]);
        tgt.enabled = tgt.enabled !== false || src.enabled !== false;
        tgt.updatedAt = now;
        cfg.exclusiveGroups = cfg.exclusiveGroups.filter((g) => g.id !== src.id);
        ctx.noteSetDiff(beforeMerged, projectMergedSkillSetOf(state, cfg, nameSet));
        ctx.affectedGroups.add(src.id);
        ctx.affectedGroups.add(tgt.id);
        ctx.markProjectCompile(proj.key);
        return true;
      }
      const src = state.globalGroups.find((g) => g.id === op.sourceGroupId);
      const tgt = state.globalGroups.find((g) => g.id === op.targetGroupId);
      if (!src) throw new StoreError('NOT_FOUND', '未找到源分组');
      if (!tgt) throw new StoreError('NOT_FOUND', '未找到目标分组');
      const srcWasEnabled = state.globalEnabledGroupIds.includes(src.id);
      const tgtPresentBefore = presentSetOf(tgt.skills, nameSet);
      const mergedTargetSkills = uniqueSorted([...(tgt.skills || []), ...(src.skills || [])]);
      const tgtPresentAfterMerge = presentSetOf(mergedTargetSkills, nameSet);
      const beforeGlobal = globalEnabledSkillSetOf(state, nameSet);
      const referencingSourceKeys = [];
      const overlayTargetKeys = [];
      for (const [key, cfg] of Object.entries(state.projects || {})) {
        const ids = dedupePreserveOrder(cfg.enabledGlobalGroupIds);
        if (ids.includes(src.id)) referencingSourceKeys.push(key);
        if (ids.includes(tgt.id)) overlayTargetKeys.push(key);
      }
      const affectedKeys = new Set([...referencingSourceKeys, ...overlayTargetKeys]);
      const beforeProjSets = new Map();
      for (const key of affectedKeys) {
        beforeProjSets.set(key, projectMergedSkillSetOf(state, state.projects[key], nameSet));
      }
      tgt.skills = mergedTargetSkills;
      tgt.updatedAt = now;
      state.globalGroups = state.globalGroups.filter((g) => g.id !== src.id);
      const newEnabled = state.globalEnabledGroupIds.filter((id) => id !== src.id);
      if (srcWasEnabled && !newEnabled.includes(tgt.id)) newEnabled.push(tgt.id);
      state.globalEnabledGroupIds = newEnabled;
      for (const key of referencingSourceKeys) {
        const cfg = state.projects[key];
        const ids = dedupePreserveOrder(cfg.enabledGlobalGroupIds);
        cfg.enabledGlobalGroupIds = dedupePreserveOrder(ids.map((id) => (id === src.id ? tgt.id : id)));
      }
      ctx.noteSetDiff(beforeGlobal, globalEnabledSkillSetOf(state, nameSet));
      ctx.noteSetDiff(tgtPresentBefore, tgtPresentAfterMerge);
      for (const key of affectedKeys) {
        const cfg = state.projects[key];
        if (!cfg) continue;
        ctx.noteSetDiff(beforeProjSets.get(key) || new Set(), projectMergedSkillSetOf(state, cfg, nameSet));
        ctx.markProjectCompile(key);
      }
      ctx.affectedGroups.add(src.id);
      ctx.affectedGroups.add(tgt.id);
      ctx.compileGlobal = true;
      return true;
    }

    default:
      return false;
  }
}
