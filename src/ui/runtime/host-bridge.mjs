import { VALID_TABS } from '../state.mjs';
import { applyHostTheme, bindHostTheme, onWideViewportChange } from '../theme.mjs';

export function bindHostBridge({ app, ui, runtime, loadState }) {
  const { schedule: scheduleRender, scheduleData: scheduleDataRender } = runtime.render;

  app.ontoolcancelled = () => {
    ui.refreshing = false;
    ui.batchBusy = false;
    ui.autoClassifyBusy = false;
    if (ui.preview?.loading) {
      runtime.preview.nextSeq();
      ui.preview = { ...ui.preview, loading: false, error: '请求已取消' };
    }
    scheduleDataRender();
  };

  app.ontoolinput = (params) => {
    const args = params?.arguments || {};
    if (VALID_TABS.has(args.tab)) {
      ui.tab = args.tab;
      ui.view = 'manage';
    }
    if (args.projectPath) {
      ui.selectedProjectPath = args.projectPath;
      ui.view = 'manage';
    }
    if (ui.data) scheduleDataRender();
  };

  app.ontoolresult = (result) => {
    const sc = result?.structuredContent || result?.params?.structuredContent;
    if (sc?.initialTab && VALID_TABS.has(sc.initialTab)) {
      ui.tab = sc.initialTab;
      ui.view = 'manage';
    }
    if (sc?.initialProjectPath) {
      ui.selectedProjectPath = sc.initialProjectPath;
      ui.view = 'manage';
    }
    if (ui.data) scheduleDataRender();
  };

  bindHostTheme(app);
  onWideViewportChange((wide) => {
    if (wide) runtime.overlays.removeByType('skill-preview', { render: false });
    else if (ui.preview && !runtime.overlays.hasType('skill-preview')) {
      runtime.overlays.push({ type: 'skill-preview', _returnFocus: null }, { render: false });
    }
    scheduleRender('main', 'overlay');
  });

  return async function boot() {
    scheduleRender('header', 'main', 'alert', 'tabs', 'batch', 'overlay', 'toast');
    try {
      await app.connect();
      try { ui.hostCapabilities = app.getHostCapabilities?.() || {}; } catch { ui.hostCapabilities = {}; }
      try { applyHostTheme(app.getHostContext()); } catch { /* CSS fallbacks remain AA-safe */ }
      await loadState(false);
    } catch (err) {
      ui.loadError = `无法连接 MCP 服务：${err?.message || err}`;
      scheduleRender('header', 'main');
    }
  };
}
