import { esc, setHtmlPreservingFocus } from '../dom.mjs';
import { icon } from '../icons.mjs';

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

  const bypass = Array.isArray(src.bypassEntries) ? src.bypassEntries : [];
  if (bypass.length > 0) {
    parts.push(`
      <div class="sm-banner is-warn">
        <div class="sm-banner-icon">${icon('alert', 16)}</div>
        <div class="sm-banner-text">
          <strong>检测到 ${bypass.length} 条绕过开关的直连路径：</strong>直接写在 <code>entries</code> 中的目录不受分组开关控制。
        </div>
        <button type="button" class="sm-btn sm warn" data-action="open-bypass-list" data-fid="open-bypass-list">查看直连项</button>
      </div>
    `);
  }

  const legacy = data.legacySkills || [];
  if (legacy.length > 0) {
    const dup = legacy.filter((x) => x.kind === 'duplicate').length;
    const temp = legacy.filter((x) => x.kind === 'temp').length;
    const localOnly = legacy.filter((x) => x.kind === 'local-only').length;
    const breakdown = [
      dup ? `${dup} 个重复` : '',
      temp ? `${temp} 个临时残留` : '',
      localOnly ? `${localOnly} 个仅本地独有` : '',
    ]
      .filter(Boolean)
      .join('、');
    parts.push(`
      <div class="sm-banner is-warn">
        <div class="sm-banner-icon">${icon('layers', 16)}</div>
        <div class="sm-banner-text">
          <strong>旧版直连目录（${legacy.length}）：</strong>${esc(breakdown)} 会绕过分组开关始终加载。
          <div class="sm-banner-sub">重复与临时目录确认后直删；仅本地独有目录移入 30 天回收站，不触碰源目录。</div>
        </div>
        <button type="button" class="sm-btn sm warn" data-action="open-cleanup" data-fid="open-cleanup">清理旧目录 (${legacy.length})</button>
      </div>
    `);
  } else if ((data.trashItems || []).length > 0) {
    parts.push(`
      <div class="sm-banner is-muted">
        <div class="sm-banner-text">可恢复回收站中有 <strong>${data.trashItems.length}</strong> 个目录（保留 30 天）</div>
        <button type="button" class="sm-btn sm ghost" data-action="open-cleanup" data-fid="open-cleanup-trash">查看回收站</button>
      </div>
    `);
  }

  setHtmlPreservingFocus(root, parts.join(''));
}
