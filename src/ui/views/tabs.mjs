import { esc, fmtNum, setHtmlPreservingFocus } from '../dom.mjs';

export function renderTabs(root, ctx) {
  const { data, ui } = ctx;
  const tabs = [
    { id: 'global', label: '全局分组', count: data.globalGroups.length },
    { id: 'projects', label: '项目管理', count: data.projects.length },
    { id: 'library', label: '全部 Skill 库', count: data.sourceStatus?.totalSkills ?? data.skills.length },
  ];
  const list = tabs
    .map((t) => {
      const active = ui.tab === t.id;
      return `<button type="button" role="tab" id="sm-tab-${t.id}" class="sm-tab${active ? ' active' : ''}" aria-selected="${active ? 'true' : 'false'}" tabindex="${active ? '0' : '-1'}" data-action="switch-tab" data-tab="${t.id}" data-fid="tab:${t.id}"><span>${esc(t.label)}</span><span class="sm-tab-badge">${fmtNum(t.count)}</span></button>`;
    })
    .join('');

  setHtmlPreservingFocus(
    root,
    `<div class="sm-tab-list" role="tablist" aria-label="主视图标签">${list}</div><div class="sm-tab-hint">勾选立即落盘 · 支持 24h 多步撤销（Ctrl+Z）</div>`,
  );
}
