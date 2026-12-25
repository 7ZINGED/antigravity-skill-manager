import {
  esc,
  fmtNum,
  setHtmlPreservingFocus,
  mountPersistentSearch,
  formatDate,
} from '../dom.mjs';
import {
  buildGroupSkillItems,
  getMissingSkillNames,
  globalToggleControlKey,
  findProjectByPath,
  tokenizeQuery,
  matchesQuery,
} from '../state.mjs';
import { icon } from '../icons.mjs';
import {
  badgeHtml,
  chipHtml,
  dotHtml,
  searchSlotHtml,
  sortSelectHtml,
  controlSwitchHtml,
} from './common.mjs';
import { updateSkillList } from './skill-list.mjs';

const PANEL_TYPES = new Set([
  'exclusive-members',
  'auto-classify',
  'cleanup-legacy',
  'context-picker',
  'context-menu',
]);

export function isPanelType(type) {
  return PANEL_TYPES.has(type);
}

function panelShell(entry, { title, subtitle = '', bodyHtml = '', footHtml = '', bottom = false, lockedBody = false }) {
  const id = `sm-panel-title-${String(entry.instanceId).replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return `
    <div class="sm-overlay-backdrop${bottom ? ' is-bottom' : ' is-drawer'}" data-action="backdrop-close">
      <div class="${bottom ? 'sm-sheet' : 'sm-drawer'}" role="dialog" aria-modal="true" aria-labelledby="${id}" tabindex="-1">
        <div class="sm-modal-head">
          <div class="sm-modal-head-text">
            <h3 id="${id}">${esc(title)}</h3>
            ${subtitle ? `<div class="sm-modal-sub" data-panel-subtitle>${esc(subtitle)}</div>` : ''}
          </div>
          <button type="button" class="sm-icon-btn" data-action="close-overlay" data-fid="close-overlay-head" aria-label="关闭" title="关闭（Esc）">${icon('close', 16)}</button>
        </div>
        <div class="sm-modal-body${lockedBody ? ' sm-body-locked' : ''}">${bodyHtml}</div>
        ${footHtml ? `<div class="sm-modal-foot">${footHtml}</div>` : ''}
      </div>
    </div>
  `;
}

function getExclusiveContext(entry, ctx) {
  const project = findProjectByPath(ctx.data.projects, entry.projectPath);
  const group = project
    ? (project.exclusiveGroups || []).find((g) => g.id === entry.groupId) || null
    : null;
  return { project, group };
}

function exclusiveShell(entry, ctx) {
  const { project, group } = getExclusiveContext(entry, ctx);
  return panelShell(entry, {
    lockedBody: true,
    title: group ? `专属分组：${group.name}` : '专属分组成员',
    subtitle: `${project?.name || ''} · 勾选整行立即写入，无需保存`,
    bodyHtml: `
      <div class="sm-modal-fixed-tools">
        <div class="sm-toolbar-row">
          ${searchSlotHtml('exclusive')}
          <div class="sm-sort-slot">${sortSelectHtml(ctx.ui.sortBy, '专属组成员排序')}</div>
        </div>
        <div class="sm-chip-strip" data-panel-region="ex-chips"></div>
      </div>
      <ul class="sm-skill-list sm-modal-skill-list" data-list="exclusive-skills" aria-label="专属分组成员列表"></ul>
    `,
    footHtml: `
      <span class="sm-hint-text sm-grow" data-panel-region="ex-count"></span>
      <button type="button" class="sm-btn sm" data-action="preview-compiled" data-scope="project" data-project-path="${esc(entry.projectPath)}" data-fid="ex-cp-preview">编译预览</button>
      <button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="ex-done">完成</button>
    `,
  });
}

function updateExclusivePanel(layer, entry, ctx) {
  const { project, group } = getExclusiveContext(entry, ctx);
  const ul = layer.querySelector('[data-list="exclusive-skills"]');
  const chipsEl = layer.querySelector('[data-panel-region="ex-chips"]');
  const countEl = layer.querySelector('[data-panel-region="ex-count"]');

  const headTitle = layer.querySelector('.sm-modal-head h3');
  const titleText = group ? `专属分组：${group.name}` : '专属分组成员';
  if (headTitle && headTitle.textContent !== titleText) headTitle.textContent = titleText;
  const subEl = layer.querySelector('[data-panel-subtitle]');
  if (subEl) {
    subEl.textContent = group
      ? `${project?.name || ''} · ${group.skillCount ?? (group.skills || []).length} 个成员 · 勾选立即写入`
      : '该专属分组已被删除';
  }

  if (!project || !group) {
    if (chipsEl) setHtmlPreservingFocus(chipsEl, '');
    if (countEl) countEl.textContent = '分组不存在';
    updateSkillList(ul, [], ctx, '该专属分组已被删除或项目不存在');
    return;
  }

  mountPersistentSearch(layer.querySelector('[data-search-slot="exclusive"]'), 'exclusive', {
    placeholder: '搜索名称或描述（空格分词）…',
    label: '搜索专属分组成员',
    value: ctx.ui.searches.exclusive || '',
  });

  const sortSel = layer.querySelector('select[data-action="sort-change"]');
  if (sortSel && document.activeElement !== sortSel) sortSel.value = ctx.ui.sortBy;

  const missing = getMissingSkillNames(group, ctx.data.skills);
  const f = entry.filter || 'all';
  const memberSet = new Set(group.skills || []);
  const presentMembers = ctx.data.skills.filter((s) => memberSet.has(s.name)).length;
  const ungrouped = ctx.data.skills.filter((s) => (s.groupIds || []).length === 0).length;

  const chips = [
    chipHtml({ filter: 'all', label: '全部', count: ctx.data.skills.length + missing.length, active: f === 'all', action: 'exclusive-filter' }),
    chipHtml({ filter: 'checked', label: '已加入', count: (group.skillCount ?? presentMembers) + missing.length, active: f === 'checked', action: 'exclusive-filter' }),
    chipHtml({ filter: 'unchecked', label: '未加入', count: Math.max(0, ctx.data.skills.length - presentMembers), active: f === 'unchecked', action: 'exclusive-filter' }),
    chipHtml({ filter: 'ungrouped', label: '未分组', count: ungrouped, active: f === 'ungrouped', action: 'exclusive-filter' }),
    chipHtml({ filter: 'missing', label: '失效引用', count: missing.length, active: f === 'missing', action: 'exclusive-filter' }),
  ];
  if (missing.length > 0) {
    chips.push(
      `<button type="button" class="sm-chip sm-chip-danger" data-action="clean-group-missing" data-group-id="${esc(group.id)}" data-scope="project" data-project-path="${esc(project.path)}" data-fid="ex-clean-missing" ${ctx.readonly || !project.exists ? 'disabled' : ''}>一键清理 (${missing.length})</button>`,
    );
  }
  if (chipsEl) setHtmlPreservingFocus(chipsEl, chips.join(''));

  const items = buildGroupSkillItems({
    skills: ctx.data.skills,
    group,
    scope: 'project',
    projectPath: project.path,
    query: ctx.ui.searches.exclusive || '',
    filter: f,
    sortBy: ctx.ui.sortBy,
    missingNames: missing,
  });
  for (const item of items) item.disabled = !project.exists;
  updateSkillList(ul, items, ctx, '没有匹配的 Skill');

  if (countEl) countEl.textContent = `已加入 ${group.skillCount ?? presentMembers} 个 · 失效 ${missing.length}`;
}

function autoSummaryHtml(entry, ctx) {
  const s = entry.summary || {};
  return `<div class="sm-mini-stats">
    <div class="sm-mini-stat"><span>未分组总数</span><strong>${fmtNum(s.totalUngrouped ?? 0)}</strong></div>
    <div class="sm-mini-stat"><span>建议归类</span><strong>${fmtNum(s.suggestedCount ?? entry.suggestions.length)}</strong></div>
    <div class="sm-mini-stat"><span>未匹配</span><strong>${fmtNum(s.unmatchedCount ?? 0)}</strong></div>
    <div class="sm-mini-stat"><span>异常跳过</span><strong>${fmtNum(s.invalidCount ?? entry.skippedInvalid.length)}</strong></div>
  </div>`;
}

function autoContentHtml(entry, ctx) {
  const groups = ctx.data.globalGroups || [];
  const suggestions = entry.suggestions || [];
  const skipped = entry.skippedInvalid || [];

  const suggestionRows = suggestions.length
    ? suggestions
        .map((item) => {
          const cur = Object.prototype.hasOwnProperty.call(entry.assignments, item.name)
            ? entry.assignments[item.name] || ''
            : item.suggestedGroupId || '';
          const rawConf = Number(item.confidence);
          const confPct = Number.isFinite(rawConf) ? Math.round(rawConf <= 1 ? rawConf * 100 : rawConf) : null;
          const options = [
            `<option value="" ${cur === '' ? 'selected' : ''}>暂不归类</option>`,
            ...groups.map(
              (g) => `<option value="${esc(g.id)}" ${cur === g.id ? 'selected' : ''}>${esc(g.name)}</option>`,
            ),
          ].join('');
          return `
            <div class="sm-auto-item" data-auto-row="${esc(item.name)}">
              <div class="sm-auto-main">
                <div class="sm-auto-name"><code>${esc(item.name)}</code>${confPct !== null ? badgeHtml(`置信度 ${confPct}%`, confPct >= 75 ? 'ok' : '') : ''}</div>
                <div class="sm-auto-reason">${esc(item.reason || '规则匹配建议')}</div>
              </div>
              <div class="sm-auto-select">
                <select class="sm-select" data-action="auto-assign-target" data-skill="${esc(item.name)}" data-fid="auto-sel:${esc(item.name)}" aria-label="为 ${esc(item.name)} 选择目标分组" ${entry.busy ? 'disabled' : ''}>${options}</select>
              </div>
            </div>
          `;
        })
        .join('')
    : `<div class="sm-empty-box">没有可自动归类的未分组建议${(entry.summary?.unmatchedCount || 0) > 0 ? '（存在未匹配项，可手动挑选分组）' : ''}</div>`;

  const skipRows = skipped.length
    ? skipped
        .map((item) => `<div class="sm-auto-skip-row"><code>${esc(item.name)}</code><span>${esc(item.issue || 'frontmatter 格式异常')}</span></div>`)
        .join('')
    : '';

  return `
    ${autoSummaryHtml(entry, ctx)}
    <div class="sm-subsection-label">命中建议（可逐项修改目标分组）</div>
    <div class="sm-auto-list">${suggestionRows}</div>
    <div class="sm-subsection-label sm-skipped-title">单独列出：格式异常跳过（${skipped.length}）</div>
    <div class="sm-auto-skipped">${skipRows || '<div class="sm-hint-text">没有因格式异常跳过的 Skill</div>'}</div>
  `;
}

function assignedAutoCount(entry) {
  return Object.values(entry.assignments || {}).filter((gid) => Boolean(gid)).length;
}

function syncAutoFooter(layer, entry) {
  const count = assignedAutoCount(entry);
  const labelEl = layer.querySelector('[data-auto-apply-label]');
  if (labelEl) labelEl.textContent = `应用归类 (${count})`;
  const applyBtn = layer.querySelector('[data-fid="auto-apply"]');
  if (applyBtn) applyBtn.disabled = entry.busy || count === 0;
  const repBtn = layer.querySelector('[data-fid="auto-repreview"]');
  if (repBtn) repBtn.disabled = entry.busy;
  const countText = layer.querySelector('[data-auto-selected-text]');
  if (countText) countText.textContent = entry.busy ? '正在提交归类…' : `已选目标 ${count} 项`;
}

function autoClassifyShell(entry, ctx) {
  return panelShell(entry, {
    title: '自动归类预览（dryRun）',
    subtitle: '仅未分组 Skill 参与建议；确认后一次性提交 assignments',
    bodyHtml: `
      <div class="sm-inline-alert is-danger" data-panel-region="auto-error" hidden></div>
      <div data-panel-region="auto-content"></div>
    `,
    footHtml: `
      <span class="sm-hint-text sm-grow" data-auto-selected-text></span>
      <button type="button" class="sm-btn sm" data-action="close-overlay" data-fid="auto-cancel" ${entry.busy ? 'disabled' : ''}>取消</button>
      <button type="button" class="sm-btn sm" data-action="refresh-auto-classify" data-fid="auto-repreview">重新预览</button>
      <button type="button" class="sm-btn primary sm" data-action="apply-auto-classify" data-fid="auto-apply"><span data-auto-apply-label>应用归类</span></button>
    `,
  });
}

function updateAutoPanel(layer, entry, ctx) {
  const rev = entry._autoContentRev || 0;
  if (layer._autoRev !== rev) {
    layer._autoRev = rev;
    setHtmlPreservingFocus(layer.querySelector('[data-panel-region="auto-content"]'), autoContentHtml(entry, ctx));
  }
  const errEl = layer.querySelector('[data-panel-region="auto-error"]');
  if (errEl) {
    errEl.hidden = !entry.error;
    if (errEl.textContent !== (entry.error || '')) errEl.textContent = entry.error || '';
  }
  syncAutoFooter(layer, entry);
}

function legacyKindInfo(kind) {
  if (kind === 'temp') return { label: '临时残留', badge: 'danger', action: '确认后直删' };
  if (kind === 'duplicate') return { label: '重复副本', badge: 'warn', action: '确认后直删' };
  return { label: '仅本地独有', badge: 'accent', action: '移入回收站（30 天）' };
}

function cleanupListHtml(entry, ctx) {
  const selected = new Set(entry.selected || []);
  const items = ctx.data.legacySkills || [];
  if (items.length === 0) {
    return `<div class="sm-empty-box">当前没有可清理的旧目录残留。</div>`;
  }
  return items
    .map((item) => {
      const info = legacyKindInfo(item.kind);
      const checked = selected.has(item.name);
      return `
        <label class="sm-legacy-row${checked ? ' is-checked' : ''}">
          <input type="checkbox" class="sm-skill-check" data-action="toggle-cleanup-item" data-name="${esc(item.name)}" data-fid="cl-item:${esc(item.name)}" ${checked ? 'checked' : ''} ${entry.busy || ctx.readonly ? 'disabled' : ''} />
          <span class="sm-legacy-main">
            <span class="sm-legacy-name">${esc(item.name)}</span>
            <span class="sm-legacy-sub">${info.action}</span>
          </span>
          ${badgeHtml(info.label, info.badge)}
        </label>
      `;
    })
    .join('');
}

function cleanupReportHtml(report) {
  if (!report) return '';
  const removed = Array.isArray(report.removed) ? report.removed : [];
  const trashed = Array.isArray(report.trashed) ? report.trashed : [];
  const errors = Array.isArray(report.errors) ? report.errors : [];
  const head = report.ok
    ? `<strong>本次清理完成：直接删除 ${removed.length} 项，移入 30 天回收站 ${trashed.length} 项。</strong>`
    : `<strong>部分项目未成功：已直接删除 ${removed.length} 项，已移入回收站 ${trashed.length} 项，失败 ${errors.length} 项。</strong>`;
  const errList = errors.length
    ? `<ul class="sm-compact-list">${errors.map((e) => `<li><code>${esc(e.name)}</code>：${esc(e.error)}</li>`).join('')}</ul>`
    : '';
  const trashNote = trashed.length
    ? `<div class="sm-hint-text">已移入回收站的目录可在下方「可恢复回收站」中随时恢复。</div>`
    : '';
  return head + errList + trashNote;
}

function trashListHtml(ctx, entry) {
  const items = ctx.data.trashItems || [];
  if (items.length === 0) return `<div class="sm-hint-text">回收站为空。</div>`;
  return items
    .map((item) => {
      const expiresTs = Date.parse(item.expiresAt || '');
      const daysLeft = Number.isFinite(expiresTs)
        ? Math.max(0, Math.ceil((expiresTs - Date.now()) / 86400000))
        : null;
      const busy = entry.restoringId === item.id;
      return `
        <div class="sm-trash-row">
          <div class="sm-trash-info">
            <div class="sm-trash-name"><code>${esc(item.originalName)}</code></div>
            <div class="sm-legacy-sub">移入时间 ${esc(formatDate(item.trashedAt))} · ${daysLeft !== null ? `剩余约 ${daysLeft} 天` : `到期 ${esc(formatDate(item.expiresAt))}`}</div>
            <div class="sm-path-text" title="${esc(item.originalPath || '')}">${esc(item.originalPath || '')}</div>
          </div>
          <button type="button" class="sm-btn sm" data-action="restore-trash" data-id="${esc(item.id)}" data-fid="trash-r:${esc(item.id)}" ${busy || entry.busy || ctx.readonly ? 'disabled' : ''}>${busy ? '恢复中…' : '恢复'}</button>
        </div>
      `;
    })
    .join('');
}

export function syncCleanupCounts(layer, entry) {
  const selectedCount = (entry.selected || []).length;
  const countEl = layer.querySelector('[data-panel-region="cleanup-count"]');
  if (countEl) {
    const total = (entry._totalLegacy ?? selectedCount);
    countEl.textContent = `已选 ${selectedCount} / ${total} 项（按类别分级处理）`;
  }
  const submitLabel = layer.querySelector('[data-cleanup-submit-label]');
  if (submitLabel) submitLabel.textContent = `确认处理 (${selectedCount})`;
  const submitBtn = layer.querySelector('[data-fid="cleanup-submit"]');
  if (submitBtn) submitBtn.disabled = entry.busy || selectedCount === 0;
}

function cleanupShell(entry, ctx) {
  const paths = ctx.data.paths || {};
  const legacyCount = ctx.data.legacySkills.length;
  entry._totalLegacy = legacyCount;
  return panelShell(entry, {
    title: '清理旧版直连目录',
    subtitle: `目录位置：${paths.legacySkillsDir || '~/.gemini/config/skills'}`,
    bodyHtml: `
      <div class="sm-inline-alert is-warn">
        <strong>按类别分级处理，绝不触碰源目录。</strong>
        <ul class="sm-compact-list">
          <li><code>duplicate</code> 重复副本 / <code>temp</code> 临时残留：确认后直接删除（链接仅解除链接）。</li>
          <li><code>local-only</code> 仅本地独有：移入 30 天回收站，可在下方一键恢复。</li>
        </ul>
        <div class="sm-hint-text">源目录 <code>${esc(paths.sourceSkillsDir || '')}</code> 不会被修改。建议同时在 CC Switch 中关闭向 Antigravity 的同步。</div>
      </div>
      <div class="sm-inline-alert ${entry.report && !entry.report.ok ? 'is-danger' : 'is-ok'}" data-panel-region="cleanup-report" ${entry.report ? '' : 'hidden'}></div>
      <div class="sm-toolbar-subrow">
        <span class="sm-hint-text" data-panel-region="cleanup-count"></span>
        <div class="sm-action-row">
          <button type="button" class="sm-btn sm ghost" data-action="cleanup-select-defaults" data-fid="cl-def" ${entry.busy || ctx.readonly ? 'disabled' : ''}>推荐勾选</button>
          <button type="button" class="sm-btn sm ghost" data-action="cleanup-select-none" data-fid="cl-none" ${entry.busy || ctx.readonly ? 'disabled' : ''}>全不选</button>
        </div>
      </div>
      <div class="sm-legacy-list" data-panel-region="cleanup-list"></div>
      <details class="sm-trash-details" data-panel-region="trash-details" ${entry.openTrash ? 'open' : ''}>
        <summary><span data-trash-summary-text>可恢复回收站</span></summary>
        <div class="sm-trash-body" data-panel-region="trash-list"></div>
      </details>
    `,
    footHtml: `
      <button type="button" class="sm-btn" data-action="close-overlay" data-fid="cleanup-close">关闭</button>
      <button type="button" class="sm-btn danger" data-action="submit-cleanup-legacy" data-fid="cleanup-submit" ${ctx.readonly ? 'disabled' : ''}><span data-cleanup-submit-label>确认处理</span></button>
    `,
  });
}

function updateCleanupPanel(layer, entry, ctx) {
  const legacy = ctx.data.legacySkills || [];
  const validNames = new Set(legacy.map((x) => x.name));
  if (entry._prunedSig !== legacy.map((x) => x.name).join('|')) {
    entry._prunedSig = legacy.map((x) => x.name).join('|');
    entry.selected = (entry.selected || []).filter((n) => validNames.has(n));
  }
  entry._totalLegacy = legacy.length;

  const rev = entry._cleanupRev || 0;
  if (layer._cleanupRev !== rev || layer._cleanupLegacyCount !== legacy.length) {
    layer._cleanupRev = rev;
    layer._cleanupLegacyCount = legacy.length;
    setHtmlPreservingFocus(layer.querySelector('[data-panel-region="cleanup-list"]'), cleanupListHtml(entry, ctx));
  }

  syncCleanupCounts(layer, entry);

  const reportEl = layer.querySelector('[data-panel-region="cleanup-report"]');
  if (reportEl && layer._reportRef !== entry.report) {
    layer._reportRef = entry.report || null;
    reportEl.hidden = !entry.report;
    reportEl.className = `sm-inline-alert ${entry.report && entry.report.ok ? 'is-ok' : 'is-danger'}`;
    reportEl.innerHTML = entry.report ? cleanupReportHtml(entry.report) : '';
  }

  const summaryText = layer.querySelector('[data-trash-summary-text]');
  if (summaryText) summaryText.textContent = `可恢复回收站（${ctx.data.trashItems.length}）· 保留 30 天`;

  const trashSig = `${ctx.data.trashItems.map((t) => t.id).join(',')}|${entry.restoringId || ''}|${entry.busy}|${ctx.readonly}`;
  if (layer._trashSig !== trashSig) {
    layer._trashSig = trashSig;
    setHtmlPreservingFocus(layer.querySelector('[data-panel-region="trash-list"]'), trashListHtml(ctx, entry));
  }
}

function contextPickerShell(entry) {
  const isGlobal = entry.kind === 'global';
  return panelShell(entry, {
    title: isGlobal ? '选择全局分组' : '选择项目',
    subtitle: '支持多关键词搜索，点名称切换上下文',
    bottom: true,
    bodyHtml: `
      <div class="sm-modal-fixed-tools">
        ${searchSlotHtml('context')}
      </div>
      <div class="sm-context-list" data-panel-region="context-list"></div>
    `,
    footHtml: isGlobal
      ? `<button type="button" class="sm-btn sm" data-action="auto-classify" data-close-sheet="1" data-fid="ctx-auto-cl">自动归类未分组</button><span class="sm-grow"></span><button type="button" class="sm-btn primary sm" data-action="open-create-global" data-close-sheet="1" data-fid="ctx-new-g">+ 新建分组</button>`
      : `<span class="sm-hint-text sm-grow">目录不存在的项目不可开启开关</span><button type="button" class="sm-btn primary sm" data-action="open-add-project" data-close-sheet="1" data-fid="ctx-add-p">+ 添加项目</button>`,
  });
}

function updateContextPicker(layer, entry, ctx) {
  mountPersistentSearch(layer.querySelector('[data-search-slot="context"]'), 'context', {
    placeholder: entry.kind === 'global' ? '搜索分组名称或描述…' : '搜索项目名称或路径…',
    label: entry.kind === 'global' ? '搜索全局分组' : '搜索项目',
    value: ctx.ui.searches.context || '',
  });

  const tokens = tokenizeQuery(ctx.ui.searches.context || '');
  const listEl = layer.querySelector('[data-panel-region="context-list"]');
  let html = '';

  if (entry.kind === 'global') {
    const groups = (ctx.data.globalGroups || []).filter((g) => matchesQuery(g, tokens));
    html = groups.length
      ? groups
          .map((g) => {
            const sel = g.id === ctx.ui.selectedGlobalGroupId;
            const pending = ctx.isPending(globalToggleControlKey(g.id));
            return `
              <div class="sm-context-item${sel ? ' is-selected' : ''}">
                <button type="button" class="sm-context-select" data-action="context-select-group" data-group-id="${esc(g.id)}" data-fid="ctx-pick-g:${esc(g.id)}">
                  ${dotHtml(g.color)}
                  <span class="sm-context-item-text">
                    <span class="sm-context-item-name">${esc(g.name)}</span>
                    <span class="sm-context-item-sub">${g.skillCount ?? (g.skills || []).length} 个 · ~${fmtNum(g.tokens)} tok${g.enabled ? ' · 全局已开' : ''}</span>
                  </span>
                </button>
                ${controlSwitchHtml({
                  action: 'toggle-global-group',
                  checked: ctx.pendingValue(globalToggleControlKey(g.id), Boolean(g.enabled)),
                  pending,
                  disabled: ctx.readonly || pending,
                  label: `全局开启「${g.name}」`,
                  dataset: { groupId: g.id },
                  fid: `ctx-gt:${g.id}`,
                })}
              </div>
            `;
          })
          .join('')
      : `<div class="sm-empty-box">没有匹配的全局分组</div>`;
  } else {
    const projects = (ctx.data.projects || []).filter((p) =>
      matchesQuery({ name: p.name, description: p.path, path: p.path }, tokens),
    );
    html = projects.length
      ? projects
          .map((p) => {
            const sel = Boolean(ctx.selectedProject && ctx.selectedProject.path === p.path);
            return `
              <div class="sm-context-item${sel ? ' is-selected' : ''}">
                <button type="button" class="sm-context-select" data-action="context-select-project" data-project-path="${esc(p.path)}" data-path="${esc(p.path)}" data-fid="ctx-pick-p:${esc(p.pathKey || p.path)}">
                  <span class="sm-context-item-text">
                    <span class="sm-context-item-name">${esc(p.name)}</span>
                    <span class="sm-context-item-sub">${p.exists ? esc(p.path) : '目录不存在'}</span>
                  </span>
                  ${!p.exists ? badgeHtml('缺失', 'danger') : p.isGitRepo ? badgeHtml('Git', 'mono') : ''}
                </button>
              </div>
            `;
          })
          .join('')
      : `<div class="sm-empty-box">没有匹配的项目</div>`;
  }
  setHtmlPreservingFocus(listEl, html);
}

function contextMenuShell(entry, ctx) {
  const disWrite = ctx.readonly ? 'disabled' : '';
  const items = [];
  const pushBtn = (label, action, extraAttrs = '', danger = false) => {
    items.push(
      `<button type="button" class="sm-menu-item${danger ? ' danger' : ''}" data-action="${action}" data-close-sheet="1" ${extraAttrs}>${esc(label)}</button>`,
    );
  };

  if (entry.kind === 'global') {
    pushBtn('新建全局分组', 'open-create-global', disWrite);
    const ungrouped = ctx.data.sourceStatus?.ungroupedCount || 0;
    pushBtn(`自动归类未分组项 (${ungrouped})`, 'auto-classify', ctx.readonly || ungrouped === 0 ? 'disabled' : '');
    const sel = ctx.data.globalGroups.find((g) => g.id === ctx.ui.selectedGlobalGroupId);
    if (sel) {
      const groups = ctx.data.globalGroups;
      const idx = groups.findIndex((g) => g.id === sel.id);
      pushBtn(`编辑当前分组：${sel.name}`, 'edit-global', `data-group-id="${esc(sel.id)}" ${disWrite}`);
      pushBtn('复制当前分组', 'open-duplicate-group', `data-scope="global" data-group-id="${esc(sel.id)}" ${disWrite}`);
      pushBtn('合并到其他分组…', 'open-merge-global', `data-group-id="${esc(sel.id)}" ${ctx.readonly || groups.length < 2 ? 'disabled' : ''}`);
      pushBtn('上移当前分组', 'reorder-global', `data-dir="-1" data-group-id="${esc(sel.id)}" ${ctx.readonly || idx <= 0 ? 'disabled' : ''}`);
      pushBtn('下移当前分组', 'reorder-global', `data-dir="1" data-group-id="${esc(sel.id)}" ${ctx.readonly || idx < 0 || idx >= groups.length - 1 ? 'disabled' : ''}`);
      pushBtn('预览全局 skills.json', 'preview-compiled', 'data-scope="global"');
      pushBtn('删除当前分组', 'open-delete-global', `data-group-id="${esc(sel.id)}" ${disWrite}`, true);
    }
  } else {
    pushBtn('添加项目目录', 'open-add-project', '');
    const p = ctx.selectedProject;
    if (p) {
      pushBtn('新建项目专属分组', 'open-create-exclusive', `data-project-path="${esc(p.path)}" ${!p.exists || ctx.readonly ? 'disabled' : ''}`);
      pushBtn('预览 .agents/skills.json', 'preview-compiled', `data-scope="project" data-project-path="${esc(p.path)}"`);
      if (p.discovered) {
        pushBtn('清除项目配置', 'clear-project-config', `data-project-path="${esc(p.path)}" ${disWrite}`);
      } else if (p.manual) {
        pushBtn('移除项目', 'open-remove-project', `data-project-path="${esc(p.path)}" ${disWrite}`, true);
      }
    }
  }

  return panelShell(entry, {
    title: entry.kind === 'global' ? '分组操作' : '项目操作',
    bottom: true,
    bodyHtml: `<div class="sm-menu-list">${items.join('')}</div>`,
    footHtml: `<button type="button" class="sm-btn sm" data-action="close-overlay" data-fid="ctx-menu-cancel">取消</button>`,
  });
}

export function renderPanelShell(entry, ctx) {
  switch (entry.type) {
    case 'exclusive-members':
      return exclusiveShell(entry, ctx);
    case 'auto-classify':
      return autoClassifyShell(entry, ctx);
    case 'cleanup-legacy':
      return cleanupShell(entry, ctx);
    case 'context-picker':
      return contextPickerShell(entry);
    case 'context-menu':
      return contextMenuShell(entry, ctx);
    default:
      return '';
  }
}

export function updatePanelDynamic(layer, entry, ctx) {
  switch (entry.type) {
    case 'exclusive-members':
      updateExclusivePanel(layer, entry, ctx);
      break;
    case 'auto-classify':
      updateAutoPanel(layer, entry, ctx);
      break;
    case 'cleanup-legacy':
      updateCleanupPanel(layer, entry, ctx);
      break;
    case 'context-picker':
      updateContextPicker(layer, entry, ctx);
      break;
    case 'context-menu':
      break;
  }
}
