import { esc, fmtNum } from '../dom.mjs';
import { modalShell } from './overlay-shells.mjs';

export function renderRollbackManagedModal(entry, ctx) {
  if (entry.loading) {
    return modalShell(entry, {
      title: '卸载前一键回滚全部托管文件',
      wide: true,
      bodyHtml: '<div class="sm-empty-box">正在扫描全局与项目托管文件…</div>',
      footHtml: '<button type="button" class="sm-btn sm" data-action="close-overlay" data-fid="rb-close">关闭</button>',
    });
  }
  if (entry.doneResult) {
    const s = entry.doneResult.summary || {};
    const warns = Array.isArray(entry.doneResult.warnings) ? entry.doneResult.warnings : [];
    return modalShell(entry, {
      title: '托管文件回滚完成',
      wide: true,
      bodyHtml: `
        <div class="sm-inline-alert is-ok">
          <strong>已无损撤回全部托管文件</strong>
          <div>清理 <strong>${fmtNum(s.projectsCleaned || 0)}</strong> 个项目、<strong>${fmtNum(s.managedSkillCopiesRemoved || 0)}</strong> 个托管副本、<strong>${fmtNum(s.managedLayerFilesRemoved || 0)}</strong> 个分层文件、<strong>${fmtNum(s.gitExcludeBlocksRemoved || 0)}</strong> 个 Git 排除块。</div>
        </div>
        ${warns.length ? `<div class="sm-inline-alert is-warn"><strong>提示（${warns.length}）：</strong><ul class="sm-compact-list">${warns.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
        <p class="sm-confirm-text">现在可在 Antigravity 插件管理页安全卸载本插件，或运行 <code>uninstall.ps1</code> / <code>uninstall.sh</code> 一并移除插件目录与数据。</p>
      `,
      footHtml: '<button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="rb-done">完成</button>',
    });
  }
  if (entry.error && !entry.preview) {
    return modalShell(entry, {
      title: '卸载前一键回滚全部托管文件',
      wide: true,
      bodyHtml: `<div class="sm-inline-alert is-danger">${esc(entry.error)}</div>`,
      footHtml: '<button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="rb-err-close">关闭</button>',
    });
  }
  const p = entry.preview || {};
  const t = p.totals || {};
  const g = p.global || {};
  const projs = Array.isArray(p.projects) ? p.projects : [];
  const warns = Array.isArray(p.warnings) ? p.warnings : [];
  const projListHtml = projs.length
    ? `<div class="sm-subsection-label">受影响项目（${projs.length}）</div><div class="sm-bypass-list">${projs
        .map((proj) => {
          const tags = [];
          if (proj.unsafeSymlink) tags.push('符号链接风险（跳过）');
          if (proj.hasManagedDir) tags.push(`副本 ${proj.managedSkillCopies || 0}`);
          if (proj.willDeleteSkillsJson) tags.push('删除 skills.json');
          else if (proj.willUpdateSkillsJson) tags.push('剥离托管条目');
          if (proj.hasGitExcludeBlock) tags.push('移除 exclude 块');
          if (proj.preservedExternalCount > 0) tags.push(`保留外部 ${proj.preservedExternalCount}`);
          return `<div class="sm-bypass-row"><div class="sm-bypass-top"><strong>${esc(proj.name || '')}</strong><span class="sm-hint-text">${esc(tags.join(' · '))}</span></div><div class="sm-path-text">${esc(proj.path || '')}</div></div>`;
        })
        .join('')}</div>`
    : '';
  return modalShell(entry, {
    title: '预演：卸载前一键回滚全部托管文件',
    wide: true,
    bodyHtml: `
      <div class="sm-mini-stats">
        <div class="sm-mini-stat"><span>受影响项目</span><strong>${fmtNum(t.projectsAffected || 0)}</strong></div>
        <div class="sm-mini-stat"><span>托管副本 (.sm-skills)</span><strong>${fmtNum(t.managedSkillCopies || 0)}</strong></div>
        <div class="sm-mini-stat"><span>全局分层文件</span><strong>${fmtNum(t.managedLayerFiles || 0)}</strong></div>
        <div class="sm-mini-stat"><span>Git 排除块</span><strong>${fmtNum(t.gitExcludeBlocks || 0)}</strong></div>
      </div>
      ${g.willDeleteSkillsJson ? '<div class="sm-inline-alert is-warn">全局 <code>skills.json</code> 仅包含本插件托管条目，回滚时将一并移除。</div>' : g.willUpdateSkillsJson ? `<div class="sm-inline-alert is-accent">全局 <code>skills.json</code> 将剥离 ${fmtNum(g.managedInheritsCount || 0)} 条托管继承，保留 ${fmtNum((g.preservedInheritsCount || 0) + (g.preservedEntriesCount || 0))} 条用户非托管条目。</div>` : ''}
      ${!p.hasChanges ? '<div class="sm-inline-alert is-ok">当前磁盘上没有托管残留文件，可直接安全卸载插件。</div>' : '<div class="sm-inline-alert is-warn">确认后将无损清理以上托管产物并关闭所有分组开关（不触碰 <code>~/.cc-switch/skills/</code> 与 <code>.gitignore</code>）。</div>'}
      ${warns.length ? `<div class="sm-inline-alert is-warn"><strong>提示（${warns.length}）：</strong><ul class="sm-compact-list">${warns.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
      ${projListHtml}
      ${entry.error ? `<div class="sm-inline-alert is-danger">${esc(entry.error)}</div>` : ''}
    `,
    footHtml: `
      <button type="button" class="sm-btn sm" data-action="close-overlay" data-fid="rb-cancel" ${entry.busy ? 'disabled' : ''}>取消</button>
      <button type="button" class="sm-btn danger sm" data-action="confirm-rollback-managed" data-fid="rb-confirm" ${entry.busy || ctx.readonly || !p.hasChanges ? 'disabled' : ''}>${entry.busy ? '回滚中…' : '确认回滚全部托管文件'}</button>
    `,
  });
}
