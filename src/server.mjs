import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createSkillManagerStore } from './store.mjs';
import { createPluginUpdater } from './store/updater.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const customAppHtml = process.env.SKILL_MANAGER_APP_HTML?.trim();
const appHtmlPath = customAppHtml
  ? path.resolve(customAppHtml)
  : path.join(rootDir, 'dist', 'app.html');

const APP_URI = 'ui://skill-manager/app.html';
const APP_MIME = 'text/html;profile=mcp-app';
const APP_ONLY_META = { ui: { visibility: ['app'] } };
const BOTH_META = { ui: { visibility: ['app', 'model'] } };
const PREVIEW_TEXT_LIMIT = 4096;

function metaForTier(tier, visibilityMode) {
  if (tier === 'app-only') return APP_ONLY_META;
  if (tier === 'readonly') {
    return visibilityMode === 'readonly' || visibilityMode === 'all' ? BOTH_META : APP_ONLY_META;
  }
  return visibilityMode === 'all' ? BOTH_META : APP_ONLY_META;
}

function parseDataDirArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      return arg.slice('--data-dir='.length);
    }
    if (arg === '--data-dir' && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return undefined;
}

const dataDir = parseDataDirArg(process.argv.slice(2));
const store = createSkillManagerStore({ dataDir });
const updater = createPluginUpdater({ pluginDir: rootDir });
let appliedVisibility = store.getModelToolVisibility();
const managedTools = [];

const server = new McpServer({
  name: 'skill-manager',
  version: '1.0.0',
});

function syncToolVisibilities(nextMode) {
  if (nextMode !== 'off' && nextMode !== 'readonly' && nextMode !== 'all') return;
  if (nextMode === appliedVisibility) return;
  appliedVisibility = nextMode;
  for (const item of managedTools) {
    const desired = metaForTier(item.tier, nextMode);
    if (desired !== item.currentMeta) {
      item.currentMeta = desired;
      item.handle.update({ _meta: desired });
    }
  }
}

let appHtmlCache = null;

function readAppHtmlCached() {
  const st = fs.statSync(appHtmlPath);
  if (appHtmlCache && appHtmlCache.mtimeMs === st.mtimeMs && appHtmlCache.size === st.size) {
    return appHtmlCache.text;
  }
  const text = fs.readFileSync(appHtmlPath, 'utf8');
  appHtmlCache = { mtimeMs: st.mtimeMs, size: st.size, text };
  return text;
}

server.registerResource(
  'skill-manager-ui',
  APP_URI,
  {
    title: 'Skill 分组管理面板',
    description: '管理 ~/.cc-switch/skills 的分组与跨项目叠加界面',
    mimeType: APP_MIME,
    _meta: { ui: { prefersBorder: false } },
  },
  async (uri) => {
    const html = readAppHtmlCached();
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: APP_MIME,
          text: html,
        },
      ],
    };
  }
);

server.registerTool(
  'skill_manager_panel',
  {
    title: 'Skill 分组管理',
    description: '打开 Skill 分组管理面板，管理 ~/.cc-switch/skills 虚拟分组、跨项目叠加与上下文 Token 占用。',
    inputSchema: {
      tab: z.enum(['global', 'projects', 'library']).optional(),
      projectPath: z.string().optional(),
    },
    _meta: {
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'global', title: 'Skill 分组管理' },
          { type: 'aux_pane', title: 'Skill 分组管理', hideFloatingComposer: true },
        ],
      },
    },
  },
  async (args = {}) => {
    const initialTab = args?.tab || 'global';
    const initialProjectPath = args?.projectPath || null;
    return {
      content: [
        {
          type: 'text',
          text: `已打开 Skill 分组管理面板（默认标签页：${initialTab}）。`,
        },
      ],
      structuredContent: {
        initialTab,
        initialProjectPath,
      },
    };
  }
);

