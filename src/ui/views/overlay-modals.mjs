import { esc, fmtNum, signedNum, formatEntityLabel } from '../dom.mjs';
import { getPreviewActionFlags, sameProjectPath } from '../state.mjs';
import {
  buildFormShell,
  countOf,
  groupFormInner,
  modalShell,
  previewListHtml,
  projectRemoveHintText,
  safeId,
} from './overlay-shells.mjs';

const MODAL_SHELL_RENDERERS = {
  'group-form'(entry, ctx, instanceNum) {
    const info = groupFormInner(entry);
    return buildFormShell(entry, ctx, {
      kind: 'group-form',
      formId: `sm-form-group-${instanceNum}`,
      title: info.title,
      subtitle: info.subtitle,
      innerHtml: info.inner,
      submitText: entry.mode === 'create' ? '创建分组' : '保存修改',
    });
  },
  'duplicate-group'(entry, ctx, instanceNum) {
    return buildFormShell(entry, ctx, {
      kind: 'duplicate-group',
      formId: `sm-form-dup-${instanceNum}`,
      title: `复制分组：${entry.sourceName || ''}`,
      subtitle: entry.scope === 'project' ? '复制为同项目下的专属分组' : '复制成员与元数据为新的全局分组',
      innerHtml: `
        <label class="sm-field">
          <span>新分组名称</span>
          <input class="sm-input" type="text" data-field="dup-name" value="${esc(entry.name || '')}" maxlength="120" data-autofocus required />
        </label>
      `,
      submitText: '复制分组',
    });
  },
  'merge-group'(entry, ctx, instanceNum) {
    const others = (ctx.data.globalGroups || []).filter((g) => g.id !== entry.groupId);
    const selectedTarget = others.some((g) => g.id === entry.targetGroupId)
      ? entry.targetGroupId
      : others[0]?.id || '';
    const source = (ctx.data.globalGroups || []).find((g) => g.id === entry.groupId);
    const options = others
      .map((g) => `<option value="${esc(g.id)}" ${g.id === selectedTarget ? 'selected' : ''}>${esc(g.name)}</option>`)
      .join('');
    return buildFormShell(entry, ctx, {
      kind: 'merge-group',
      formId: `sm-form-merge-${instanceNum}`,
      title: `合并分组：${entry.sourceName || source?.name || ''}`,
      subtitle: '源分组成员并入目标分组（去重），源分组随后被移除',
      innerHtml: `
        <label class="sm-field">
          <span>目标全局分组</span>
          <select class="sm-select" data-field="merge-target" data-autofocus>${options}</select>
        </label>
        <div class="sm-inline-alert is-warn">源分组「${esc(entry.sourceName || source?.name || '')}」在合并后会被删除；本次操作支持 6 秒撤销。</div>
      `,
      submitText: '确认合并',
    });
  },
  'budget-form'(entry, ctx, instanceNum) {
    return buildFormShell(entry, ctx, {
      kind: 'budget',
      formId: `sm-form-budget-${instanceNum}`,
      title: '设置全局 Token 预算',
      subtitle: '预算保存在 settings.tokenBudget，用于顶栏与项目瀑布预算占比提示',
      innerHtml: `
        <label class="sm-field">
          <span>Token 预算上限（正整数）</span>
          <input class="sm-input" type="number" min="100" max="10000000" step="100" data-field="budget-value" value="${esc(entry.tokenBudget)}" data-autofocus required />
        </label>
        <div class="sm-action-row">
          <span class="sm-hint-text">快捷填入：</span>
          ${[5000, 10000, 20000, 40000]
            .map(
              (v) => `<button type="button" class="sm-chip" data-action="budget-preset" data-value="${v}" data-fid="bp-preset:${v}">${fmtNum(v)}</button>`,
            )
            .join('')}
        </div>
      `,
      submitText: '保存预算',
    });
  },
  'add-project'(entry, ctx, instanceNum) {
    return buildFormShell(entry, ctx, {
      kind: 'add-project',
      formId: `sm-form-addp-${instanceNum}`,
      title: '添加项目目录',
      subtitle: '添加已在磁盘上存在的项目根目录（路径大小写与斜杠自动规范化匹配）',
      innerHtml: `
        <label class="sm-field">
          <span>项目根目录绝对路径</span>
          <input class="sm-input" type="text" data-field="project-path" value="${esc(entry.path || '')}" placeholder="例如：/path/to/my-project 或 D:\\Projects\\my-app" data-autofocus required />
        </label>
        <label class="sm-field">
          <span>显示名称（可选）</span>
          <input class="sm-input" type="text" data-field="project-name" value="${esc(entry.name || '')}" placeholder="默认取文件夹名" maxlength="120" />
        </label>
      `,
      submitText: '添加项目',
    });
  },
  confirm(entry) {
    const lines = Array.isArray(entry.lines) ? entry.lines : [entry.message || ''];
    return modalShell(entry, {
      title: entry.title || '请确认',
      bodyHtml: `
        <div class="sm-confirm-lines">${lines.map((line) => `<p class="sm-confirm-text">${esc(line)}</p>`).join('')}</div>
        ${entry.detail ? `<div class="sm-path-box">${esc(entry.detail)}</div>` : ''}
        <div class="sm-inline-alert is-danger" data-region="modal-error" hidden></div>
      `,
      footHtml: `
        <button type="button" class="sm-btn" data-action="close-overlay" data-fid="confirm-cancel" ${entry.busy ? 'disabled' : ''}>取消</button>
        <button type="button" class="sm-btn ${entry.danger ? 'danger' : 'primary'}" data-action="run-confirm" data-fid="confirm-ok" ${entry.busy ? 'disabled' : ''}><span data-confirm-label>${esc(entry.confirmLabel || '确认')}</span></button>
      `,
    });
  },
  'project-remove'(entry, ctx) {
    return modalShell(entry, {
      title: `移除手动项目：${entry.projectName || ''}`,
      bodyHtml: `
        <p class="sm-confirm-text">该项目由你手动添加。请选择是否同时清理磁盘上的受管理配置文件：</p>
        <label class="sm-legacy-row${entry.removeSkillsJson ? ' is-checked' : ''}" data-region="remove-json-row">
          <input type="checkbox" class="sm-skill-check" data-action="toggle-remove-skills-json" ${entry.removeSkillsJson ? 'checked' : ''} data-fid="rm-skills-json" />
          <span class="sm-legacy-main">
            <span class="sm-legacy-name">同时清除 .agents/skills.json 配置</span>
            <span class="sm-legacy-sub" data-remove-hint>${esc(projectRemoveHintText(entry.removeSkillsJson))}</span>
          </span>
        </label>
        <div class="sm-inline-alert is-danger" data-region="modal-error" hidden></div>
      `,
      footHtml: `
        <button type="button" class="sm-btn" data-action="close-overlay" data-fid="pr-cancel" ${entry.busy ? 'disabled' : ''}>取消</button>
        <button type="button" class="sm-btn danger" data-action="submit-project-remove" data-fid="pr-ok" ${entry.busy || ctx.readonly ? 'disabled' : ''}>${entry.busy ? '处理中…' : '确认移除项目'}</button>
      `,
    });
  },
  'batch-preview'(entry, ctx) {
    const p = entry.preview || {};
    const warnings = Array.isArray(p.warnings) ? p.warnings : [];
    const groupNameMap = new Map((ctx.data.globalGroups || []).map((g) => [g.id, g.name]));
    const mapGroup = (item) =>
      typeof item === 'string' && groupNameMap.has(item)
        ? `${groupNameMap.get(item)}（${item}）`
        : formatEntityLabel(item);
    const mapProject = (item) => {
      if (typeof item === 'string') {
        const proj = ctx.data.projects.find((pr) => sameProjectPath(pr, item));
        if (proj) return `${proj.name}（${item}）`;
      }
      return formatEntityLabel(item);
    };
    return modalShell(entry, {
      title: entry.title || '批量操作预览',
      wide: true,
      bodyHtml: `
        <div class="sm-inline-alert is-accent">已完成 <code>dryRun: true</code> 预演（baseRevision: ${esc(p.baseRevisionLabel || entry.baseRevision || '—')}）。确认后将用一次 <code>sm_apply_ops</code> 事务提交，支持 6 秒撤销。</div>
        <div class="sm-mini-stats">
          <div class="sm-mini-stat"><span>净新增 Skill</span><strong>+${fmtNum(countOf(p.added))}</strong></div>
          <div class="sm-mini-stat"><span>净移除 Skill</span><strong>-${fmtNum(countOf(p.removed))}</strong></div>
          <div class="sm-mini-stat"><span>净 Token 变化</span><strong>${signedNum(p.tokensDelta || 0)} tok</strong></div>
          <div class="sm-mini-stat"><span>影响分组 / 项目</span><strong>${fmtNum(countOf(p.affectedGroups))} / ${fmtNum(countOf(p.affectedProjects))}</strong></div>
        </div>
        <div class="sm-preview-two-col">
          <div><div class="sm-subsection-label">新增 Skill（净变化）</div>${previewListHtml(p.added, '新增数')}</div>
          <div><div class="sm-subsection-label">移除 Skill（净变化）</div>${previewListHtml(p.removed, '移除数')}</div>
        </div>
        <div class="sm-preview-two-col">
          <div><div class="sm-subsection-label">受影响分组</div>${previewListHtml(p.affectedGroups, '分组数', mapGroup)}</div>
          <div><div class="sm-subsection-label">受影响项目</div>${previewListHtml(p.affectedProjects, '项目数', mapProject)}</div>
        </div>
        ${warnings.length ? `<div class="sm-inline-alert is-warn"><strong>预演警告（${warnings.length}）：</strong><ul class="sm-compact-list">${warnings.map((w) => `<li>${esc(typeof w === 'string' ? w : JSON.stringify(w))}</li>`).join('')}</ul></div>` : ''}
        <div class="sm-inline-alert is-danger" data-region="batch-error" ${entry.error ? '' : 'hidden'}>${esc(entry.error || '')}</div>
      `,
      footHtml: `
        <span class="sm-hint-text sm-grow">预期 revision 变更时会阻止旧预览写入</span>
        <button type="button" class="sm-btn" data-action="close-overlay" data-fid="bp-cancel" ${entry.busy ? 'disabled' : ''}>取消</button>
        <button type="button" class="sm-btn" data-action="repreview-batch" data-fid="bp-repreview" ${entry.busy ? 'disabled' : ''}>${entry.phase === 'preview' && entry.busy ? '预览中…' : '重新预览'}</button>
        <button type="button" class="sm-btn primary" data-action="confirm-batch-preview" data-fid="bp-confirm" ${entry.busy || entry.error ? 'disabled' : ''}><span data-bp-label>${entry.phase === 'commit' && entry.busy ? '正在写入…' : '确认提交（一次写入）'}</span></button>
      `,
    });
  },
  'skill-preview'(entry, ctx) {
    const p = ctx.ui.preview || {};
    const { canAct, canAttach } = getPreviewActionFlags(p, ctx.hostCapabilities);
    return modalShell(entry, {
      title: `SKILL.md 预览：${p.name || ''}`,
      wide: true,
      bodyHtml: `
        <div class="sm-path-text" data-sk-path></div>
        <div class="sm-preview-meta-line" data-sk-meta></div>
        <pre class="sm-pre" data-sk-body tabindex="0"></pre>
      `,
      footHtml: `
        <span class="sm-hint-text sm-grow">纯文本展示，不渲染 HTML</span>
        <button type="button" class="sm-btn sm" data-action="open-preview-file" data-fid="sk-open-file" ${canAct ? '' : 'hidden'}>在编辑器打开</button>
        <button type="button" class="sm-btn sm" data-action="attach-preview-context" data-fid="sk-attach-ctx" ${canAttach ? '' : 'hidden'}>附到对话</button>
        ${ctx.isWide ? `<button type="button" class="sm-btn sm" data-action="preview-to-rail" data-fid="sk-to-rail">放到右侧预览栏</button>` : ''}
        <button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="sk-close">关闭</button>
      `,
    });
  },
  'compiled-preview'(entry) {
    return modalShell(entry, {
      title: entry.title || 'skills.json 编译预览',
      xwide: true,
      bodyHtml: `
        <div class="sm-path-box" data-cp-path></div>
        <div class="sm-preview-meta-line" data-cp-status></div>
        <div class="sm-json-grid">
          <div class="sm-json-pane">
            <div class="sm-subsection-label">编译后计划（plannedJson）</div>
            <pre class="sm-pre sm-pre-json" data-cp-planned tabindex="0"></pre>
          </div>
          <div class="sm-json-pane">
            <div class="sm-subsection-label">当前文件（currentJson）</div>
            <pre class="sm-pre sm-pre-json" data-cp-current tabindex="0"></pre>
          </div>
        </div>
      `,
      footHtml: `
        <span class="sm-hint-text sm-grow">预览不会修改任何磁盘文件</span>
        <button type="button" class="sm-btn sm" data-action="reload-compiled-preview" data-fid="cp-reload" ${entry.loading ? 'disabled' : ''}>重新生成</button>
        <button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="cp-close">关闭</button>
      `,
    });
  },
  'quick-assign'(entry, ctx) {
    const skill = (ctx.data.skills || []).find((s) => s.name === entry.skillName);
    return modalShell(entry, {
      title: `调整所属全局分组：${entry.skillName}`,
      bodyHtml: `
        ${skill?.description ? `<p class="sm-detail-desc">${esc(skill.description)}</p>` : ''}
        <div class="sm-hint-text">勾选立即加入，取消勾选立即移出（支持 6 秒撤销）。</div>
        <div class="sm-legacy-list" data-region="assign-list"></div>
      `,
      footHtml: `
        <button type="button" class="sm-btn sm" data-action="create-group-for-skill" data-skill="${esc(entry.skillName)}" data-fid="qa-new-group" ${ctx.readonly ? 'disabled' : ''}>+ 新建分组并加入</button>
        <span class="sm-grow"></span>
        <button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="qa-done">完成</button>
      `,
    });
  },
  'bypass-list'(entry) {
    return modalShell(entry, {
      title: '绕过开关的直连条目',
      wide: true,
      bodyHtml: `
        <div class="sm-inline-alert is-warn">以下为不在 skill-manager 托管范围内的保留路径（直接写在 <code>entries</code> / <code>inherits</code> 中），不受分组开关控制。项目级 <code>.agents/.sm-skills</code> 托管条目已自动排除；清理其余路径需在对应 skills.json 中手动移除（面板默认保留非托管条目）。</div>
        <div data-region="bypass-list"></div>
      `,
      footHtml: `<button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="bypass-close">关闭</button>`,
    });
  },
  'undo-history'(entry) {
    return modalShell(entry, {
      title: '撤销历史（最多保留最近 10 步）',
      subtitle: '快照 24 小时内有效；可逐步回滚或一次跳回较早快照',
      wide: true,
      bodyHtml: `
        <div class="sm-inline-alert is-accent">回滚会恢复目标快照前的配置并单调递增版本号。若直接跳回较早快照，位于其后的中间快照会一并弹出。</div>
        <div class="sm-legacy-list" data-region="undo-history-list"></div>
      `,
      footHtml: `<span class="sm-hint-text sm-grow">快捷键 Ctrl+Z / Cmd+Z 可直接撤销最新一步</span><button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="uh-close">关闭</button>`,
    });
  },
  'model-tools'(entry, ctx, instanceNum) {
    const selected = entry.visibility || ctx.data.modelToolVisibility || 'off';
    const envOverride = ctx.data.modelToolVisibilityEnvOverride;
    const opts = [
      { value: 'off', title: '仅面板（推荐 · 零冗余上下文）', desc: '向 AI 隐藏全部 sm_* 工具，仅保留面板入口。GUI 功能 100% 正常。' },
      { value: 'readonly', title: '只读查询（暴露 3 个工具）', desc: '允许 AI 调用 sm_get_state、sm_preview_compiled_config、sm_preview_skill，禁止 AI 写入。' },
      { value: 'all', title: '完整读写（暴露 9 个工具）', desc: '允许 AI 调用全部读写与撤销工具（清理旧目录与恢复回收站仍强制仅面板可用）。' },
    ];
    return buildFormShell(entry, ctx, {
      kind: 'model-tools',
      formId: `sm-form-mt-${instanceNum}`,
      title: 'AI 对话工具可见性',
      subtitle: '控制哪些 MCP 工具注入 AI 对话上下文；已移除 5 个与 sm_apply_ops 重复的旧版命令',
      innerHtml: `
        ${envOverride ? `<div class="sm-inline-alert is-warn">当前环境变量 <code>SKILL_MANAGER_MODEL_TOOLS=${esc(envOverride)}</code> 正在覆盖已保存设置。移除该环境变量后，此处保存的值才会生效。</div>` : ''}
        <div class="sm-legacy-list" data-region="model-tools-options">
          ${opts
            .map(
              (o) => `<label class="sm-legacy-row${selected === o.value ? ' is-checked' : ''}" data-mt-row="${o.value}">
                <input type="radio" name="model-tools-vis" value="${o.value}" ${selected === o.value ? 'checked' : ''} data-fid="mt-opt:${o.value}" />
                <span class="sm-legacy-main">
                  <span class="sm-legacy-name">${esc(o.title)}</span>
                  <span class="sm-legacy-sub">${esc(o.desc)}</span>
                </span>
              </label>`,
            )
            .join('')}
        </div>
        <div class="sm-hint-text">保存后服务端会立即推送 <code>notifications/tools/list_changed</code>；若宿主缓存了工具清单，请在新对话或重载 MCP 后生效。</div>
      `,
      submitText: '保存可见性',
    });
  },
  'update-plugin'(entry) {
    return modalShell(entry, {
      title: '检查与更新插件',
      subtitle: '仅在你手动点击时通过本机 Git 连接远程仓库，后台零联网',
      wide: true,
      bodyHtml: `
        <div data-region="update-body"></div>
        <div class="sm-inline-alert is-danger" data-region="modal-error" hidden></div>
      `,
      footHtml: `
        <span class="sm-hint-text sm-grow" data-update-foot-hint>更新完成后需重启 Antigravity 或重载插件生效</span>
        <button type="button" class="sm-btn sm" data-action="check-update" data-fid="upd-recheck">重新检查</button>
        <button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="upd-close">关闭</button>
      `,
    });
  },
};

function defaultModalShell(entry) {
  return modalShell(entry, {
    title: entry.title || '提示',
    bodyHtml: `<p class="sm-confirm-text">${esc(entry.message || '')}</p>`,
    footHtml: `<button type="button" class="sm-btn primary sm" data-action="close-overlay">关闭</button>`,
  });
}

export function renderModalShell(entry, ctx) {
  const renderer = MODAL_SHELL_RENDERERS[entry.type];
  return renderer ? renderer(entry, ctx, safeId(entry.instanceId)) : defaultModalShell(entry);
}
