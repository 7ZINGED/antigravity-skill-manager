import { esc, fmtNum } from '../dom.mjs';
import {
  DEFAULT_BUDGET_WARN_PERCENT,
  MAX_BUDGET_WARN_PERCENT,
  MIN_BUDGET_WARN_PERCENT,
  getBudgetToneClass,
  getBudgetWarnPercent,
  getDefaultProjectGitExclude,
  getSettingsDirtyFlags,
  getTokenBudget,
} from '../state.mjs';
import { badgeHtml, controlSwitchHtml } from './common.mjs';

const MODEL_TOOL_OPTIONS = [
  {
    value: 'off',
    title: '仅面板（推荐 · 零冗余上下文）',
    desc: '向 AI 隐藏全部 sm_* 工具，仅保留面板入口。GUI 功能 100% 正常。',
  },
  {
    value: 'readonly',
    title: '只读查询（暴露 3 个工具）',
    desc: '允许 AI 调用 sm_get_state、sm_preview_compiled_config、sm_preview_skill，禁止 AI 写入。',
  },
  {
    value: 'all',
    title: '完整读写（暴露 9 个工具）',
    desc: '允许 AI 调用全部读写与撤销工具（清理旧目录、恢复回收站与插件更新仍强制仅面板可用）。',
  },
];

const VISIBILITY_NAMES = {
  off: '仅面板',
  readonly: '只读查询',
  all: '完整读写',
};

