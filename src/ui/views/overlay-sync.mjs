import { esc, dotColor, setHtmlPreservingFocus, formatJsonValue, formatDate } from '../dom.mjs';
import { getPreviewActionFlags, isHexColor, memberControlKey } from '../state.mjs';
import { badgeHtml, dotHtml, PALETTE } from './common.mjs';
import { projectRemoveHintText } from './overlay-shells.mjs';

function syncGroupFormControls(layer, entry) {
  const validColor = isHexColor(entry.color) ? entry.color : PALETTE[0];
  const swatches = layer.querySelectorAll('.sm-swatch');
  for (const sw of swatches) {
    const active = String(sw.dataset.color || '').toLowerCase() === validColor.toLowerCase();
    sw.classList.toggle('selected', active);
    sw.setAttribute('aria-pressed', active ? 'true' : 'false');
    sw.disabled = Boolean(entry.busy);
  }
  const previewDot = layer.querySelector('[data-region="gf-color-preview"]');
  if (previewDot) previewDot.style.backgroundColor = dotColor(validColor);

  const customInput = layer.querySelector('[data-field="custom-color"]');
  const hint = layer.querySelector('[data-region="gf-color-hint"]');
  if (customInput && document.activeElement !== customInput) {
    const desired = entry.customInputValue !== undefined ? entry.customInputValue : validColor;
    if (customInput.value !== desired) customInput.value = desired;
  }
  if (hint) {
    const currentVal = customInput ? customInput.value.trim() : validColor;
    const ok = isHexColor(currentVal);
    hint.textContent = ok ? '颜色格式有效' : '需为 #RRGGBB（6 位十六进制）';
    hint.classList.toggle('sm-danger-text', !ok);
  }
}

function updateErrorBox(el, error) {
  if (!el) return;
  const text = error || '';
  el.hidden = !text;
  if (el.textContent !== text) el.textContent = text;
}

function updateFormBusyAndError(layer, entry, defaultLabel, ctx) {
  const submit = layer.querySelector('[data-fid="form-submit"]');
  const cancel = layer.querySelector('[data-fid="form-cancel"]');
  const closeX = layer.querySelector('[data-fid="close-form-x"]');
  const label = layer.querySelector('[data-submit-label]');
  if (submit) submit.disabled = Boolean(entry.busy) || ctx.readonly;
  if (cancel) cancel.disabled = Boolean(entry.busy);
  if (closeX) closeX.disabled = Boolean(entry.busy);
  if (label) label.textContent = entry.busy ? '提交中…' : defaultLabel;
  updateErrorBox(layer.querySelector('[data-region="modal-error"]'), entry.error);
}

function syncSkillPreviewModal(layer, preview, ctx) {
  if (!preview) return;
  const pathEl = layer.querySelector('[data-sk-path]');
  const metaEl = layer.querySelector('[data-sk-meta]');
  const bodyEl = layer.querySelector('[data-sk-body]');
  if (!pathEl || !metaEl || !bodyEl) return;

  const { canAct, canAttach } = getPreviewActionFlags(preview, ctx?.hostCapabilities);
  const openBtn = layer.querySelector('[data-fid="sk-open-file"]');
  const attachBtn = layer.querySelector('[data-fid="sk-attach-ctx"]');
  if (openBtn) openBtn.hidden = !canAct;
  if (attachBtn) attachBtn.hidden = !canAttach;

  const headTitle = layer.querySelector('.sm-modal-head h3');
  const titleText = `SKILL.md 预览：${preview.name || ''}`;
  if (headTitle && headTitle.textContent !== titleText) headTitle.textContent = titleText;
  pathEl.textContent = preview.path || '';
  pathEl.title = preview.path || '';
  const meta = preview.loading
    ? '正在读取 SKILL.md…'
    : preview.error
      ? preview.error
      : preview.exists === false
        ? '文件不存在'
        : preview.truncated
          ? '内容较长，已显示前 65,536 字符'
          : '纯文本预览';
  if (metaEl.textContent !== meta) metaEl.textContent = meta;

  const text = preview.loading
    ? '正在读取 SKILL.md…'
    : preview.error
      ? preview.error
      : preview.exists === false
        ? `SKILL.md 不存在：${preview.path || preview.name}`
        : preview.content || '（文件为空）';
  if (bodyEl._smLastText !== text) {
    bodyEl.textContent = text;
    bodyEl._smLastText = text;
  }
}

