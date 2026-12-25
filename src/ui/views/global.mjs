import { esc, fmtNum, mountPersistentSearch, setHtmlPreservingFocus } from '../dom.mjs';
import {
  buildGroupSkillItems,
  computeNetAddTokens,
  getMissingSkillNames,
  globalToggleControlKey,
} from '../state.mjs';
import { icon } from '../icons.mjs';
import {
  badgeHtml,
  chipHtml,
  contextBarHtml,
  controlSwitchHtml,
  dotHtml,
  searchSlotHtml,
  sortSelectHtml,
} from './common.mjs';
import { updateGlobalNavList } from './nav.mjs';
import { updateSkillList } from './skill-list.mjs';

function globalToggleMarkup(group, ctx, fidPrefix = 'sw-gt') {
  const key = globalToggleControlKey(group.id);
  const pending = ctx.isPending(key);
  const checked = ctx.pendingValue(key, Boolean(group.enabled));
  return controlSwitchHtml({
    action: 'toggle-global-group',
    checked,
    pending,
    disabled: ctx.readonly || pending,
    label: `全局开启分组「${group.name}」`,
    title: checked ? '点击关闭全局生效（立即写入）' : '点击开启全局生效（立即写入）',
    fid: `${fidPrefix}:${group.id}`,
    dataset: { groupId: group.id },
  });
}

function summaryHtml(selected, ctx) {
  if (!selected) {
    return `<div class="sm-empty-panel"><p>还没有选择全局分组。</p><button type="button" class="sm-btn primary sm" data-action="open-create-global" data-fid="empty-new-global">+ 新建全局分组</button></div>`;
  }
  const groups = ctx.data.globalGroups;
  const index = groups.findIndex((g) => g.id === selected.id);
  const reorderPending = ctx.isPending('global-reorder');
  const readonlyDis = ctx.readonly || reorderPending ? 'disabled' : '';
  const otherEnabledNames = new Set();
  for (const g of groups) {
    if (g.enabled && g.id !== selected.id) {
      for (const s of g.skills || []) otherEnabledNames.add(s);
    }
  }
  const net = computeNetAddTokens(selected.skills, otherEnabledNames, ctx.data.skills);
  const missing = getMissingSkillNames(selected, ctx.data.skills).length;

  return `
    <div class="sm-detail-head">
      <div class="sm-detail-top">
        <div class="sm-detail-title-row">
          ${dotHtml(selected.color, 'sm-dot-lg')}
          <h2 class="sm-detail-title" title="${esc(selected.description || selected.name)}">${esc(selected.name)}</h2>
          ${selected.enabled ? badgeHtml('全局已开启', 'ok') : badgeHtml('全局未开启', '')}
          ${missing > 0 ? badgeHtml(`失效引用 ${missing}`, 'danger') : ''}
        </div>
        <label class="sm-inline-switch-label">
          <span>全局开关</span>
          ${globalToggleMarkup(selected, ctx, 'detail-gt')}
        </label>
      </div>
      <div class="sm-meta-line">
        <span><strong>${selected.skillCount ?? (selected.skills || []).length}</strong> 个 Skill</span>
        <span>~<strong>${fmtNum(selected.tokens)}</strong> tok</span>
        <span>开启净增 <strong>~${fmtNum(selected.netAddTokens ?? net.tokens)}</strong> tok</span>
        ${(selected.missingCount || missing) ? `<span class="sm-danger-text">含 ${selected.missingCount ?? missing} 个失效引用</span>` : ''}
      </div>
      ${selected.description ? `<p class="sm-detail-desc">${esc(selected.description)}</p>` : ''}
      <div class="sm-action-row">
        <button type="button" class="sm-btn sm" data-action="edit-global" data-group-id="${esc(selected.id)}" data-fid="act-edit-g" ${ctx.readonly ? 'disabled' : ''}>${icon('edit', 14)}编辑</button>
        <button type="button" class="sm-btn sm" data-action="open-duplicate-group" data-scope="global" data-group-id="${esc(selected.id)}" data-fid="act-dup-g" ${ctx.readonly ? 'disabled' : ''}>${icon('copy', 14)}复制</button>
        <button type="button" class="sm-btn sm" data-action="open-merge-global" data-group-id="${esc(selected.id)}" data-fid="act-merge-g" ${ctx.readonly || groups.length < 2 ? 'disabled' : ''}>${icon('merge', 14)}合并到…</button>
        <button type="button" class="sm-btn sm" data-action="reorder-global" data-dir="-1" data-group-id="${esc(selected.id)}" data-fid="act-up-g" ${readonlyDis || index <= 0 ? 'disabled' : ''} title="上移分组">${icon('chevron-up', 14)}上移</button>
        <button type="button" class="sm-btn sm" data-action="reorder-global" data-dir="1" data-group-id="${esc(selected.id)}" data-fid="act-down-g" ${readonlyDis || index < 0 || index >= groups.length - 1 ? 'disabled' : ''} title="下移分组">${icon('chevron-down', 14)}下移</button>
        <button type="button" class="sm-btn sm" data-action="preview-compiled" data-scope="global" data-fid="act-preview-gc">预览 skills.json</button>
        <button type="button" class="sm-btn sm danger-ghost" data-action="open-delete-global" data-group-id="${esc(selected.id)}" data-fid="act-del-g" ${ctx.readonly ? 'disabled' : ''}>删除分组</button>
      </div>
    </div>
  `;
}

