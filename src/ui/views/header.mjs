import { esc, fmtNum, setHtmlPreservingFocus } from '../dom.mjs';
import { getTokenBudget } from '../state.mjs';
import { logoSvg } from '../logo.mjs';

const VISIBILITY_LABELS = {
  off: 'AI 工具：仅面板',
  readonly: 'AI 工具：只读',
  all: 'AI 工具：读写',
};

export function renderHeader(root, ctx) {
  const { data, ui } = ctx;
  const src = data.sourceStatus || {};
  const paths = data.paths || {};
  const budget = getTokenBudget(data);
  const used = Math.max(0, Number(src.globalEnabledTokens) || 0);
  const ratio = budget > 0 ? used / budget : 0;
  const pct = Math.min(100, Math.max(0, ratio * 100));
  const toneClass = ratio > 1 ? 'is-danger' : ratio >= 0.8 ? 'is-warn' : '';
  const sourceLabel = paths.sourceConfigPath || paths.sourceSkillsDir || '';
  const undoList = Array.isArray(data.undoHistory) ? data.undoHistory : [];
  const latestUndo = undoList[0] || null;
  const undoCount = undoList.length;
  const visMode = data.effectiveModelToolVisibility || data.modelToolVisibility || 'off';
  const visLabel = VISIBILITY_LABELS[visMode] || VISIBILITY_LABELS.off;
  const undoTitle = latestUndo
    ? `撤销最近一步：${latestUndo.label || '修改配置'}（Ctrl+Z）`
    : '当前没有可撤销的操作';

  const html = `
    <div class="sm-brand">
      <span class="sm-brand-logo">${logoSvg({ size: 26 })}</span>
      <div class="sm-brand-text">
        <h1 class="sm-title">Skill 分组管理</h1>
        <div class="sm-subtitle" title="${esc(paths.sourceSkillsDir || '')}">源目录 ${esc(sourceLabel)} · 只读引用，不破坏上游更新</div>
      </div>
    </div>
    <div class="sm-header-tools">
      <button type="button" class="sm-budget" data-action="open-budget" data-fid="open-budget" title="全局生效 Token 预算：点击调整">
        <span class="sm-budget-line"><span>Token 预算</span><strong class="${toneClass}">${fmtNum(used)} / ${fmtNum(budget)}</strong></span>
        <span class="sm-budget-track" role="meter" aria-label="全局 Token 预算占用" aria-valuemin="0" aria-valuemax="${budget}" aria-valuenow="${used}"><span class="sm-budget-fill ${toneClass}" data-budget-fill></span></span>
      </button>
      <span class="sm-stat-pill">总库 <strong>${fmtNum(src.totalSkills ?? data.skills.length)}</strong></span>
      <span class="sm-stat-pill accent">全局 <strong>${fmtNum(src.globalEnabledCount ?? 0)}</strong></span>
      ${(src.ungroupedCount || 0) > 0 ? `<button type="button" class="sm-stat-pill warn as-btn" data-action="goto-library-filter" data-filter="ungrouped" data-fid="goto-ungrouped" title="查看未分组 Skill">未分组 <strong>${fmtNum(src.ungroupedCount)}</strong></button>` : ''}
      <button type="button" class="sm-btn sm" data-action="undo-latest" data-fid="hdr-undo" title="${esc(undoTitle)}" ${!latestUndo || ctx.readonly ? 'disabled' : ''}>撤销</button>
      ${undoCount > 0 ? `<button type="button" class="sm-btn sm ghost" data-action="open-undo-history" data-fid="hdr-undo-history" title="查看最近 10 步撤销快照（24 小时内有效）">历史 (${undoCount})</button>` : ''}
      <button type="button" class="sm-btn sm ghost" data-action="open-model-tools" data-fid="open-model-tools" title="控制向 AI 对话暴露哪些 MCP 工具（默认仅面板，减少上下文占用）">${esc(visLabel)}</button>
      <button type="button" class="sm-btn sm ghost" data-action="open-update" data-fid="open-update" title="检查插件是否有新版本（仅在点击时联网执行 git fetch）">更新</button>
      <button type="button" class="sm-btn sm" data-action="refresh" data-fid="refresh-btn" ${ui.refreshing ? 'disabled' : ''}>${ui.refreshing ? '扫描中…' : '重新扫描'}</button>
    </div>
  `;
  setHtmlPreservingFocus(root, html);
  const fill = root.querySelector('[data-budget-fill]');
  if (fill) fill.style.width = `${pct.toFixed(1)}%`;
}

export function renderLoadingHeader(root, { error = '', connecting = false } = {}) {
  const html = `
    <div class="sm-brand">
      <span class="sm-brand-logo">${logoSvg({ size: 26 })}</span>
      <div class="sm-brand-text">
        <h1 class="sm-title">Skill 分组管理</h1>
        <div class="sm-subtitle">${error ? '连接失败' : connecting ? '正在连接 MCP 服务…' : '正在读取配置…'}</div>
      </div>
    </div>
    <div class="sm-header-tools">${error ? '<button type="button" class="sm-btn sm" data-action="refresh" data-fid="refresh-btn">重试连接</button>' : ''}</div>
  `;
  setHtmlPreservingFocus(root, html);
}