function syncCompiledPreviewModal(layer, entry) {
  const pathEl = layer.querySelector('[data-cp-path]');
  const statusEl = layer.querySelector('[data-cp-status]');
  const plannedEl = layer.querySelector('[data-cp-planned]');
  const currentEl = layer.querySelector('[data-cp-current]');
  const reloadBtn = layer.querySelector('[data-fid="cp-reload"]');
  if (reloadBtn) reloadBtn.disabled = Boolean(entry.loading);

  const compiled = entry.compiled || {};
  if (pathEl) {
    const text = compiled.targetPath || '目标路径读取中…';
    if (pathEl.textContent !== text) pathEl.textContent = text;
    pathEl.title = compiled.targetPath || '';
  }
  if (statusEl) {
    const text = entry.loading
      ? '正在计算编译结果…'
      : entry.error
        ? entry.error
        : `外部保留 inherits：${compiled.externalInheritsCount ?? 0} · 外部保留 entries：${compiled.externalEntriesCount ?? 0}${compiled.managedSkillCount !== undefined ? ` · 工作区托管副本：${compiled.managedSkillCount}` : ''} · 以下为纯文本 JSON，不会写入磁盘`;
    if (statusEl.textContent !== text) statusEl.textContent = text;
    statusEl.classList.toggle('sm-danger-text', Boolean(entry.error));
  }
  if (plannedEl) {
    const text = entry.loading
      ? '计算中…'
      : entry.error
        ? entry.error
        : formatJsonValue(compiled.plannedJson);
    if (plannedEl._smLastText !== text) {
      plannedEl.textContent = text;
      plannedEl._smLastText = text;
    }
  }
  if (currentEl) {
    const text = entry.loading
      ? '读取中…'
      : entry.error
        ? entry.error
        : formatJsonValue(compiled.currentJson);
    if (currentEl._smLastText !== text) {
      currentEl.textContent = text;
      currentEl._smLastText = text;
    }
  }
}

function updateQuickAssignList(layer, entry, ctx) {
  const listEl = layer.querySelector('[data-region="assign-list"]');
  if (!listEl) return;
  const skillName = entry.skillName;
  const html = (ctx.data.globalGroups || [])
    .map((g) => {
      const inGroup = (g.skills || []).includes(skillName);
      const key = memberControlKey('global', '', g.id, skillName);
      const pending = ctx.isPending(key);
      const checked = ctx.pendingValue(key, inGroup);
      return `
        <label class="sm-legacy-row${checked ? ' is-checked' : ''}">
          <input type="checkbox" class="sm-skill-check" data-action="toggle-member" data-scope="global" data-group-id="${esc(g.id)}" data-skill="${esc(skillName)}" data-fid="qa-cb:${esc(g.id)}" ${checked ? 'checked' : ''} ${ctx.readonly || pending ? 'disabled' : ''} />
          ${dotHtml(g.color)}
          <span class="sm-legacy-main"><span class="sm-legacy-name">${esc(g.name)}</span><span class="sm-legacy-sub">${g.skillCount ?? (g.skills || []).length} 个成员</span></span>
          ${g.enabled ? badgeHtml('全局已开', 'ok') : ''}
        </label>
      `;
    })
    .join('');
  setHtmlPreservingFocus(listEl, html || '<div class="sm-empty-box">暂无全局分组</div>');
}

