import { esc, formatDate } from '../dom.mjs';
import { badgeHtml } from './common.mjs';

const INSTALL_MODE_LABELS = {
  'managed-copy': { text: '正式安装', kind: 'ok' },
  copy: { text: '独立副本', kind: 'mono' },
  symlink: { text: '开发联接', kind: 'warn' },
  'git-checkout': { text: 'Git 源码仓', kind: 'warn' },
};

export function renderSettingsAboutSection(ctx) {
  const upd = ctx.ui.settingsUpdate || {};
  const busy = Boolean(upd.checking || upd.updating);
  const disWrite = ctx.readonly || busy;
  const info = upd.info || null;
  const modeMeta = info?.installMode ? INSTALL_MODE_LABELS[info.installMode] : null;

  let bodyHtml = '';
  if (upd.checking) {
    bodyHtml = '<div class="sm-empty-box">正在向 GitHub Releases 查询最新发布版本…</div>';
  } else if (upd.updating) {
    bodyHtml = '<div class="sm-empty-box">正在下载更新包、校验 SHA-256 并原子替换运行文件…</div>';
  } else if (upd.applied && upd.applied.updated) {
    const a = upd.applied;
    bodyHtml = `
      <div class="sm-inline-alert is-ok">
        <strong>更新成功：v${esc(a.previousVersion || '')} → v${esc(a.currentVersion || '')}</strong>
        <div>已通过 SHA-256 校验并写入插件安装目录。请<strong>重启 Antigravity</strong> 或在 <strong>Plugins Manager</strong> 中重新加载 <code>skill-manager</code> 使新版本生效。</div>
      </div>
      ${a.pluginDir ? `<div class="sm-path-box">${esc(a.pluginDir)}</div>` : ''}
    `;
  } else if (info && !info.supported) {
    bodyHtml = `
      <div class="sm-inline-alert is-warn">
        <strong>当前安装模式不支持自动覆盖更新</strong>
        <div>${esc(info.reason || '请通过源码仓库更新后重新安装或刷新。')}</div>
      </div>
      <div class="sm-path-box">v${esc(info.currentVersion || '')} · ${esc(info.pluginDir || '')}</div>
    `;
  } else if (info && info.noReleaseYet) {
    bodyHtml = `
      <div class="sm-mini-stats">
        <div class="sm-mini-stat"><span>当前版本</span><strong>v${esc(info.currentVersion || '')}</strong></div>
        <div class="sm-mini-stat"><span>安装模式</span><strong>${esc(modeMeta?.text || '正式安装')}</strong></div>
      </div>
      <div class="sm-inline-alert is-accent">${esc(info.message || '远程仓库尚未发布正式 Release 版本。')}</div>
      <div class="sm-path-text" title="${esc(info.pluginDir || '')}">目录：${esc(info.pluginDir || '')} · <span class="sm-nowrap">检查于 ${esc(formatDate(info.checkedAt))}</span></div>
    `;
  } else if (info) {
    const metaHtml = `
      <div class="sm-mini-stats">
        <div class="sm-mini-stat"><span>当前版本</span><strong>v${esc(info.currentVersion || '')}</strong></div>
        <div class="sm-mini-stat"><span>最新 Release</span><strong>v${esc(info.remoteVersion || '')}</strong></div>
        <div class="sm-mini-stat"><span>安装模式</span><strong>${esc(modeMeta?.text || '正式安装')}</strong></div>
        ${info.publishedAt ? `<div class="sm-mini-stat"><span>发布时间</span><strong>${esc(formatDate(info.publishedAt))}</strong></div>` : ''}
      </div>
      <div class="sm-path-text" title="${esc(info.pluginDir || '')}">目录：${esc(info.pluginDir || '')} · <span class="sm-nowrap">检查于 ${esc(formatDate(info.checkedAt))}</span></div>
    `;
    const notesHtml = info.releaseNotes
      ? `<div class="sm-subsection-label">版本说明（${esc(info.releaseTag || `v${info.remoteVersion}`)}）</div><pre class="sm-pre">${esc(info.releaseNotes)}</pre>`
      : '';
    if (!info.hasUpdate) {
      bodyHtml = `${metaHtml}<div class="sm-inline-alert is-ok">当前已是最新正式版本，无需更新。</div>`;
    } else if (info.canApply) {
      bodyHtml = `${metaHtml}${notesHtml}<div class="sm-action-row"><button type="button" class="sm-btn primary sm" data-action="settings-apply-update" data-fid="upd-apply" ${disWrite ? 'disabled' : ''}>立即更新至 v${esc(info.remoteVersion || '')}（SHA-256 校验）</button></div>`;
    } else {
      bodyHtml = `${metaHtml}${notesHtml}<div class="sm-inline-alert is-warn">检测到新版本 v${esc(info.remoteVersion || '')}，但该 Release 缺少 <code>.bundle.json.gz</code> 或 <code>SHA256SUMS.txt</code> 资产，暂无法自动更新。</div>`;
    }
  } else {
    bodyHtml = '<div class="sm-empty-box">点击右侧「检查更新」查询最新正式 Release 版本。打开设置页不会自动联网。</div>';
  }

  return `
    <div class="sm-settings-stack" data-settings-section="about">
      <div class="sm-settings-section-head">
        <h2>关于与更新</h2>
        <span class="sm-hint-text">后台零联网；仅在你显式点击时查询 GitHub Releases 并经 SHA-256 校验后原子更新安装目录。</span>
      </div>

      <div class="sm-settings-card">
        <div class="sm-settings-card-head">
          <div class="sm-settings-card-title">
            <div class="sm-detail-title-row">
              <h3>Skill 分组管理插件</h3>
              ${modeMeta ? badgeHtml(modeMeta.text, modeMeta.kind) : ''}
            </div>
            <span class="sm-hint-text">只读引用上游源目录，不触碰宿主 <code>config.json</code>；自动更新仅替换安装目录运行文件，不改动本地开发源码仓。</span>
          </div>
          <button type="button" class="sm-btn sm primary" data-action="settings-check-update" data-fid="settings-check-update" ${disWrite ? 'disabled' : ''}>${upd.checking ? '检查中…' : info ? '重新检查' : '检查更新'}</button>
        </div>
        <div class="sm-inline-alert is-danger" data-region="settings-update-error" ${upd.error ? '' : 'hidden'}>${esc(upd.error || '')}</div>
        <div data-region="settings-update-body">${bodyHtml}</div>
      </div>
    </div>
  `;
}