function summarizeState(state, { includeSkillNames = false } = {}) {
  const summary = {
    ok: Boolean(state?.ok ?? true),
    revision: state?.revision,
    mode: state?.mode,
    recovery: state?.recovery ?? null,
    tokenBudget: state?.tokenBudget,
    budgetWarnPercent: state?.budgetWarnPercent,
    defaultProjectGitExclude: state?.defaultProjectGitExclude,
    modelToolVisibility: state?.modelToolVisibility,
    effectiveModelToolVisibility: state?.effectiveModelToolVisibility,
    undoAvailable: state?.undoAvailable ?? null,
    undoCount: Array.isArray(state?.undoHistory)
      ? state.undoHistory.length
      : state?.undoAvailable
        ? 1
        : 0,
    sourceStatus: state?.sourceStatus,
    globalEnabledGroupIds: state?.globalEnabledGroupIds,
    globalGroups: (state?.globalGroups || []).map((g) => ({
      id: g.id,
      name: g.name,
      color: g.color,
      enabled: g.enabled,
      skillCount: g.skillCount,
      missingCount: g.missingCount,
      tokens: g.tokens,
      netAddCount: g.netAddCount,
      netAddTokens: g.netAddTokens,
      usedByProjectCount: g.usedByProjectCount,
    })),
    projects: (state?.projects || []).map((p) => ({
      path: p.path,
      name: p.name,
      exists: p.exists,
      isGitRepo: p.isGitRepo,
      gitExclude: p.gitExclude,
      gitExcluded: p.gitExcluded,
      hasSkillsJson: p.hasSkillsJson,
      enabledGlobalGroupIds: p.enabledGlobalGroupIds,
      exclusiveGroups: (p.exclusiveGroups || []).map((eg) => ({
        id: eg.id,
        name: eg.name,
        enabled: eg.enabled,
        skillCount: eg.skillCount,
        missingCount: eg.missingCount,
        tokens: eg.tokens,
      })),
      external: p.external,
      stats: p.stats,
    })),
    legacyCount: Array.isArray(state?.legacySkills) ? state.legacySkills.length : 0,
    trashCount: Array.isArray(state?.trashItems) ? state.trashItems.length : 0,
    ungroupedSkills: (state?.skills || [])
      .filter((s) => !s.groupIds || s.groupIds.length === 0)
      .map((s) => s.name),
  };
  if (includeSkillNames) {
    summary.availableSkillNames = (state?.skills || []).map((s) => s.name);
  }
  return summary;
}

function formatPreviewSkillText(result) {
  if (!result || !result.exists) {
    return `${result?.name || ''}: SKILL.md 不存在 (${result?.path || ''})`.slice(0, PREVIEW_TEXT_LIMIT);
  }
  const head = `Path: ${result.path}\nName: ${result.name}\nTruncated: ${Boolean(result.truncated)}\n\n`;
  const body = String(result.content || '');
  const budget = Math.max(0, PREVIEW_TEXT_LIMIT - head.length);
  let snippet = body.slice(0, budget);
  if (body.length > budget) {
    const marker = '\n...(摘要已截断)';
    if (budget > marker.length) snippet = body.slice(0, budget - marker.length) + marker;
    else snippet = snippet.slice(0, budget);
  }
  return (head + snippet).slice(0, PREVIEW_TEXT_LIMIT);
}

const SUMMARY_META_KEYS = [
  'ok',
  'dryRun',
  'baseRevision',
  'revision',
  'noOp',
  'effects',
  'undo',
  'warnings',
  'classifiedCount',
  'skippedCount',
  'removed',
  'trashed',
  'errors',
  'restoredName',
  'restoredLabel',
  'preview',
  'suggestions',
  'skippedInvalid',
  'summary',
  'targetPath',
  'externalInheritsCount',
  'externalEntriesCount',
  'hasChanges',
  'global',
  'projects',
  'totals',
  'name',
  'exists',
  'path',
  'truncated',
];

