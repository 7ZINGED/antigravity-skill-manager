import { z } from 'zod';
import { fsPathToFileUri } from './state.mjs';

const ToggleAuxPaneResultSchema = z.object({ isError: z.boolean().optional() }).passthrough();
const CONTEXT_CONTENT_MAX_CHARS = 12000;

function readTextContent(res) {
  if (!Array.isArray(res?.content)) return '';
  return res.content
    .map((item) => (typeof item?.text === 'string' ? item.text : ''))
    .filter(Boolean)
    .join('\n');
}

export function buildToolError(res, fallbackMessage = '操作失败') {
  const sc = res?.structuredContent && typeof res.structuredContent === 'object'
    ? res.structuredContent
    : null;
  const errObj = sc?.error && typeof sc.error === 'object' ? sc.error : null;
  const rawText = readTextContent(res).trim();
  let textMessage = rawText;
  if (rawText.startsWith('{')) {
    try {
      const parsed = JSON.parse(rawText);
      if (parsed?.error?.message) textMessage = String(parsed.error.message);
    } catch {
      // Keep non-JSON text message.
    }
  }
  const serverMessage = String(errObj?.message || textMessage || fallbackMessage);
  const code = errObj?.code || (sc?.code ? String(sc.code) : '');
  const err = new Error(code ? `[${code}] ${serverMessage}` : serverMessage);
  err.code = code || 'UNKNOWN';
  err.serverMessage = serverMessage;
  err.currentRevision = errObj?.currentRevision ?? sc?.currentRevision;
  err.details = errObj || sc || null;
  return err;
}

export function parseToolResponse(res, fallbackMessage = '操作失败') {
  const sc = res?.structuredContent && typeof res.structuredContent === 'object'
    ? res.structuredContent
    : null;
  if (res?.isError || sc?.ok === false) {
    throw buildToolError(res, fallbackMessage);
  }
  if (sc) return sc;

  const text = readTextContent(res).trim();
  if (text.startsWith('{')) {
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (parsed && typeof parsed === 'object') {
      if (parsed.ok === false) {
        throw buildToolError({ ...res, structuredContent: parsed }, fallbackMessage);
      }
      return parsed;
    }
  }
  return {};
}

export function extractServerState(payload) {
  if (payload && typeof payload === 'object') {
    if (Array.isArray(payload.globalGroups) && Array.isArray(payload.skills)) return payload;
    if (payload.state && typeof payload.state === 'object' && Array.isArray(payload.state.globalGroups)) {
      return payload.state;
    }
  }
  return null;
}

export function extractUndoInfo(payload, state = null) {
  const candidates = [
    payload?.undo,
    state?.undoAvailable,
    payload?.undoAvailable,
  ];
  for (const candidate of candidates) {
    if (candidate && typeof candidate === 'object' && typeof candidate.token === 'string' && candidate.token) {
      if (candidate.expiresAt) {
        const ts = Date.parse(candidate.expiresAt);
        if (Number.isFinite(ts) && ts <= Date.now()) continue;
      }
      return candidate;
    }
  }
  return null;
}

export function isRevisionConflict(err) {
  const code = err?.code || '';
  if (code === 'REVISION_CONFLICT' || code === 'EXTERNAL_CONFLICT') return true;
  const msg = String(err?.serverMessage || err?.message || '');
  return /revision|版本冲突|并发修改/i.test(msg);
}

export function createKeyedExecutor() {
  const keyChains = new Map();
  let globalTail = Promise.resolve();

  return {
    run(key, task, { serializeGlobal = true } = {}) {
      const k = String(key || 'default');
      const prev = keyChains.get(k) || Promise.resolve();

      const invoke = () => {
        if (!serializeGlobal) return Promise.resolve().then(() => task());
        const next = globalTail.then(() => task(), () => task());
        globalTail = next.catch(() => {});
        return next;
      };

      const result = prev.then(invoke, invoke);
      const settled = result.then(() => {}, () => {});
      keyChains.set(k, settled);
      settled.then(() => {
        if (keyChains.get(k) === settled) keyChains.delete(k);
      });
      return result;
    },
  };
}

