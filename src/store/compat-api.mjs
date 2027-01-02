import fs from 'node:fs';
import path from 'node:path';
import { StoreError, normalizeFsPath } from './fs-utils.mjs';
import { assertSkillName, resolveGroupTarget } from './ops-context.mjs';
import { applyOpsOnState } from './ops-engine.mjs';
import { findStateProjectKey } from './state-model.mjs';

export function createCompatApi({ runWriteTransaction, compiler }) {
  const legacyResp = (res) => ({ ...res.state, ok: true, revision: res.revision, state: res.state });
  const legacyApply = (ops, label) =>
    legacyResp(runWriteTransaction({ label, mutate: (s, c) => applyOpsOnState(s, ops, c) }));

  function createGroup(args = {}) {
    return legacyApply(
      [
        {
          op: 'group.create',
          scope: args.scope || 'global',
          projectPath: args.projectPath,
          name: args.name,
          description: args.description === undefined ? '' : args.description,
          color: args.color,
          skills: args.skills || [],
        },
      ],
      '新建分组'
    );
  }

  function updateGroup(args = {}) {
    const res = runWriteTransaction({
      label: '更新分组',
      mutate: (state, ctx) => {
        const scope = args.scope || 'global';
        const metaOp = { op: 'group.update', scope, projectPath: args.projectPath, groupId: args.groupId };
        if (args.name !== undefined) metaOp.name = args.name;
        if (args.description !== undefined) metaOp.description = args.description;
        if (args.color !== undefined) metaOp.color = args.color;
        const ops = [metaOp];
        if (args.skills !== undefined) {
          if (!Array.isArray(args.skills)) throw new StoreError('VALIDATION', 'skills 必须为字符串数组');
          const nextSkills = args.skills.map(assertSkillName);
          const { group } = resolveGroupTarget(state, {
            op: 'group.update',
            scope,
            projectPath: args.projectPath,
            groupId: args.groupId,
          });
          const current = new Set(group.skills);
          const desired = new Set(nextSkills);
          const add = Array.from(desired).filter((s) => !current.has(s));
          const remove = Array.from(current).filter((s) => !desired.has(s));
          if (add.length || remove.length) {
            ops.push({ op: 'member.bulk', scope, projectPath: args.projectPath, groupId: args.groupId, add, remove });
          }
        }
        applyOpsOnState(state, ops, ctx);
      },
    });
    return legacyResp(res);
  }

  function deleteGroup(args = {}) {
    return legacyApply(
      [{ op: 'group.delete', scope: args.scope || 'global', projectPath: args.projectPath, groupId: args.groupId }],
      '删除分组'
    );
  }

  function toggleGlobalGroup(args = {}) {
    return legacyApply(
      [{ op: 'globalGroup.toggle', groupId: args.groupId, enabled: args.enabled }],
      '开关全局分组'
    );
  }

  function toggleProjectGroup(args = {}) {
    if (args.groupType !== 'global' && args.groupType !== 'exclusive') {
      throw new StoreError('VALIDATION', `groupType 必须为 global 或 exclusive: ${String(args.groupType)}`);
    }
    return legacyApply(
      [
        {
          op: 'projectGroup.toggle',
          projectPath: args.projectPath,
          kind: args.groupType,
          groupId: args.groupId,
          enabled: args.enabled,
        },
      ],
      '开关项目分组'
    );
  }

  function addProject(args = {}) {
    return legacyResp(
      runWriteTransaction({
        label: '添加项目',
        mutate: (state, ctx) => {
          if (typeof args.path !== 'string' || !args.path.trim()) {
            throw new StoreError('VALIDATION', '项目路径不能为空');
          }
          const normPath = normalizeFsPath(args.path);
          if (!normPath) throw new StoreError('VALIDATION', '无效的项目路径');
          let stat = null;
          try {
            stat = fs.statSync(normPath);
          } catch {
            stat = null;
          }
          if (!stat) throw new StoreError('PROJECT_MISSING', `目录不存在: ${normPath}`);
          if (!stat.isDirectory()) throw new StoreError('PROJECT_MISSING', `路径不是文件夹: ${normPath}`);
          const cleanName = typeof args.name === 'string' ? args.name.trim() : '';
          const existingKey = findStateProjectKey(state, normPath);
          if (existingKey) {
            const cfg = state.projects[existingKey];
            if (cleanName && cfg.name !== cleanName) cfg.name = cleanName;
            if (!cfg.manual) cfg.manual = true;
          } else {
            state.projects[normPath] = {
              name: cleanName || path.basename(normPath) || normPath,
              manual: true,
              enabledGlobalGroupIds: [],
              gitExclude: state.defaultProjectGitExclude !== false,
              exclusiveGroups: [],
            };
          }
          ctx.affectedProjects.add(normPath);
        },
      })
    );
  }

  function removeProject(args = {}) {
    const removeSkillsJson = args.removeSkillsJson !== false;
    return legacyResp(
      runWriteTransaction({
        label: removeSkillsJson ? '移除项目并清理配置' : '移除项目（保留图层配置）',
        mutate: (state, ctx) => {
          if (typeof args.path !== 'string' || !args.path.trim()) {
            throw new StoreError('VALIDATION', '项目路径不能为空');
          }
          const key = findStateProjectKey(state, normalizeFsPath(args.path));
          if (!key) return;
          const normPath = normalizeFsPath(key);
          if (!removeSkillsJson) {
            delete state.projects[key];
            ctx.affectedProjects.add(normPath);
            return;
          }
          state.projects[key].enabledGlobalGroupIds = [];
          state.projects[key].exclusiveGroups = [];
          ctx.forceChanged = true;
          ctx.markProjectCompile(key);
          ctx.afterCompileActions.push(() => {
            delete state.projects[key];
            const projDir = compiler.projectLayersDir(normPath);
            if (fs.existsSync(projDir)) {
              try {
                fs.rmSync(projDir, { recursive: true, force: true });
              } catch {
                // ignore
              }
            }
          });
        },
      })
    );
  }

  function setProjectGitExclude(args = {}) {
    const want = Boolean(args.gitExclude);
    return legacyResp(
      runWriteTransaction({
        label: want ? '开启项目 Git 排除' : '关闭项目 Git 排除',
        mutate: (state, ctx) => {
          if (typeof args.projectPath !== 'string' || !args.projectPath.trim()) {
            throw new StoreError('VALIDATION', '项目路径不能为空');
          }
          const normPath = normalizeFsPath(args.projectPath);
          let stat = null;
          try {
            stat = fs.statSync(normPath);
          } catch {
            stat = null;
          }
          const exists = Boolean(stat && stat.isDirectory());
          if (want && !exists) throw new StoreError('PROJECT_MISSING', `项目目录不存在: ${normPath}`);
          const existingKey = findStateProjectKey(state, normPath);
          if (!existingKey) {
            if (!exists) return;
            state.projects[normPath] = {
              name: path.basename(normPath) || normPath,
              manual: false,
              enabledGlobalGroupIds: [],
              gitExclude: want,
              exclusiveGroups: [],
            };
            ctx.affectedProjects.add(normPath);
            if (want) ctx.markProjectCompile(normPath);
            return;
          }
          const cfg = state.projects[existingKey];
          if ((cfg.gitExclude !== false) === want) return;
          cfg.gitExclude = want;
          if (exists) ctx.markProjectCompile(existingKey);
          else if (want) throw new StoreError('PROJECT_MISSING', `项目目录不存在: ${normPath}`);
        },
      })
    );
  }

  return {
    createGroup,
    updateGroup,
    deleteGroup,
    toggleGlobalGroup,
    addProject,
    removeProject,
    toggleProjectGroup,
    setProjectGitExclude,
  };
}