export function renderSettingsGeneralSection(ctx) {
  const { data, ui } = ctx;
  const src = data.sourceStatus || {};
  const draft = ui.settingsDraft || {};
  const busy = ui.settingsBusy || {};
  const errors = ui.settingsErrors || {};

  const savedBudget = getTokenBudget(data);
  const savedWarn = getBudgetWarnPercent(data);
  const used = Math.max(0, Number(src.globalEnabledTokens) || 0);
  const ratio = savedBudget > 0 ? used / savedBudget : 0;
  const pct = Math.min(100, Math.max(0, ratio * 100));
  const toneClass = getBudgetToneClass(used, savedBudget, savedWarn);
  const draftBudget = draft.tokenBudget !== undefined ? String(draft.tokenBudget) : String(savedBudget);
  const draftWarn = draft.budgetWarnPercent !== undefined ? String(draft.budgetWarnPercent) : String(savedWarn);
  const budgetDisabled = ctx.readonly || Boolean(busy.budget);

  const savedVis = data.modelToolVisibility || 'off';
  const effectiveVis = data.effectiveModelToolVisibility || savedVis;
  const draftVis = draft.modelToolVisibility || savedVis;
  const envOverride = data.modelToolVisibilityEnvOverride;
  const mtDisabled = ctx.readonly || Boolean(busy.modelTools);
  const dirtyFlags = ctx.readonly ? { budget: false, modelTools: false } : getSettingsDirtyFlags(draft, data);

  return `
    <div class="sm-settings-stack" data-settings-section="general">
      <div class="sm-settings-section-head">
        <h2>常规</h2>
        <span class="sm-hint-text">配置全局 Token 预算预警口径以及向 AI 对话暴露的 MCP 工具档位。</span>
      </div>

      <form class="sm-settings-card" data-form="settings-budget" novalidate>
        <div class="sm-settings-card-head">
          <div class="sm-settings-card-title">
            <h3>全局 Token 预算与预警阈值</h3>
            <span class="sm-hint-text">仅用于顶栏进度条与项目瀑布风险提示，不会阻止开启任何 Skill。</span>
          </div>
          <span data-region="settings-budget-dirty" ${dirtyFlags.budget ? '' : 'hidden'}>${badgeHtml('未保存修改', 'warn')}</span>
        </div>

        <div class="sm-settings-meter">
          <span class="sm-budget-line">
            <span>当前全局占用（已保存预算 ${fmtNum(savedBudget)} tok · 预警阈值 ${savedWarn}%）</span>
            <strong class="${toneClass}">${fmtNum(used)} / ${fmtNum(savedBudget)}（${Math.round(ratio * 100)}%）</strong>
          </span>
          <span class="sm-budget-track" role="meter" aria-label="全局 Token 预算占用" aria-valuemin="0" aria-valuemax="${savedBudget}" aria-valuenow="${used}">
            <span class="sm-budget-fill ${toneClass}" style="width:${pct.toFixed(1)}%"></span>
          </span>
        </div>

        <div class="sm-settings-field-grid">
          <div class="sm-settings-field-col">
            <label class="sm-field">
              <span>Token 预算上限（正整数）</span>
              <input class="sm-input" type="number" min="100" max="10000000" step="100" data-field="settings-budget-value" data-fid="settings-budget-value" value="${esc(draftBudget)}" ${budgetDisabled ? 'disabled' : ''} required />
            </label>
            <div class="sm-action-row">
              <span class="sm-hint-text">快捷填入：</span>
              ${[5000, 10000, 20000, 40000]
                .map(
                  (v) => `<button type="button" class="sm-chip" data-action="settings-budget-preset" data-value="${v}" data-fid="sbp:${v}" ${budgetDisabled ? 'disabled' : ''}>${fmtNum(v)}</button>`,
                )
                .join('')}
            </div>
          </div>

          <div class="sm-settings-field-col">
            <label class="sm-field">
              <span>预警阈值百分比（${MIN_BUDGET_WARN_PERCENT}%–${MAX_BUDGET_WARN_PERCENT}%）</span>
              <input class="sm-input" type="number" min="${MIN_BUDGET_WARN_PERCENT}" max="${MAX_BUDGET_WARN_PERCENT}" step="1" data-field="settings-warn-percent" data-fid="settings-warn-percent" value="${esc(draftWarn)}" ${budgetDisabled ? 'disabled' : ''} required />
            </label>
            <div class="sm-action-row">
              <span class="sm-hint-text">常用：</span>
              ${[70, DEFAULT_BUDGET_WARN_PERCENT, 90]
                .map(
                  (v) => `<button type="button" class="sm-chip" data-action="settings-warn-preset" data-value="${v}" data-fid="swp:${v}" ${budgetDisabled ? 'disabled' : ''}>${v}%</button>`,
                )
                .join('')}
            </div>
          </div>
        </div>

        <div class="sm-hint-text">达到预警阈值时顶栏与项目瀑布显示警告色，超过 100% 时统一显示危险红。保存在顶层 <code>state.tokenBudget</code> 与 <code>state.budgetWarnPercent</code>，支持撤销（24 小时内有效）。</div>
        <div class="sm-inline-alert is-danger" data-region="settings-budget-error" ${errors.budget ? '' : 'hidden'}>${esc(errors.budget || '')}</div>
        <div class="sm-settings-form-foot">
          <span class="sm-hint-text">${ctx.readonly ? '只读恢复模式下已禁用写入' : '修改后点击保存，单次事务提交'}</span>
          <div class="sm-action-row">
            <button type="button" class="sm-btn sm ghost" data-action="settings-reset-budget" data-fid="settings-budget-reset" ${dirtyFlags.budget ? '' : 'hidden'} ${budgetDisabled ? 'disabled' : ''}>还原</button>
            <button type="submit" class="sm-btn sm primary" data-fid="settings-budget-save" ${budgetDisabled ? 'disabled' : ''}>${busy.budget ? '保存中…' : '保存预算设置'}</button>
          </div>
        </div>
      </form>

      <form class="sm-settings-card" data-form="settings-model-tools" novalidate>
        <div class="sm-settings-card-head">
          <div class="sm-settings-card-title">
            <h3>AI 对话工具可见性</h3>
            <span class="sm-hint-text">控制向 AI 对话上下文暴露哪些 MCP 工具（默认仅面板，减少上下文占用）。</span>
          </div>
          <span data-region="settings-mt-dirty" ${dirtyFlags.modelTools ? '' : 'hidden'}>${badgeHtml('未保存修改', 'warn')}</span>
        </div>

        ${envOverride ? `<div class="sm-inline-alert is-warn">当前环境变量 <code>SKILL_MANAGER_MODEL_TOOLS=${esc(envOverride)}</code> 正在覆盖已保存设置（已保存：<strong>${esc(VISIBILITY_NAMES[savedVis] || savedVis)}</strong>，当前生效：<strong>${esc(VISIBILITY_NAMES[effectiveVis] || effectiveVis)}</strong>）。移除该环境变量并重启 MCP 后，下方保存的值才会生效。</div>` : ''}

        <div class="sm-legacy-list" data-region="settings-model-tools-options">
          ${MODEL_TOOL_OPTIONS.map(
            (o) => `<label class="sm-legacy-row${draftVis === o.value ? ' is-checked' : ''}" data-smt-row="${o.value}">
              <input type="radio" name="settings-model-tools-vis" value="${o.value}" ${draftVis === o.value ? 'checked' : ''} data-fid="smt-opt:${o.value}" ${mtDisabled ? 'disabled' : ''} />
              <span class="sm-legacy-main">
                <span class="sm-legacy-name">${esc(o.title)}</span>
                <span class="sm-legacy-sub">${esc(o.desc)}</span>
              </span>
            </label>`,
          ).join('')}
        </div>

        <div class="sm-hint-text">保存后服务端会立即推送 <code>notifications/tools/list_changed</code>；若宿主缓存了工具清单，请在新对话或重载 MCP 后生效。</div>
        <div class="sm-inline-alert is-danger" data-region="settings-mt-error" ${errors.modelTools ? '' : 'hidden'}>${esc(errors.modelTools || '')}</div>
        <div class="sm-settings-form-foot">
          <span class="sm-hint-text">${ctx.readonly ? '只读恢复模式下已禁用写入' : `已保存：${VISIBILITY_NAMES[savedVis] || savedVis} · 生效：${VISIBILITY_NAMES[effectiveVis] || effectiveVis}`}</span>
          <div class="sm-action-row">
            <button type="button" class="sm-btn sm ghost" data-action="settings-reset-model-tools" data-fid="settings-mt-reset" ${dirtyFlags.modelTools ? '' : 'hidden'} ${mtDisabled ? 'disabled' : ''}>还原</button>
            <button type="submit" class="sm-btn sm primary" data-fid="settings-mt-save" ${mtDisabled ? 'disabled' : ''}>${busy.modelTools ? '保存中…' : '保存可见性'}</button>
          </div>
        </div>
      </form>
    </div>
  `;
}