export function createApi(app) {
  async function callTool(name, args = {}, fallbackMessage = '操作失败') {
    if (!app || typeof app.callServerTool !== 'function') {
      throw new Error('MCP App 尚未连接');
    }
    const res = await app.callServerTool({ name, arguments: args });
    return parseToolResponse(res, fallbackMessage);
  }

  return {
    callTool,
    getState({ refresh = false } = {}) {
      return callTool('sm_get_state', { refresh: Boolean(refresh) }, '读取状态失败');
    },
    applyOps(args) {
      return callTool('sm_apply_ops', args, '写入配置失败');
    },
    undo({ token, expectedRevision, allowJump } = {}) {
      const args = {};
      if (token) args.token = token;
      if (typeof expectedRevision === 'number') args.expectedRevision = expectedRevision;
      if (allowJump) args.allowJump = true;
      return callTool('sm_undo', args, '撤销失败');
    },
    autoClassify({ dryRun = true, assignments } = {}) {
      const args = { dryRun: Boolean(dryRun) };
      if (Array.isArray(assignments)) args.assignments = assignments;
      return callTool('sm_auto_classify_ungrouped', args, '自动归类失败');
    },
    cleanupLegacy({ names = [] } = {}) {
      return callTool('sm_cleanup_legacy_skills', { names }, '清理旧目录失败');
    },
    restoreLegacyTrash({ id } = {}) {
      return callTool('sm_restore_legacy_trash', { id }, '恢复失败');
    },
    previewCompiledConfig({ scope = 'global', projectPath } = {}) {
      const args = { scope };
      if (scope === 'project' && projectPath) args.projectPath = projectPath;
      return callTool('sm_preview_compiled_config', args, '编译预览失败');
    },
    previewSkill({ name, maxChars } = {}) {
      const args = { name };
      if (typeof maxChars === 'number' && maxChars > 0) args.maxChars = maxChars;
      return callTool('sm_preview_skill', args, '读取 SKILL.md 失败');
    },
    addProject({ path, name } = {}) {
      const args = { path };
      if (name && String(name).trim()) args.name = String(name).trim();
      return callTool('sm_add_project', args, '添加项目失败');
    },
    removeProject({ path, removeSkillsJson = false } = {}) {
      return callTool(
        'sm_remove_project',
        { path, removeSkillsJson: Boolean(removeSkillsJson) },
        '移除项目失败',
      );
    },
    setProjectGitExclude({ projectPath, gitExclude } = {}) {
      return callTool(
        'sm_set_project_git_exclude',
        { projectPath, gitExclude: Boolean(gitExclude) },
        '更新 Git 排除偏好失败',
      );
    },
    rollbackManagedFiles({ dryRun = true } = {}) {
      return callTool(
        'sm_rollback_managed_files',
        { dryRun: dryRun !== false },
        dryRun !== false ? '预演回滚计划失败' : '回滚托管文件失败',
      );
    },
    checkUpdate() {
      return callTool('sm_check_update', {}, '检查更新失败');
    },
    applyUpdate() {
      return callTool('sm_apply_update', {}, '更新插件失败');
    },
    async openFileInHost(fsPath) {
      const uri = fsPathToFileUri(fsPath);
      if (!uri) return { ok: false, unsupported: false, reason: '无效的文件路径' };
      if (!app || typeof app.request !== 'function') {
        return { ok: false, unsupported: true, reason: '当前宿主不支持侧栏打开文件' };
      }
      try {
        const res = await app.request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri },
          },
          ToggleAuxPaneResultSchema,
        );
        if (res?.isError) {
          return { ok: false, unsupported: false, reason: '当前视图无法在编辑器侧栏打开文件' };
        }
        return { ok: true };
      } catch (err) {
        const code = err?.code;
        if (code === -32601) {
          return { ok: false, unsupported: true, reason: '当前宿主不支持在编辑器中打开文件' };
        }
        return { ok: false, unsupported: false, reason: String(err?.message || err) };
      }
    },
    async attachSkillToContext({ name, path: filePath, content } = {}) {
      if (!app || typeof app.updateModelContext !== 'function') {
        throw new Error('当前视图不支持附加到对话上下文');
      }
      const skillName = String(name || '').trim() || 'skill';
      const body = String(content || '');
      const clipped = body.length > CONTEXT_CONTENT_MAX_CHARS
        ? `${body.slice(0, CONTEXT_CONTENT_MAX_CHARS)}\n\n...(内容已截断)`
        : body;
      const text = `Skill: ${skillName}${filePath ? `\nPath: ${filePath}` : ''}\n\n${clipped}`;
      return app.updateModelContext({
        content: [
          {
            type: 'text',
            text,
            _meta: {
              'com.google.antigravity/ui': {
                label: `Skill: ${skillName}`,
                description: filePath || skillName,
              },
            },
          },
        ],
      });
    },
  };
}
