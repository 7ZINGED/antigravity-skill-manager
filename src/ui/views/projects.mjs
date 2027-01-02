import { esc, fmtNum, setHtmlPreservingFocus } from '../dom.mjs';
import {
  getProjectOverlayState,
  getMissingSkillNames,
  projectToggleControlKey,
} from '../state.mjs';
import { icon } from '../icons.mjs';
import {
  badgeHtml,
  chipHtml,
  contextBarHtml,
  controlSwitchHtml,
  dotHtml,
} from './common.mjs';
import { updateProjectNavList } from './nav.mjs';
import { renderProjectSummaryCard } from './projects-summary.mjs';

function globalOverlaysHtml(project, ctx) {
  const f = ctx.ui.projectOverlayFilter;
  const pinnedIds = new Set(project.enabledGlobalGroupIds || []);
  const list = ctx.data.globalGroups.filter((g) => {
    const pinned = pinnedIds.has(g.id);
    if (f === 'active') return g.enabled || pinned;
    if (f === 'pinned') return pinned;
    return true;
  });

  if (list.length === 0) {
    return `<div class="sm-empty-box">当前筛选下没有全局分组</div>`;
  }

  return `<div class="sm-overlay-list">${list
    .map((g) => {
      const pinned = pinnedIds.has(g.id);
      const st = getProjectOverlayState(Boolean(g.enabled), pinned);
      const key = projectToggleControlKey(project.path, 'global', g.id);
      const pending = ctx.isPending(key);
      const checked = ctx.pendingValue(key, st.switchChecked);
      const disabled = !project.exists || ctx.readonly || pending;
      return `
        <div class="sm-overlay-card state-${st.key}">
          <label class="sm-overlay-hit">
            ${dotHtml(g.color)}
            <span class="sm-overlay-info">
              <span class="sm-overlay-title-line"><span class="sm-overlay-name">${esc(g.name)}</span>${badgeHtml(st.label, st.badgeKind)}${st.redundantPin ? badgeHtml('pin 可取消', 'warn') : ''}</span>
              <span class="sm-overlay-hint">${esc(st.hint)}</span>
              <span class="sm-overlay-meta">${g.skillCount ?? (g.skills || []).length} 个 · ~${fmtNum(g.tokens)} tok</span>
            </span>
            ${controlSwitchHtml({
              action: 'toggle-project-group',
              checked,
              disabled,
              pending,
              label: `在「${project.name}」叠加全局分组「${g.name}」`,
              title: st.hint,
              fid: `ptg:${g.id}`,
              dataset: { projectPath: project.path, kind: 'global', groupId: g.id },
            })}
          </label>
        </div>
      `;
    })
    .join('')}</div>`;
}

function exclusiveCardsHtml(project, ctx) {
  const groups = project.exclusiveGroups || [];
  if (groups.length === 0) {
    return `<div class="sm-empty-box">还没有项目专属分组。点击上方「+ 新建专属分组」，从 Skill 源库中挑选仅本项目使用的成员。</div>`;
  }
  return `<div class="sm-card-grid">${groups
    .map((g) => {
      const key = projectToggleControlKey(project.path, 'exclusive', g.id);
      const pending = ctx.isPending(key);
      const checked = ctx.pendingValue(key, Boolean(g.enabled));
      const missing = getMissingSkillNames(g, ctx.data.skills).length;
      const disWrite = ctx.readonly ? 'disabled' : '';
      return `
        <div class="sm-card sm-exclusive-card${checked ? ' is-active' : ''}">
          <div class="sm-card-head">
            <div class="sm-card-title">${dotHtml(g.color)}<strong>${esc(g.name)}</strong></div>
            ${controlSwitchHtml({
              action: 'toggle-project-group',
              checked,
              pending,
              disabled: !project.exists || ctx.readonly || pending,
              label: `开启专属分组「${g.name}」`,
              title: checked ? '关闭该专属分组在本项目的生效' : '开启该专属分组在本项目的生效',
              fid: `pte:${g.id}`,
              dataset: { projectPath: project.path, kind: 'exclusive', groupId: g.id },
            })}
          </div>
          ${g.description ? `<div class="sm-card-desc">${esc(g.description)}</div>` : ''}
          <div class="sm-card-desc">${g.skillCount ?? (g.skills || []).length} 个 · ~${fmtNum(g.tokens)} tok ${missing ? `<span class="sm-danger-text">· 失效引用 ${missing}</span>` : ''}</div>
          <div class="sm-card-foot">
            <div class="sm-card-foot-left">
              <button type="button" class="sm-btn sm" data-action="open-exclusive-members" data-project-path="${esc(project.path)}" data-group-id="${esc(g.id)}" data-filter="all" data-fid="exm-${g.id}">成员</button>
              ${missing ? `<button type="button" class="sm-btn sm warn" data-action="open-exclusive-members" data-project-path="${esc(project.path)}" data-group-id="${esc(g.id)}" data-filter="missing" data-fid="exmm-${g.id}">失效 ${missing}</button>` : ''}
            </div>
            <div class="sm-card-foot-left">
              <button type="button" class="sm-btn sm ghost" data-action="open-edit-exclusive" data-project-path="${esc(project.path)}" data-group-id="${esc(g.id)}" data-fid="exe-${g.id}" ${disWrite}>编辑</button>
              <button type="button" class="sm-btn sm ghost" data-action="open-duplicate-group" data-scope="project" data-project-path="${esc(project.path)}" data-group-id="${esc(g.id)}" data-fid="exd-${g.id}" ${disWrite}>复制</button>
              <button type="button" class="sm-btn sm danger-ghost" data-action="open-delete-exclusive" data-project-path="${esc(project.path)}" data-group-id="${esc(g.id)}" data-fid="exdel-${g.id}" ${disWrite}>删除</button>
            </div>
          </div>
        </div>
      `;
    })
    .join('')}</div>`;
}