export function renderSettingsProjectsSection(ctx) {
  const { data } = ctx;
  const pending = ctx.isPending('settings-default-git-exclude');
  const enabled = ctx.pendingValue(
    'settings-default-git-exclude',
    getDefaultProjectGitExclude(data),
  );
  const disabled = ctx.readonly || pending;

  return `
    <div class="sm-settings-stack" data-settings-section="projects">
      <div class="sm-settings-section-head">
        <h2>项目默认</h2>
        <span class="sm-hint-text">配置新加入项目或尚未单独设置偏好项目的初始行为。</span>
      </div>

      <div class="sm-settings-card">
        <div class="sm-settings-switch-row">
          <div class="sm-settings-card-title">
            <h3>新项目默认自动写入 <code>.git/info/exclude</code></h3>
            <span class="sm-hint-text">控制新添加或未配置的项目在生成 <code>.agents/skills.json</code> 时，是否默认写入本机 Git 排除块。</span>
          </div>
          ${controlSwitchHtml({
            action: 'toggle-default-project-git-exclude',
            checked: enabled,
            pending,
            disabled,
            label: '新项目默认自动写入 .git/info/exclude',
            title: '仅影响新添加或未单独配置的项目，不追溯修改已有项目',
            fid: 'sw-default-git-exclude',
          })}
        </div>

        <div class="sm-inline-alert is-accent">
          <ul class="sm-compact-list">
            <li>只在 <code># &gt;&gt;&gt; skill-manager</code> 与 <code># &lt;&lt;&lt; skill-manager</code> 自有注释块内增删规则，<strong>绝不修改项目 <code>.gitignore</code></strong>。</li>
            <li>切换此默认值<strong>不会追溯修改已配置项目的设置</strong>或磁盘上的 <code>.git/info/exclude</code>。如需调整单个项目，请在「项目管理」视图中单独切换。</li>
            <li>非 Git 仓库（无 <code>.git</code>）不会创建忽略文件。</li>
          </ul>
        </div>
        ${ctx.readonly ? '<div class="sm-hint-text">只读恢复模式下已禁用写入。</div>' : `<div class="sm-hint-text">当前默认值：<strong>${enabled ? '默认开启' : '默认关闭'}</strong>（切换立即保存，支持撤销）。</div>`}
      </div>
    </div>
  `;
}
