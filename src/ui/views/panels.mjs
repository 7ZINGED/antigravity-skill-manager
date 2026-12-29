import { esc, fmtNum, setHtmlPreservingFocus, mountPersistentSearch } from '../dom.mjs';
import { buildGroupSkillItems, getMissingSkillNames, findProjectByPath } from '../state.mjs';
import { badgeHtml, chipHtml, searchSlotHtml, sortSelectHtml } from './common.mjs';
import { panelShell } from './panel-shell.mjs';
import { cleanupShell, updateCleanupPanel } from './panels-cleanup.mjs';
import { contextMenuShell, contextPickerShell, updateContextPicker } from './panels-context.mjs';
import { updateSkillList } from './skill-list.mjs';

export function isPanelType(type) {
  return Object.prototype.hasOwnProperty.call(PANEL_HANDLERS, type);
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

function autoSummaryHtml(entry) {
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
    ${autoSummaryHtml(entry)}
    <div class="sm-subsection-label">命中建议（可逐项修改目标分组）</div>
    <div class="sm-auto-list">${suggestionRows}</div>
    <div class="sm-subsection-label sm-skipped-title">单独列出：格式异常跳过（${skipped.length}）</div>
    <div class="sm-auto-skipped">${skipRows || '<div class="sm-hint-text">没有因格式异常跳过的 Skill</div>'}</div>
  `;
}

function syncAutoFooter(layer, entry) {
  const count = Object.values(entry.assignments || {}).filter((gid) => Boolean(gid)).length;
  const labelEl = layer.querySelector('[data-auto-apply-label]');
  if (labelEl) labelEl.textContent = `应用归类 (${count})`;
  const applyBtn = layer.querySelector('[data-fid="auto-apply"]');
  if (applyBtn) applyBtn.disabled = entry.busy || count === 0;
  const repBtn = layer.querySelector('[data-fid="auto-repreview"]');
  if (repBtn) repBtn.disabled = entry.busy;
  const countText = layer.querySelector('[data-auto-selected-text]');
  if (countText) countText.textContent = entry.busy ? '正在提交归类…' : `已选目标 ${count} 项`;
}

function autoClassifyShell(entry) {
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
  const cache = (layer._smViewCache ||= {});
  const rev = entry._autoContentRev || 0;
  if (cache.autoRev !== rev) {
    cache.autoRev = rev;
    setHtmlPreservingFocus(layer.querySelector('[data-panel-region="auto-content"]'), autoContentHtml(entry, ctx));
  }
  const errEl = layer.querySelector('[data-panel-region="auto-error"]');
  if (errEl) {
    errEl.hidden = !entry.error;
    if (errEl.textContent !== (entry.error || '')) errEl.textContent = entry.error || '';
  }
  syncAutoFooter(layer, entry);
}

const PANEL_HANDLERS = {
  'exclusive-members': { shell: exclusiveShell, update: updateExclusivePanel },
  'auto-classify': { shell: autoClassifyShell, update: updateAutoPanel },
  'cleanup-legacy': { shell: cleanupShell, update: updateCleanupPanel },
  'context-picker': { shell: contextPickerShell, update: updateContextPicker },
  'context-menu': { shell: contextMenuShell, update: null },
};

export function renderPanelShell(entry, ctx) {
  return PANEL_HANDLERS[entry.type]?.shell(entry, ctx) || '';
}

export function updatePanelDynamic(layer, entry, ctx) {
  PANEL_HANDLERS[entry.type]?.update?.(layer, entry, ctx);
}