function groupChipsHtml(selected, ctx) {
  if (!selected) return '';
  const f = ctx.ui.groupFilter;
  const skills = ctx.data.skills;
  const missingCount = getMissingSkillNames(selected, skills).length;
  const memberSet = new Set(selected.skills || []);
  const presentMembers = skills.filter((s) => memberSet.has(s.name)).length;
  const ungrouped = skills.filter((s) => (s.groupIds || []).length === 0).length;
  const groupIdAttr = `data-group-id="${esc(selected.id)}"`;

  const chips = [
    chipHtml({ filter: 'all', label: '全部', count: skills.length + missingCount, active: f === 'all', action: 'group-filter' }),
    chipHtml({ filter: 'checked', label: '已加入', count: (selected.skillCount ?? presentMembers) + missingCount, active: f === 'checked', action: 'group-filter' }),
    chipHtml({ filter: 'unchecked', label: '未加入', count: Math.max(0, skills.length - presentMembers), active: f === 'unchecked', action: 'group-filter' }),
    chipHtml({ filter: 'ungrouped', label: '未分组', count: ungrouped, active: f === 'ungrouped', action: 'group-filter' }),
    chipHtml({ filter: 'missing', label: '失效引用', count: missingCount, active: f === 'missing', action: 'group-filter' }),
  ];
  if (missingCount > 0) {
    chips.push(
      `<button type="button" class="sm-chip sm-chip-danger" data-action="clean-group-missing" ${groupIdAttr} data-fid="chip-clean-missing" ${ctx.readonly ? 'disabled' : ''} title="预览后一键清理该分组的全部失效引用">一键清理失效 (${missingCount})</button>`,
    );
  }
  return chips.join('');
}

function buildGroupToolbar(container, ctx) {
  if (!container || container.dataset.built === '1') return;
  container.dataset.built = '1';
  container.innerHTML = `
    <div class="sm-detail-toolbar">
      <div class="sm-toolbar-row">
        ${searchSlotHtml('group')}
        <div class="sm-sort-slot">${sortSelectHtml(ctx.ui.sortBy, '组内列表排序')}</div>
      </div>
      <div class="sm-toolbar-subrow">
        <span class="sm-hint-text">勾选整行立即保存 · 右侧色点为所属其他分组</span>
        <div class="sm-toolbar-bulk" data-region="group-filter-bulk"></div>
      </div>
    </div>
  `;
}