function updateBypassList(layer, ctx) {
  const listEl = layer.querySelector('[data-region="bypass-list"]');
  if (!listEl) return;
  const entries = [];
  const srcList = Array.isArray(ctx.data.sourceStatus?.bypassEntries) ? ctx.data.sourceStatus.bypassEntries : [];
  for (const item of srcList) entries.push(item);
  for (const p of ctx.data.projects || []) {
    const own = Array.isArray(p.external?.bypassEntries) ? p.external.bypassEntries : [];
    for (const item of own) {
      const text = typeof item === 'string' ? item : item.entryPath || item.targetPath;
      if (!entries.some((e) => (typeof e === 'string' ? e : e.entryPath || e.targetPath) === text)) {
        entries.push({ scope: 'project', targetPath: p.path, entryPath: text });
      }
    }
  }
  if (entries.length === 0) {
    setHtmlPreservingFocus(listEl, '<div class="sm-empty-box">当前未检测到绕过开关的直连条目。</div>');
    return;
  }
  const html = entries
    .map((item) => {
      const obj = typeof item === 'string' ? { entryPath: item, scope: 'direct' } : item;
      return `<div class="sm-bypass-row">
        <div class="sm-bypass-top">${badgeHtml(obj.scope === 'project' ? '项目级直连' : obj.scope === 'global' ? '全局直连' : '直连 entries', 'warn')}<code>${esc(obj.entryPath || '')}</code></div>
        ${obj.targetPath ? `<div class="sm-path-text">所属配置：${esc(obj.targetPath)}</div>` : ''}
      </div>`;
    })
    .join('');
  setHtmlPreservingFocus(listEl, `<div class="sm-bypass-list">${html}</div>`);
}

function formatRemainingTtl(expiresAt) {
  const ts = Date.parse(expiresAt || '');
  if (!Number.isFinite(ts)) return '即将过期';
  const mins = Math.max(0, Math.ceil((ts - Date.now()) / 60000));
  if (mins >= 60) return `剩余约 ${Math.floor(mins / 60)} 小时 ${mins % 60} 分钟`;
  return `剩余约 ${mins} 分钟`;
}

function updateUndoHistoryList(layer, _entry, ctx) {
  const listEl = layer.querySelector('[data-region="undo-history-list"]');
  if (!listEl) return;
  const items = Array.isArray(ctx.data.undoHistory) ? ctx.data.undoHistory : [];
  if (items.length === 0) {
    setHtmlPreservingFocus(listEl, '<div class="sm-empty-box">当前没有可回滚的历史快照。</div>');
    return;
  }
  const html = items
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
    .join('');
  setHtmlPreservingFocus(listEl, html);
}

function syncModelToolsModal(layer, entry, ctx) {
  const selected = entry.visibility || ctx.data.modelToolVisibility || 'off';
  for (const row of layer.querySelectorAll('[data-mt-row]')) {
    const val = row.getAttribute('data-mt-row');
    row.classList.toggle('is-checked', val === selected);
    const input = row.querySelector('input[type="radio"]');
    if (input) {
      input.checked = val === selected;
      input.disabled = Boolean(entry.busy) || ctx.readonly;
    }
  }
  updateFormBusyAndError(layer, entry, '保存可见性', ctx);
}

