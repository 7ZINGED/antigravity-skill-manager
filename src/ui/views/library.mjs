import { esc, fmtNum, signedNum, mountPersistentSearch, setHtmlPreservingFocus } from '../dom.mjs';
import {
  buildLibraryItems,
  getMissingRefTotal,
  previewMembershipChange,
  collectMissingRefs,
} from '../state.mjs';
import { icon } from '../icons.mjs';
import { chipHtml, searchSlotHtml, sortSelectHtml } from './common.mjs';
import { updateSkillList } from './skill-list.mjs';

export function renderLibraryView(mainRoot, ctx) {
  let shell = mainRoot.querySelector(':scope > .sm-library[data-view="library"]');
  if (!shell) {
    mainRoot.innerHTML = `
      <div class="sm-library" data-view="library">
        <div class="sm-detail-head sm-lib-head">
          <div class="sm-lib-title-row">
            <h2 class="sm-detail-title">全部 Skill 库</h2>
            <span class="sm-hint-text">勾选左侧框多选 · Shift+Click 连选 · 底部批量预览后一次提交</span>
          </div>
          <div class="sm-toolbar-row">
            ${searchSlotHtml('library')}
            <div class="sm-sort-slot">${sortSelectHtml(ctx.ui.sortBy, 'Skill 库排序')}</div>
          </div>
          <div class="sm-lib-actions-row" data-region="lib-actions"></div>
          <div class="sm-chip-strip" data-region="lib-chips"></div>
        </div>
        <ul class="sm-skill-list" data-list="library-skills" aria-label="Skill 库列表"></ul>
      </div>
    `;
    shell = mainRoot.querySelector(':scope > .sm-library[data-view="library"]');
  }

  const data = ctx.data;
  const src = data.sourceStatus || {};
  const items = buildLibraryItems({
    data,
    query: ctx.ui.searches.library || '',
    filter: ctx.ui.libFilter,
    sortBy: ctx.ui.sortBy,
    selectedNames: ctx.ui.selectedSkillNames,
  });
  ctx.ui.lastLibraryOrder = items.filter((item) => !item.missing).map((item) => item.name);

  mountPersistentSearch(shell.querySelector('[data-search-slot="library"]'), 'library', {
    placeholder: `搜索 ${fmtNum(data.skills.length)} 个 Skill（空格分词 AND）…`,
    label: '搜索全部 Skill',
    value: ctx.ui.searches.library || '',
  });

  const sortSelect = shell.querySelector('select[data-action="sort-change"]');
  if (sortSelect && document.activeElement !== sortSelect) sortSelect.value = ctx.ui.sortBy;

  const missingTotal = getMissingRefTotal(data);
  const f = ctx.ui.libFilter;
  setHtmlPreservingFocus(
    shell.querySelector('[data-region="lib-chips"]'),
    [
      chipHtml({ filter: 'all', label: '全部', count: src.totalSkills ?? data.skills.length, active: f === 'all', action: 'lib-filter' }),
      chipHtml({ filter: 'global-enabled', label: '全局生效', count: src.globalEnabledCount ?? 0, active: f === 'global-enabled', action: 'lib-filter' }),
      chipHtml({ filter: 'ungrouped', label: '未分组', count: src.ungroupedCount ?? 0, active: f === 'ungrouped', action: 'lib-filter' }),
      chipHtml({ filter: 'invalid', label: '格式异常', count: src.invalidCount ?? 0, active: f === 'invalid', action: 'lib-filter' }),
      chipHtml({ filter: 'missing', label: '失效引用', count: missingTotal, active: f === 'missing', action: 'lib-filter' }),
    ].join(''),
  );

  const visibleNames = items.filter((item) => !item.missing).map((item) => item.name);
  const allVisibleSelected = visibleNames.length > 0 && visibleNames.every((n) => ctx.ui.selectedSkillNames.has(n));
  const refs = collectMissingRefs(data);

  setHtmlPreservingFocus(
    shell.querySelector('[data-region="lib-actions"]'),
    `
      <div class="sm-action-row">
        <button type="button" class="sm-btn sm" data-action="auto-classify" data-fid="lib-auto-classify" ${ctx.readonly || ctx.ui.autoClassifyBusy || (src.ungroupedCount || 0) === 0 ? 'disabled' : ''}>${icon('sparkles', 14)}${ctx.ui.autoClassifyBusy ? '正在生成建议…' : `自动归类未分组 (${src.ungroupedCount || 0})`}</button>
        ${refs.length > 0 ? `<button type="button" class="sm-btn sm warn" data-action="clean-all-missing" data-fid="clean-all-missing" ${ctx.readonly || ctx.ui.batchBusy ? 'disabled' : ''}>一键清理失效引用 (${refs.length})</button>` : ''}
        <button type="button" class="sm-btn sm ghost" data-action="toggle-select-visible" data-mode="${allVisibleSelected ? 'clear' : 'all'}" data-fid="toggle-select-visible" ${visibleNames.length === 0 ? 'disabled' : ''}>${allVisibleSelected ? '取消全选当前结果' : `全选当前结果 (${visibleNames.length})`}</button>
      </div>
    `,
  );

  updateSkillList(
    shell.querySelector('[data-list="library-skills"]'),
    items,
    ctx,
    '没有匹配的 Skill（可尝试减少搜索词或切换筛选）',
  );
}