export function renderGlobalView(mainRoot, ctx) {
  let split = mainRoot.querySelector(':scope > .sm-split[data-view="global"]');
  if (!split) {
    mainRoot.innerHTML = `
      <div class="sm-split" data-view="global">
        <aside class="sm-sidebar" aria-label="全局分组列表">
          <div class="sm-sidebar-head">
            <strong>全局分组</strong>
            <button type="button" class="sm-btn primary sm" data-action="open-create-global" data-fid="new-global">${icon('plus', 14)}新建</button>
          </div>
          <div class="sm-sidebar-actions">
            <button type="button" class="sm-btn sm sm-grow" data-action="auto-classify" data-fid="auto-classify-side" ${ctx.readonly || ctx.ui.autoClassifyBusy ? 'disabled' : ''}>${icon('sparkles', 14)}<span data-auto-label>自动归类</span></button>
            <button type="button" class="sm-icon-btn" data-action="preview-compiled" data-scope="global" data-fid="preview-global-json" title="预览全局 skills.json" aria-label="预览全局 skills.json">${icon('file', 15)}</button>
          </div>
          <ul class="sm-nav-list" data-list="global-nav" aria-label="全局分组"></ul>
        </aside>
        <section class="sm-detail" aria-label="全局分组详情">
          <div data-region="global-context"></div>
          <div data-region="group-summary"></div>
          <div data-region="group-toolbar-wrap"></div>
          <div class="sm-chip-strip" data-region="group-chips"></div>
          <ul class="sm-skill-list" data-list="group-skills" aria-label="分组 Skill 列表"></ul>
        </section>
      </div>
    `;
    split = mainRoot.querySelector(':scope > .sm-split[data-view="global"]');
    buildGroupToolbar(split.querySelector('[data-region="group-toolbar-wrap"]'), ctx);
  }

  buildGroupToolbar(split.querySelector('[data-region="group-toolbar-wrap"]'), ctx);
  const data = ctx.data;
  const selected =
    data.globalGroups.find((g) => g.id === ctx.ui.selectedGlobalGroupId) || data.globalGroups[0] || null;

  updateGlobalNavList(split.querySelector('[data-list="global-nav"]'), data.globalGroups, ctx);

  const autoBtn = split.querySelector('[data-fid="auto-classify-side"]');
  if (autoBtn) {
    autoBtn.disabled = ctx.readonly || ctx.ui.autoClassifyBusy || (data.sourceStatus?.ungroupedCount || 0) === 0;
    const label = autoBtn.querySelector('[data-auto-label]');
    if (label) label.textContent = ctx.ui.autoClassifyBusy ? '正在生成建议…' : `自动归类未分组 (${data.sourceStatus?.ungroupedCount || 0})`;
  }

  const contextEl = split.querySelector('[data-region="global-context"]');
  if (contextEl) {
    const switchMarkup = selected ? globalToggleMarkup(selected, ctx, 'ctx-gt') : '';
    const html = contextBarHtml({ label: '当前分组', name: selected?.name || '未选择分组', switchMarkup });
    setHtmlPreservingFocus(contextEl, html);
  }

  setHtmlPreservingFocus(split.querySelector('[data-region="group-summary"]'), summaryHtml(selected, ctx));

  const searchInput = mountPersistentSearch(
    split.querySelector('[data-search-slot="group"]'),
    'group',
    {
      placeholder: '搜索名称或描述（空格分词）…',
      label: '搜索分组候选 Skill',
      value: ctx.ui.searches.group || '',
    },
  );
  void searchInput;

  const sortSelect = split.querySelector('select[data-action="sort-change"]');
  if (sortSelect && document.activeElement !== sortSelect) sortSelect.value = ctx.ui.sortBy;

  const listRegion = split.querySelector('[data-region="group-chips"]');
  setHtmlPreservingFocus(listRegion, groupChipsHtml(selected, ctx));

  const items = selected
    ? buildGroupSkillItems({
        skills: data.skills,
        group: selected,
        scope: 'global',
        query: ctx.ui.searches.group || '',
        filter: ctx.ui.groupFilter,
        sortBy: ctx.ui.sortBy,
      })
    : [];

  const bulkRegion = split.querySelector('[data-region="group-filter-bulk"]');
  if (bulkRegion) {
    const realVisible = items.filter((item) => !item.missing).length;
    const dis = ctx.readonly || ctx.ui.batchBusy || !selected || realVisible === 0 ? 'disabled' : '';
    setHtmlPreservingFocus(
      bulkRegion,
      selected
        ? `<button type="button" class="sm-btn sm ghost" data-action="bulk-filtered" data-mode="add" data-group-id="${esc(selected.id)}" data-fid="bulk-add-f" ${dis} title="先 dryRun 预览再加入当前筛选出的全部 Skill">筛选结果加入</button><button type="button" class="sm-btn sm ghost" data-action="bulk-filtered" data-mode="remove" data-group-id="${esc(selected.id)}" data-fid="bulk-rm-f" ${dis} title="先 dryRun 预览再移出当前筛选出的全部 Skill">筛选结果移出</button>`
        : '',
    );
  }

  updateSkillList(
    split.querySelector('[data-list="group-skills"]'),
    items,
    ctx,
    selected ? '没有匹配的 Skill' : '请先新建或选择一个全局分组',
  );
}
