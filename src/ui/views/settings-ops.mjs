import { esc, fmtNum, formatDate } from '../dom.mjs';
import { collectBypassEntries } from '../state.mjs';
import { badgeHtml } from './common.mjs';

function formatRemainingTtl(expiresAt) {
  const ts = Date.parse(expiresAt || '');
  if (!Number.isFinite(ts)) return '即将过期';
  const mins = Math.max(0, Math.ceil((ts - Date.now()) / 60000));
  if (mins >= 60) return `剩余约 ${Math.floor(mins / 60)} 小时 ${mins % 60} 分钟`;
  return `剩余约 ${mins} 分钟`;
}

export function renderSettingsMaintenanceSection(ctx) {
  const { data } = ctx;
  const legacy = Array.isArray(data.legacySkills) ? data.legacySkills : [];
  const trash = Array.isArray(data.trashItems) ? data.trashItems : [];
  const undoList = Array.isArray(data.undoHistory) ? data.undoHistory : [];
  const paths = data.paths || {};

  const dup = legacy.filter((x) => x.kind === 'duplicate').length;
  const temp = legacy.filter((x) => x.kind === 'temp').length;
  const localOnly = legacy.filter((x) => x.kind === 'local-only').length;
  const hasCleanupItems = legacy.length > 0 || trash.length > 0;

  const undoHtml = undoList.length
    ? undoList
        .map((item, idx) => {
          const btnText = idx === 0 ? '撤销此步' : `回滚至此步（含其后 ${idx} 步）`;
          const metaParts = [
            `#${idx + 1}${idx === 0 ? ' 最新' : ''}`,
            formatDate(item.createdAt),
            formatRemainingTtl(item.expiresAt),
          ];
          if (item.affectedProjectsCount > 0) metaParts.push(`影响 ${item.affectedProjectsCount} 个项目`);
          return `<div class="sm-trash-row">
            <div class="sm-trash-info">
              <div class="sm-trash-name"><strong>${esc(item.label || '修改配置')}</strong> ${badgeHtml(`rev ${item.baseRevision} → ${item.resultingRevision}`, idx === 0 ? 'accent' : '')}</div>
              <div class="sm-legacy-sub">${esc(metaParts.join(' · '))}</div>
            </div>
            <button type="button" class="sm-btn sm${idx === 0 ? ' primary' : ''}" data-action="undo-snapshot" data-token="${esc(item.token)}" data-index="${idx}" data-fid="uh-btn:${idx}" ${ctx.readonly ? 'disabled' : ''}>${esc(btnText)}</button>
          </div>`;
        })
        .join('')
    : '<div class="sm-empty-box">当前没有可回滚的历史快照。日常修改均支持 Ctrl+Z / Cmd+Z 撤销（24 小时内有效）。</div>';

  return `
    <div class="sm-settings-stack" data-settings-section="maintenance">
      <div class="sm-settings-section-head">
        <h2>维护与恢复</h2>
        <span class="sm-hint-text">集中处理旧版直连目录残留、30 天回收站与最近 10 步撤销快照。</span>
      </div>

      <div class="sm-settings-card">
        <div class="sm-settings-card-head">
          <div class="sm-settings-card-title">
            <h3>旧版直连目录清理与回收站</h3>
            <span class="sm-hint-text">位置：<code>${esc(paths.legacySkillsDir || '~/.gemini/config/skills')}</code>（绝不触碰源目录）</span>
          </div>
          <button type="button" class="sm-btn sm${legacy.length > 0 ? ' warn' : ''}" data-action="open-cleanup" data-fid="settings-open-cleanup" ${!hasCleanupItems || ctx.readonly ? 'disabled' : ''}>${legacy.length > 0 ? `打开清理面板 (${legacy.length})` : trash.length > 0 ? `查看回收站 (${trash.length})` : '暂无待清理项'}</button>
        </div>

        <div class="sm-mini-stats">
          <div class="sm-mini-stat"><span>重复副本</span><strong>${fmtNum(dup)}</strong></div>
          <div class="sm-mini-stat"><span>临时残留</span><strong>${fmtNum(temp)}</strong></div>
          <div class="sm-mini-stat"><span>仅本地独有</span><strong>${fmtNum(localOnly)}</strong></div>
          <div class="sm-mini-stat"><span>回收站（30 天）</span><strong>${fmtNum(trash.length)}</strong></div>
        </div>

        ${legacy.length > 0 ? `<div class="sm-inline-alert is-warn">检测到 <strong>${legacy.length}</strong> 个旧版直连目录，它们会绕过分组开关始终加载。重复/临时目录确认后直删；仅本地独有目录移入 30 天回收站。</div>` : trash.length > 0 ? `<div class="sm-hint-text">当前无残留旧目录，回收站中有 ${trash.length} 个可恢复目录。</div>` : '<div class="sm-hint-text">旧版直连目录与回收站均为空，状态干净。</div>'}
      </div>

      <div class="sm-settings-card">
        <div class="sm-settings-card-head">
          <div class="sm-settings-card-title">
            <h3>撤销历史（最近 10 步 · 24 小时内有效）</h3>
            <span class="sm-hint-text">回滚会恢复目标快照前的配置并单调递增版本号；跳回较早快照时，后续中间快照会一并弹出。</span>
          </div>
        </div>
        <div class="sm-legacy-list" data-region="settings-undo-list">${undoHtml}</div>
      </div>
    </div>
  `;
}

