import { esc, fmtNum, setHtmlPreservingFocus } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { collectBypassEntries } from '../state.mjs';
import { renderSettingsGeneralSection, renderSettingsProjectsSection } from './settings-general.mjs';
import {
  renderSettingsDiagnosticsSection,
  renderSettingsMaintenanceSection,
} from './settings-ops.mjs';
import { renderSettingsAboutSection } from './settings-about.mjs';

const SECTION_ITEMS = [
  { id: 'general', label: '常规' },
  { id: 'projects', label: '项目默认' },
  { id: 'maintenance', label: '维护与恢复' },
  { id: 'diagnostics', label: '诊断与环境' },
  { id: 'about', label: '关于与更新' },
];

const SECTION_RENDERERS = {
  general: renderSettingsGeneralSection,
  projects: renderSettingsProjectsSection,
  maintenance: renderSettingsMaintenanceSection,
  diagnostics: renderSettingsDiagnosticsSection,
  about: renderSettingsAboutSection,
};

function navButtonsHtml(activeSection, counts) {
  return SECTION_ITEMS.map((item) => {
    const active = item.id === activeSection;
    const count = counts[item.id] || 0;
    return `<button type="button" class="sm-settings-nav-btn${active ? ' is-active' : ''}" data-action="settings-section" data-section="${item.id}" data-fid="settings-nav:${item.id}" ${active ? 'aria-current="page"' : ''}><span>${esc(item.label)}</span>${count > 0 ? `<span class="sm-settings-badge">${fmtNum(count)}</span>` : ''}</button>`;
  }).join('');
}

export function renderSettingsView(mainRoot, ctx) {
  let layout = mainRoot.querySelector(':scope > .sm-settings-layout[data-view="settings"]');
  if (!layout) {
    mainRoot.innerHTML = `
      <div class="sm-split sm-settings-layout" data-view="settings">
        <aside class="sm-sidebar sm-settings-sidebar" aria-label="设置分类">
          <div class="sm-sidebar-head">
            <strong>设置</strong>
            <button type="button" class="sm-btn sm ghost" data-action="close-settings" data-fid="settings-back">${icon('arrow-left', 14)}返回</button>
          </div>
          <nav class="sm-settings-nav" data-region="settings-nav" aria-label="设置分区"></nav>
        </aside>
        <section class="sm-detail sm-settings-main" aria-label="设置详情">
          <nav class="sm-settings-mobile-nav" data-region="settings-mobile-nav" aria-label="设置分区（窄屏）"></nav>
          <div class="sm-detail-scroll sm-settings-scroll" data-region="settings-content"></div>
        </section>
      </div>
    `;
    layout = mainRoot.querySelector(':scope > .sm-settings-layout[data-view="settings"]');
  }

  const activeSection = SECTION_RENDERERS[ctx.ui.settingsSection] ? ctx.ui.settingsSection : 'general';
  const counts = {
    maintenance: (ctx.data.legacySkills?.length || 0) + (ctx.data.trashItems?.length || 0),
    diagnostics: collectBypassEntries(ctx.data).length,
  };
  const navHtml = navButtonsHtml(activeSection, counts);
  setHtmlPreservingFocus(layout.querySelector('[data-region="settings-nav"]'), navHtml);
  setHtmlPreservingFocus(layout.querySelector('[data-region="settings-mobile-nav"]'), navHtml);

  const bodyEl = layout.querySelector('[data-region="settings-content"]');
  const renderer = SECTION_RENDERERS[activeSection] || renderSettingsGeneralSection;
  setHtmlPreservingFocus(bodyEl, renderer(ctx));
}