export function renderProjectsView(mainRoot, ctx) {
  let split = mainRoot.querySelector(':scope > .sm-split[data-view="projects"]');
  if (!split) {
    mainRoot.innerHTML = `
      <div class="sm-split" data-view="projects">
        <aside class="sm-sidebar" aria-label="项目列表">
          <div class="sm-sidebar-head">
            <strong>项目列表</strong>
            <button type="button" class="sm-btn primary sm" data-action="open-add-project" data-fid="add-project-side">${icon('plus', 14)}添加</button>
          </div>
          <ul class="sm-nav-list" data-list="project-nav" aria-label="项目"></ul>
        </aside>
        <section class="sm-detail" aria-label="项目详情">
          <div data-region="project-context"></div>
          <div class="sm-detail-scroll" data-region="project-scroll">
            <div data-region="project-top"></div>
            <div class="sm-section-head">
              <h3>叠加全局分组（4 态）</h3>
              <span class="sm-hint-text">开关控制项目叠加 pin，冗余 pin 绝不锁死</span>
            </div>
            <div class="sm-chip-strip" data-region="project-overlay-chips"></div>
            <div data-region="project-global-overlays"></div>
            <div data-region="exclusive-head"></div>
            <div data-region="project-exclusive-cards"></div>
          </div>
        </section>
      </div>
    `;
    split = mainRoot.querySelector(':scope > .sm-split[data-view="projects"]');
  }

  const data = ctx.data;
  updateProjectNavList(split.querySelector('[data-list="project-nav"]'), data.projects, ctx);

  const selected = ctx.selectedProject || null;
  if (!selected) {
    setHtmlPreservingFocus(
      split.querySelector('[data-region="project-context"]'),
      '',
    );
    setHtmlPreservingFocus(
      split.querySelector('[data-region="project-top"]'),
      `<div class="sm-empty-panel"><p>尚未选择项目。</p><button type="button" class="sm-btn primary sm" data-action="open-add-project" data-fid="empty-add-project">+ 添加项目目录</button></div>`,
    );
    setHtmlPreservingFocus(split.querySelector('[data-region="project-overlay-chips"]'), '');
    setHtmlPreservingFocus(split.querySelector('[data-region="project-global-overlays"]'), '');
    setHtmlPreservingFocus(split.querySelector('[data-region="exclusive-head"]'), '');
    setHtmlPreservingFocus(split.querySelector('[data-region="project-exclusive-cards"]'), '');
    return;
  }

  const f = ctx.ui.projectOverlayFilter;
  const narrowFilterSwitch = controlSwitchHtml({
    action: 'toggle-context-project-filter',
    checked: f === 'active',
    label: '仅显示当前已生效的全局分组（窄屏筛选）',
    title: '筛选开关：仅看当前已生效的叠加分组',
    fid: 'ctx-proj-filter-sw',
  });
  setHtmlPreservingFocus(
    split.querySelector('[data-region="project-context"]'),
    contextBarHtml({ label: '当前项目', name: selected.name, switchMarkup: narrowFilterSwitch }),
  );

  setHtmlPreservingFocus(split.querySelector('[data-region="project-top"]'), renderProjectSummaryCard(selected, ctx));

  const pinnedIds = new Set(selected.enabledGlobalGroupIds || []);
  const activeCount = data.globalGroups.filter((g) => g.enabled || pinnedIds.has(g.id)).length;
  setHtmlPreservingFocus(
    split.querySelector('[data-region="project-overlay-chips"]'),
    [
      chipHtml({ filter: 'all', label: '全部全局组', count: data.globalGroups.length, active: f === 'all', action: 'project-overlay-filter' }),
      chipHtml({ filter: 'active', label: '本项目已生效', count: activeCount, active: f === 'active', action: 'project-overlay-filter' }),
      chipHtml({ filter: 'pinned', label: '已写入叠加 pin', count: pinnedIds.size, active: f === 'pinned', action: 'project-overlay-filter' }),
    ].join(''),
  );
  setHtmlPreservingFocus(split.querySelector('[data-region="project-global-overlays"]'), globalOverlaysHtml(selected, ctx));

  setHtmlPreservingFocus(
    split.querySelector('[data-region="exclusive-head"]'),
    `<div class="sm-section-head"><h3>本项目专属分组</h3><div class="sm-action-row"><button type="button" class="sm-btn primary sm" data-action="open-create-exclusive" data-project-path="${esc(selected.path)}" data-fid="new-exclusive" ${!selected.exists || ctx.readonly ? 'disabled' : ''}>${icon('plus', 14)}新建专属分组</button></div></div>`,
  );
  setHtmlPreservingFocus(split.querySelector('[data-region="project-exclusive-cards"]'), exclusiveCardsHtml(selected, ctx));
}
