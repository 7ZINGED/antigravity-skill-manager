import { esc, setHtmlPreservingFocus } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { collectBypassEntries } from '../state.mjs';

export function renderAlerts(root, ctx) {
  const { data } = ctx;
  const src = data.sourceStatus || {};
  const paths = data.paths || {};
  const parts = [];

  if (data.mode === 'readonly-recovery') {
    const rec = data.recovery || {};
    parts.push(`
      <div class="sm-banner is-danger" role="alert">
        <div class="sm-banner-icon">${icon('alert', 16)}</div>
        <div class="sm-banner-text">
          <strong>只读恢复模式：状态文件损坏，所有写入开关已禁用。</strong>
          <div class="sm-banner-sub">原因：${esc(rec.reason || 'state.json 解析失败')} · 备份：<code>${esc(rec.backupPath || '无')}</code> · 原路径：<code>${esc(rec.originalPath || paths.statePath || '无')}</code></div>
        </div>
      </div>
    `);
  }

  if (src.exists === false) {
    parts.push(`
      <div class="sm-banner is-danger" role="alert">
        <div class="sm-banner-icon">${icon('alert', 16)}</div>
        <div class="sm-banner-text">
          <strong>未找到源 Skill 目录：</strong><code>${esc(paths.sourceSkillsDir || '未知路径')}</code>
          <div class="sm-banner-sub">${esc(src.error || '请确认 CC Switch 源目录存在且可读')} · 非 CC Switch 用户可在 <code>mcp_config.json</code> 中配置环境变量 <code>SKILL_MANAGER_SOURCE_DIR</code> 指向自定义目录。</div>
        </div>
        <button type="button" class="sm-btn sm" data-action="refresh" data-fid="alert-refresh">重新扫描</button>
      </div>
    `);
  }

  if (ctx.ui?.view !== 'settings') {
    const bypass = collectBypassEntries(data);
    const legacy = Array.isArray(data.legacySkills) ? data.legacySkills : [];
    const trash = Array.isArray(data.trashItems) ? data.trashItems : [];
    const hasWarn = bypass.length > 0 || legacy.length > 0;
    const summaryParts = [];
    if (legacy.length > 0) summaryParts.push(`${legacy.length} 个旧版直连目录`);
    if (bypass.length > 0) summaryParts.push(`${bypass.length} 条绕过开关直连路径`);
    if (trash.length > 0) summaryParts.push(`回收站 ${trash.length} 项`);

    if (summaryParts.length > 0) {
      const targetSection = legacy.length > 0 || trash.length > 0 ? 'maintenance' : 'diagnostics';
      parts.push(`
        <div class="sm-banner ${hasWarn ? 'is-warn' : 'is-muted'}">
          ${hasWarn ? `<div class="sm-banner-icon">${icon('alert', 16)}</div>` : ''}
          <div class="sm-banner-text">
            <strong>待维护事项：</strong>${esc(summaryParts.join(' · '))}
          </div>
          <button type="button" class="sm-btn sm ${hasWarn ? 'warn' : 'ghost'}" data-action="open-settings" data-section="${targetSection}" data-fid="alert-open-settings">前往设置处理</button>
        </div>
      `);
    }
  }

  setHtmlPreservingFocus(root, parts.join(''));
}