function formatModelSummary(toolName, result) {
  if (!result || typeof result !== 'object') return 'ok';
  if (toolName === 'sm_preview_skill') {
    return formatPreviewSkillText(result);
  }
  if (toolName === 'sm_get_state') {
    return JSON.stringify(summarizeState(result, { includeSkillNames: true }));
  }
  const out = {};
  for (const key of SUMMARY_META_KEYS) {
    if (result[key] !== undefined) out[key] = result[key];
  }
  if (toolName === 'sm_preview_compiled_config' && result.plannedJson) {
    out.plannedInherits = Array.isArray(result.plannedJson.inherits)
      ? result.plannedJson.inherits.map((item) => item?.path)
      : [];
    out.plannedEntriesCount = Array.isArray(result.plannedJson.entries) ? result.plannedJson.entries.length : 0;
  }
  const stateObj =
    result.state && Array.isArray(result.state.globalGroups)
      ? result.state
      : Array.isArray(result.globalGroups)
        ? result
        : null;
  if (stateObj) {
    out.state = summarizeState(stateObj, { includeSkillNames: false });
  }
  if (Object.keys(out).length === 0) {
    return JSON.stringify(result).slice(0, PREVIEW_TEXT_LIMIT);
  }
  return JSON.stringify(out);
}

function buildErrorPayload(err) {
  const rawCode = typeof err?.code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(err.code) ? err.code : 'WRITE_FAILED';
  const message = String(err?.message || err);
  const error = { code: rawCode, message };
  if (typeof err?.currentRevision === 'number') error.currentRevision = err.currentRevision;
  if (err?.backupPath !== undefined && err?.backupPath !== null) error.backupPath = err.backupPath;
  if (err?.retryable !== undefined) error.retryable = Boolean(err.retryable);
  return { ok: false, error };
}

function registerManagedTool(name, title, description, inputSchema, handler, tier = 'write') {
  const initialMeta = metaForTier(tier, appliedVisibility);
  const handle = server.registerTool(
    name,
    {
      title,
      description,
      inputSchema,
      _meta: initialMeta,
    },
    async (args = {}) => {
      try {
        const result = await handler(args);
        const nextVis =
          result?.effectiveModelToolVisibility || result?.state?.effectiveModelToolVisibility;
        if (nextVis) syncToolVisibilities(nextVis);
        return {
          content: [{ type: 'text', text: formatModelSummary(name, result) }],
          structuredContent: result,
        };
      } catch (err) {
        const payload = buildErrorPayload(err);
        return {
          isError: true,
          content: [{ type: 'text', text: payload.error.message }],
          structuredContent: payload,
        };
      }
    }
  );
  managedTools.push({ handle, tier, currentMeta: initialMeta });
}

// --- v2 contract tools ---

registerManagedTool(
  'sm_get_state',
  '获取管理面板状态',
  '读取全部 Skill、全局分组、项目列表、外部配置透视、回收站与只读恢复状态',
  {
    refresh: z.boolean().optional(),
  },
  (args) => store.getStateAsync({ refresh: Boolean(args.refresh) }),
  'readonly'
);

registerManagedTool(
  'sm_apply_ops',
  '批量应用事务操作',
  '支持 member.set/member.bulk/globalGroup.toggle/globalGroup.reorder/projectGroup.toggle/group.create/group.update/group.delete/group.duplicate/group.merge/settings.tokenBudget/settings.budgetWarnPercent/settings.defaultProjectGitExclude/settings.modelToolVisibility，可选 dryRun 预览与 requestId 幂等',
  {
    requestId: z.string().optional(),
    expectedRevision: z.number().optional(),
    dryRun: z.boolean().optional(),
    label: z.string().optional(),
    ops: z.array(z.any()),
  },
  (args) => store.applyOps(args),
  'write'
);

registerManagedTool(
  'sm_undo',
  '撤销事务快照',
  '按撤销令牌与 expectedRevision 回滚最近一步或指定快照（allowJump=true 时连同后续中间快照一并弹出）',
  {
    token: z.string().optional(),
    expectedRevision: z.number().optional(),
    allowJump: z.boolean().optional(),
  },
  (args) => store.undo(args),
  'write'
);