export function renderSettingsDiagnosticsSection(ctx) {
  const { data } = ctx;
  const src = data.sourceStatus || {};
  const paths = data.paths || {};
  const env = data.envOverrides || {};
  const rec = data.recovery || {};
  const bypass = collectBypassEntries(data);

  const envRows = [
    { key: 'SKILL_MANAGER_MODEL_TOOLS', val: env.modelTools || data.modelToolVisibilityEnvOverride || null, desc: '覆盖 AI 工具可见性档位（off / readonly / all）' },
    { key: 'SKILL_MANAGER_SOURCE_DIR', val: env.sourceDir || null, desc: '覆盖 Skill 源目录路径' },
    { key: 'SKILL_MANAGER_HOME_DIR', val: env.homeDir || null, desc: '覆盖主目录根路径' },
    { key: 'SKILL_MANAGER_GEMINI_CONFIG_DIR', val: env.geminiConfigDir || null, desc: '覆盖 .gemini/config 根目录' },
    { key: 'SKILL_MANAGER_APP_HTML', val: env.appHtml || null, desc: '开发调试：覆盖面板 app.html 路径' },
  ];

  const pathRows = [
    { label: 'Skill 源目录（只读）', val: paths.sourceSkillsDir },
    { label: '配置引用路径', val: paths.sourceConfigPath },
    { label: 'Gemini 配置目录', val: paths.geminiConfigDir },
    { label: '旧版直连目录', val: paths.legacySkillsDir },
    { label: '分层清单目录', val: paths.layersDir },
    { label: '全局 skills.json', val: paths.globalSkillsJsonPath },
    { label: '数据目录（dataDir）', val: paths.dataDir },
    { label: '状态文件（state.json）', val: paths.statePath },
    { label: '撤销快照目录（undo）', val: paths.undoDir },
    { label: '回收站目录（trash）', val: paths.trashDir },
  ];

  const bypassHtml = bypass.length
    ? `<div class="sm-bypass-list">${bypass
        .map((item) => {
          const obj = typeof item === 'string' ? { entryPath: item, scope: 'direct' } : item;
          return `<div class="sm-bypass-row">
            <div class="sm-bypass-top">${badgeHtml(obj.scope === 'project' ? '项目级直连' : obj.scope === 'global' ? '全局直连' : '直连 entries', 'warn')}<code>${esc(obj.entryPath || '')}</code></div>
            ${obj.targetPath ? `<div class="sm-path-text">所属配置：${esc(obj.targetPath)}</div>` : ''}
          </div>`;
        })
        .join('')}</div>`
    : '<div class="sm-empty-box">当前未检测到绕过开关的外部直连条目。</div>';

  return `
    <div class="sm-settings-stack" data-settings-section="diagnostics">
      <div class="sm-settings-section-head">
        <h2>诊断与环境</h2>
        <span class="sm-hint-text">只读查看运行健康状态、环境变量覆盖、解析后的目录路径及外部直连条目。</span>
      </div>

      <div class="sm-settings-card">
        <div class="sm-settings-card-head">
          <div class="sm-settings-card-title">
            <h3>状态健康与只读恢复</h3>
            <span class="sm-hint-text">状态文件损坏时自动进入只读恢复模式并保留备份副本，不执行静默覆盖。</span>
          </div>
          ${ctx.readonly ? badgeHtml('只读恢复模式', 'danger') : badgeHtml('运行正常', 'ok')}
        </div>
        ${ctx.readonly ? `<div class="sm-inline-alert is-danger"><strong>原因：</strong>${esc(rec.reason || 'state.json 解析失败')}<div><strong>备份路径：</strong><code>${esc(rec.backupPath || '无')}</code></div><div><strong>原路径：</strong><code>${esc(rec.originalPath || paths.statePath || '无')}</code></div></div>` : ''}
        <div class="sm-mini-stats">
          <div class="sm-mini-stat"><span>版本号 (rev)</span><strong>${fmtNum(data.revision ?? 0)}</strong></div>
          <div class="sm-mini-stat"><span>源目录状态</span><strong>${src.exists === false ? '缺失' : '正常'}</strong></div>
          <div class="sm-mini-stat"><span>Skill 总数</span><strong>${fmtNum(src.totalSkills ?? data.skills.length)}</strong></div>
          <div class="sm-mini-stat"><span>格式异常</span><strong>${fmtNum(src.invalidCount ?? 0)}</strong></div>
          <div class="sm-mini-stat"><span>失效引用</span><strong>${fmtNum(src.missingRefCount ?? 0)}</strong></div>
          <div class="sm-mini-stat"><span>外部全局继承/直连</span><strong>${fmtNum(src.externalGlobalInherits ?? 0)} / ${fmtNum(src.externalGlobalEntries ?? 0)}</strong></div>
        </div>
      </div>

      <div class="sm-settings-card">
        <div class="sm-settings-card-title">
          <h3>环境变量覆盖状态</h3>
          <span class="sm-hint-text">环境变量在 MCP 服务启动时读取，修改后需重启服务生效；界面不会修改 Antigravity <code>config.json</code>。</span>
        </div>
        <dl class="sm-settings-kv" data-region="settings-env-list">
          ${envRows
            .map(
              (r) => `<dt><code>${esc(r.key)}</code></dt><dd>${r.val ? `${badgeHtml('已覆盖', 'warn')} <code>${esc(r.val)}</code>` : '<span class="sm-hint-text">未设置（默认）</span>'}<div class="sm-hint-text">${esc(r.desc)}</div></dd>`,
            )
            .join('')}
        </dl>
      </div>

      <div class="sm-settings-card">
        <div class="sm-settings-card-title">
          <h3>路径与数据位置（只读）</h3>
          <span class="sm-hint-text">启动期绑定，参与缓存键、锁文件与 layer 路径定位；如需变更请通过环境变量或 <code>--data-dir</code> 配置。</span>
        </div>
        <dl class="sm-settings-kv" data-region="settings-paths-list">
          ${pathRows
            .map((r) => `<dt>${esc(r.label)}</dt><dd><code>${esc(r.val || '—')}</code></dd>`)
            .join('')}
        </dl>
      </div>

      <div class="sm-settings-card">
        <div class="sm-settings-card-title">
          <h3>绕过开关的外部直连项（${bypass.length}）</h3>
          <span class="sm-hint-text">直接写在 <code>entries</code> / <code>inherits</code> 中的源目录引用不受分组开关控制。面板原样保留非托管条目，不自动删除。</span>
        </div>
        <div data-region="settings-bypass-list">${bypassHtml}</div>
      </div>
    </div>
  `;
}