function syncUpdateModal(layer, entry) {
  const bodyEl = layer.querySelector('[data-region="update-body"]');
  const recheckBtn = layer.querySelector('[data-fid="upd-recheck"]');
  const busy = Boolean(entry.checking || entry.updating);
  if (recheckBtn) {
    recheckBtn.disabled = busy;
    recheckBtn.textContent = entry.checking ? '检查中…' : '重新检查';
  }
  updateErrorBox(layer.querySelector('[data-region="modal-error"]'), entry.error);
  if (!bodyEl) return;

  let html = '';
  if (entry.checking) {
    html = '<div class="sm-empty-box">正在通过 git fetch 检查远程仓库更新…</div>';
  } else if (entry.updating) {
    html = '<div class="sm-empty-box">正在拉取并应用更新，请稍候…</div>';
  } else if (entry.applied && entry.applied.updated) {
    const a = entry.applied;
    html = `
      <div class="sm-inline-alert is-ok">
        <strong>更新成功：${esc(a.previousShortCommit || '')} → ${esc(a.currentShortCommit || '')}（v${esc(a.currentVersion || '')}）</strong>
        <div>更新已写入本地插件目录。请<strong>重启 Antigravity</strong> 或在 <strong>Plugins Manager</strong> 中重新加载 <code>skill-manager</code> 使服务端新版本生效。</div>
      </div>
      <div class="sm-path-box">${esc(a.pluginDir || '')}</div>
    `;
  } else if (entry.info && !entry.info.supported) {
    html = `
      <div class="sm-inline-alert is-warn">
        <strong>当前安装方式不支持自动更新</strong>
        <div>${esc(entry.info.reason || '')}</div>
      </div>
      <div class="sm-path-box">v${esc(entry.info.currentVersion || '')} · ${esc(entry.info.pluginDir || '')}</div>
    `;
  } else if (entry.info) {
    const info = entry.info;
    const commits = Array.isArray(info.recentCommits) ? info.recentCommits : [];
    const metaHtml = `
      <div class="sm-mini-stats">
        <div class="sm-mini-stat"><span>当前版本</span><strong>v${esc(info.currentVersion || '')} (${esc(info.currentShortCommit || '')})</strong></div>
        <div class="sm-mini-stat"><span>远程版本</span><strong>v${esc(info.remoteVersion || '')} (${esc(info.remoteShortCommit || '')})</strong></div>
        <div class="sm-mini-stat"><span>落后提交</span><strong>${info.behindCount || 0}</strong></div>
        <div class="sm-mini-stat"><span>领先提交</span><strong>${info.aheadCount || 0}</strong></div>
      </div>
      <div class="sm-path-text" title="${esc(info.pluginDir || '')}">目录：${esc(info.pluginDir || '')} · 分支：${esc(info.branch || '')} → ${esc(info.upstream || '')} · 检查于 ${esc(formatDate(info.checkedAt))}</div>
    `;
    const commitListHtml = commits.length
      ? `<div class="sm-subsection-label">待更新提交（最近 ${commits.length} 条）</div><ul class="sm-compact-list">${commits.map((c) => `<li><code>${esc(c.sha)}</code> ${esc(c.subject)}</li>`).join('')}</ul>`
      : '';
    if (!info.hasUpdate && !info.diverged && info.aheadCount === 0) {
      html = `${metaHtml}<div class="sm-inline-alert is-ok">当前已是最新版本，无需更新。</div>`;
    } else if (info.dirty) {
      html = `${metaHtml}${commitListHtml}<div class="sm-inline-alert is-warn">检测到插件目录存在未提交的本地修改，已禁止自动更新以保护本地改动。</div>`;
    } else if (info.canFastForward) {
      html = `${metaHtml}${commitListHtml}<div class="sm-action-row"><button type="button" class="sm-btn primary sm" data-action="apply-update" data-fid="upd-apply">立即更新（fast-forward）</button></div>`;
    } else if (info.aheadCount > 0) {
      html = `${metaHtml}${commitListHtml}<div class="sm-inline-alert is-warn">本地提交历史与远程不一致（可能因远程重写历史或存在本地提交）。如确认丢弃本地分支差异，可执行强制对齐：</div><div class="sm-action-row"><button type="button" class="sm-btn danger sm" data-action="apply-update-reset" data-fid="upd-reset">强制对齐远程（git reset --hard）</button></div>`;
    } else {
      html = `${metaHtml}${commitListHtml}`;
    }
  } else {
    html = '<div class="sm-empty-box">点击「重新检查」获取远程版本状态。</div>';
  }
  setHtmlPreservingFocus(bodyEl, html);
}