registerManagedTool(
  'sm_auto_classify_ungrouped',
  '自动归类未分组项',
  '按加权关键词对 valid 的未分组 Skill 生成建议；dryRun=true 仅预览，执行时支持用户微调后的 assignments',
  {
    dryRun: z.boolean().optional(),
    assignments: z
      .array(
        z.object({
          name: z.string(),
          groupId: z.string(),
        })
      )
      .optional(),
  },
  (args) => store.autoClassifyUngrouped(args),
  'write'
);

registerManagedTool(
  'sm_cleanup_legacy_skills',
  '清理旧版直连目录',
  '分级清理 ~/.gemini/config/skills/ 中确认的残留目录：重复/临时直删（链接仅 unlink），local-only 移入回收站保留 30 天',
  {
    names: z.array(z.string()),
  },
  (args) => store.cleanupLegacySkills(args),
  'app-only'
);

registerManagedTool(
  'sm_restore_legacy_trash',
  '恢复回收站 Skill',
  '从回收站恢复 30 天内移入的 local-only 旧版 Skill 目录',
  {
    id: z.string().min(1),
  },
  (args) => store.restoreLegacyTrash(args),
  'app-only'
);

registerManagedTool(
  'sm_preview_compiled_config',
  '预览编译后的配置',
  '复用真实编译纯函数逻辑，只读返回 global 或 project 的 currentJson/plannedJson 与外部配置计数',
  {
    scope: z.enum(['global', 'project']),
    projectPath: z.string().optional(),
  },
  (args) => store.previewCompiledConfig(args),
  'readonly'
);

registerManagedTool(
  'sm_preview_skill',
  '预览 Skill 内容',
  '只读读取指定 Skill 的 SKILL.md：structuredContent 返回完整内容（最多 65536 字符），对话文本仅返回 ≤4096 字符摘要',
  {
    name: z.string().min(1),
    maxChars: z.number().optional(),
  },
  (args) => store.previewSkill(args),
  'readonly'
);

// --- project lifecycle tools (not covered by sm_apply_ops) ---

registerManagedTool(
  'sm_add_project',
  '添加项目',
  '手动添加本地项目根目录到管理列表',
  {
    path: z.string().min(1),
    name: z.string().optional(),
  },
  (args) => store.addProject(args),
  'write'
);

registerManagedTool(
  'sm_remove_project',
  '移除项目',
  '从列表移除项目并可选清理其受管理的 .agents/skills.json；removeSkillsJson:false 时保留项目专属 layer 目录与配置',
  {
    path: z.string().min(1),
    removeSkillsJson: z.boolean().optional(),
  },
  (args) => store.removeProject(args),
  'write'
);

registerManagedTool(
  'sm_set_project_git_exclude',
  '设置项目 Git 排除',
  '切换是否自动将 .agents/skills.json 写入 .git/info/exclude（自有注释块）',
  {
    projectPath: z.string().min(1),
    gitExclude: z.boolean(),
  },
  (args) => store.setProjectGitExclude(args),
  'write'
);

registerManagedTool(
  'sm_rollback_managed_files',
  '回滚全部托管文件',
  '卸载前预演或无损撤回全局 skill-layers、受托管 skills.json 条目、所有项目的 .agents/.sm-skills/ 与 .git/info/exclude 注释块（强制仅面板可见）',
  {
    dryRun: z.boolean().optional(),
  },
  (args) => store.rollbackManagedFiles({ dryRun: args.dryRun !== false }),
  'app-only'
);

registerManagedTool(
  'sm_check_update',
  '检查插件更新',
  '仅在用户手动触发时查询 GitHub Releases 检查正式版插件是否有新版本（强制仅面板可见）',
  {},
  () => updater.checkUpdate(),
  'app-only'
);

registerManagedTool(
  'sm_apply_update',
  '更新插件',
  '从 GitHub Releases 下载最新发布包并经 SHA-256 校验后原子更新安装目录（强制仅面板可见）',
  {},
  () => updater.applyUpdate(),
  'app-only'
);

const transport = new StdioServerTransport();
await server.connect(transport);

const warmupTimer = setImmediate(() => {
  try {
    readAppHtmlCached();
  } catch {
    // ignore missing dist/app.html during non-UI usage
  }
  void store.warmup().catch(() => {});
});
warmupTimer.unref?.();