export function renderSettingsAboutSection(ctx) {
  const upd = ctx.ui.settingsUpdate || {};
  const busy = Boolean(upd.checking || upd.updating);
  const disWrite = ctx.readonly || busy;

  let bodyHtml = '';
  if (upd.checking) {
    bodyHtml = '<div class="sm-empty-box">正在通过 git fetch 检查远程仓库更新…</div>';
  } else if (upd.updating) {
    bodyHtml = '<div class="sm-empty-box">正在拉取并应用更新，请稍候…</div>';
  } else if (upd.applied && upd.applied.updated) {
    const a = upd.applied;
    bodyHtml = `
      <div class="sm-inline-alert is-ok">
        <strong>更新成功：${esc(a.previousShortCommit || '')} → ${esc(a.currentShortCommit || '')}（v${esc(a.currentVersion || '')}）</strong>
        <div>更新已写入本地插件目录。请<strong>重启 Antigravity</strong> 或在 <strong>Plugins Manager</strong> 中重新加载 <code>skill-manager</code> 使服务端新版本生效。</div>
      </div>
      <div class="sm-path-box">${esc(a.pluginDir || '')}</div>
    `;
  } else if (upd.info && !upd.info.supported) {
    bodyHtml = `
      <div class="sm-inline-alert is-warn">
        <strong>当前安装方式不支持自动更新</strong>
        <div>${esc(upd.info.reason || '')}</div>
      </div>
      <div class="sm-path-box">v${esc(upd.info.currentVersion || '')} · ${esc(upd.info.pluginDir || '')}</div>
    `;
  } else if (upd.info) {
    const info = upd.info;
    const commits = Array.isArray(info.recentCommits) ? info.recentCommits : [];
    const metaHtml = `
      <div class="sm-mini-stats">
        <div class="sm-mini-stat"><span>当前版本</span><strong>v${esc(info.currentVersion || '')} (${esc(info.currentShortCommit || '')})</strong></div>
        <div class="sm-mini-stat"><span>远程版本</span><strong>v${esc(info.remoteVersion || '')} (${esc(info.remoteShortCommit || '')})</strong></div>
        <div class="sm-mini-stat"><span>落后提交</span><strong>${info.behindCount || 0}</strong></div>
        <div class="sm-mini-stat"><span>领先提交</span><strong>${info.aheadCount || 0}</strong></div>
      </div>
      <div class="sm-path-text" title="${esc(info.pluginDir || '')}">目录：${esc(info.pluginDir || '')} · 分支：${esc(info.branch || '')} → ${esc(info.upstream || '')} · <span class="sm-nowrap">检查于 ${esc(formatDate(info.checkedAt))}</span></div>
    `;
    const commitListHtml = commits.length
      ? `<div class="sm-subsection-label">待更新提交（最近 ${commits.length} 条）</div><ul class="sm-compact-list">${commits.map((c) => `<li><code>${esc(c.sha)}</code> ${esc(c.subject)}</li>`).join('')}</ul>`
      : '';
    if (!info.hasUpdate && !info.diverged && info.aheadCount === 0) {
      bodyHtml = `${metaHtml}<div class="sm-inline-alert is-ok">当前已是最新版本，无需更新。</div>`;
    } else if (info.dirty) {
      bodyHtml = `${metaHtml}${commitListHtml}<div class="sm-inline-alert is-warn">检测到插件目录存在未提交的本地修改，已禁止自动更新以保护本地改动。</div>`;
    } else if (info.canFastForward) {
      bodyHtml = `${metaHtml}${commitListHtml}<div class="sm-action-row"><button type="button" class="sm-btn primary sm" data-action="settings-apply-update" data-fid="upd-apply" ${disWrite ? 'disabled' : ''}>立即更新（fast-forward）</button></div>`;
    } else if (info.aheadCount > 0) {
      bodyHtml = `${metaHtml}${commitListHtml}<div class="sm-inline-alert is-warn">本地提交历史与远程不一致（可能因远程重写历史或存在本地提交）。如确认丢弃本地分支差异，可执行强制对齐：</div><div class="sm-action-row"><button type="button" class="sm-btn danger sm" data-action="settings-apply-update-reset" data-fid="upd-reset" ${disWrite ? 'disabled' : ''}>强制对齐远程（git reset --hard）</button></div>`;
    } else {
      bodyHtml = `${metaHtml}${commitListHtml}`;
    }
  } else {
    bodyHtml = '<div class="sm-empty-box">点击右侧「检查更新」获取远程版本状态。打开设置页不会自动联网。</div>';
  }

  return `
    <div class="sm-settings-stack" data-settings-section="about">
      <div class="sm-settings-section-head">
        <h2>关于与更新</h2>
        <span class="sm-hint-text">后台零联网；仅在你显式点击时通过本机 Git 执行 <code>git fetch</code>。</span>
      </div>

      <div class="sm-settings-card">
        <div class="sm-settings-card-head">
          <div class="sm-settings-card-title">
            <h3>Skill 分组管理插件</h3>
            <span class="sm-hint-text">只读引用上游源目录，不触碰宿主 <code>config.json</code>；更新完成后需重启 Antigravity 或重载插件生效。</span>
          </div>
          <button type="button" class="sm-btn sm primary" data-action="settings-check-update" data-fid="settings-check-update" ${disWrite ? 'disabled' : ''}>${upd.checking ? '检查中…' : upd.info ? '重新检查' : '检查更新'}</button>
        </div>
        <div class="sm-inline-alert is-danger" data-region="settings-update-error" ${upd.error ? '' : 'hidden'}>${esc(upd.error || '')}</div>
        <div data-region="settings-update-body">${bodyHtml}</div>
      </div>
    </div>
  `;
}