export function renderBatchDockHtml(ctx) {
  const { data, ui } = ctx;
  if (!data || ui.view === 'settings') return '';
  const selectedNames = Array.from(ui.selectedSkillNames || []);
  if (selectedNames.length === 0) return '';

  const groups = data.globalGroups || [];
  const target = groups.find((g) => g.id === ui.batchTargetGroupId) || groups[0] || null;
  const skillMap = new Map(data.skills.map((s) => [s.name, Number(s.tokens) || 0]));
  let selTokens = 0;
  for (const name of selectedNames) selTokens += skillMap.get(name) || 0;

  const pv = target ? previewMembershipChange(data.skills, target.skills, selectedNames) : null;
  const dis = ctx.readonly || ui.batchBusy ? 'disabled' : '';

  const options = groups
    .map((g) => `<option value="${esc(g.id)}" ${target && g.id === target.id ? 'selected' : ''}>${esc(g.name)}</option>`)
    .join('');

  return `
    <div class="sm-batch-dock" role="region" aria-label="批量操作栏">
      <div class="sm-batch-info">
        <div class="sm-batch-info-top"><strong>已选 ${selectedNames.length} 个</strong><span>选中约 ~${fmtNum(selTokens)} tok</span></div>
        ${pv && target ? `<div class="sm-batch-preview-line" title="基于目标分组当前成员计算的净增预览，最终以 dryRun 结果为准">对「${esc(target.name)}」：加入净增 ${pv.addCount} 个 / ${signedNum(pv.addTokensDelta)} tok · 移出 ${pv.removeCount} 个</div>` : '<div class="sm-batch-preview-line">可直接从选中 Skill 新建分组</div>'}
      </div>
      <div class="sm-batch-controls">
        ${groups.length ? `<select class="sm-select sm-batch-target" data-action="batch-target-change" aria-label="批量操作目标分组" ${dis}>${options}</select>` : ''}
        <button type="button" class="sm-btn sm primary" data-action="batch-op" data-mode="add" data-fid="batch-add" ${dis || !target ? 'disabled' : ''}>加入</button>
        <button type="button" class="sm-btn sm" data-action="batch-op" data-mode="remove" data-fid="batch-remove" ${dis || !target ? 'disabled' : ''}>移出</button>
        <button type="button" class="sm-btn sm" data-action="batch-op" data-mode="move" data-fid="batch-move" ${dis || !target ? 'disabled' : ''} title="从其他全局分组移出选中项并加入目标分组">移动到</button>
        <button type="button" class="sm-btn sm" data-action="batch-create-group" data-fid="batch-create" ${dis}>从选中新建组</button>
        <button type="button" class="sm-btn sm ghost" data-action="clear-selection" data-fid="batch-clear" ${ui.batchBusy ? 'disabled' : ''}>清空</button>
      </div>
    </div>
  `;
}