const formSync = (label) => (layer, entry, ctx) =>
  updateFormBusyAndError(layer, entry, label, ctx);

const MODAL_SYNC_HANDLERS = {
  'group-form'(layer, entry, ctx) {
    syncGroupFormControls(layer, entry);
    updateFormBusyAndError(layer, entry, entry.mode === 'create' ? '创建分组' : '保存修改', ctx);
  },
  'duplicate-group': formSync('复制分组'),
  'merge-group': formSync('确认合并'),
  'budget-form': formSync('保存预算'),
  'add-project': formSync('添加项目'),
  'model-tools': syncModelToolsModal,
  'undo-history': updateUndoHistoryList,
  'update-plugin': syncUpdateModal,
  confirm(layer, entry, ctx) {
    const okBtn = layer.querySelector('[data-fid="confirm-ok"]');
    const cancelBtn = layer.querySelector('[data-fid="confirm-cancel"]');
    const label = layer.querySelector('[data-confirm-label]');
    if (okBtn) okBtn.disabled = Boolean(entry.busy) || ctx.readonly;
    if (cancelBtn) cancelBtn.disabled = Boolean(entry.busy);
    if (label) label.textContent = entry.busy ? '处理中…' : entry.confirmLabel || '确认';
    updateErrorBox(layer.querySelector('[data-region="modal-error"]'), entry.error);
  },
  'project-remove'(layer, entry, ctx) {
    const hint = layer.querySelector('[data-remove-hint]');
    const hintText = projectRemoveHintText(entry.removeSkillsJson);
    if (hint && hint.textContent !== hintText) hint.textContent = hintText;
    const row = layer.querySelector('[data-region="remove-json-row"]');
    if (row) row.classList.toggle('is-checked', Boolean(entry.removeSkillsJson));
    const cb = layer.querySelector('input[data-action="toggle-remove-skills-json"]');
    if (cb) cb.disabled = Boolean(entry.busy);
    const okBtn = layer.querySelector('[data-fid="pr-ok"]');
    if (okBtn) {
      okBtn.disabled = Boolean(entry.busy) || ctx.readonly;
      okBtn.textContent = entry.busy ? '处理中…' : '确认移除项目';
    }
    updateErrorBox(layer.querySelector('[data-region="modal-error"]'), entry.error);
  },
  'batch-preview'(layer, entry, ctx) {
    const errEl = layer.querySelector('[data-region="batch-error"]');
    if (errEl) {
      errEl.hidden = !entry.error;
      if (errEl.textContent !== (entry.error || '')) errEl.textContent = entry.error || '';
    }
    const confirmBtn = layer.querySelector('[data-fid="bp-confirm"]');
    const repBtn = layer.querySelector('[data-fid="bp-repreview"]');
    const cancelBtn = layer.querySelector('[data-fid="bp-cancel"]');
    const label = layer.querySelector('[data-bp-label]');
    if (confirmBtn) confirmBtn.disabled = Boolean(entry.busy || entry.error) || ctx.readonly;
    if (repBtn) {
      repBtn.disabled = Boolean(entry.busy);
      repBtn.textContent = entry.busy && entry.phase === 'preview' ? '预览中…' : '重新预览';
    }
    if (cancelBtn) cancelBtn.disabled = Boolean(entry.busy);
    if (label) label.textContent = entry.busy && entry.phase === 'commit' ? '正在写入…' : '确认提交（一次写入）';
  },
  'skill-preview'(layer, _entry, ctx) {
    syncSkillPreviewModal(layer, ctx.ui.preview, ctx);
  },
  'compiled-preview'(layer, entry) {
    syncCompiledPreviewModal(layer, entry);
  },
  'quick-assign': updateQuickAssignList,
  'bypass-list'(layer, _entry, ctx) {
    updateBypassList(layer, ctx);
  },
};

export function updateModalDynamic(layer, entry, ctx) {
  MODAL_SYNC_HANDLERS[entry.type]?.(layer, entry, ctx);
}
