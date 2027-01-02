import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  collectBypassEntries,
  getBudgetToneClass,
  getBudgetWarnPercent,
  getDefaultProjectGitExclude,
  getSettingsAttentionCount,
  getSettingsDirtyFlags,
  isSettingsDraftDirty,
  normalizeStateData,
  syncSettingsDraft,
} from '../src/ui/state.mjs';
import { renderHeader } from '../src/ui/views/header.mjs';
import { renderAlerts } from '../src/ui/views/alerts.mjs';
import { renderSettingsView } from '../src/ui/views/settings.mjs';
import { renderSettingsAboutSection } from '../src/ui/views/settings-about.mjs';
import { renderModalShell } from '../src/ui/views/overlay-modals.mjs';
import { createSettingsActions } from '../src/ui/controllers/settings-actions.mjs';
import { bindAppEvents } from '../src/ui/controllers/events.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function makeRegionEl() {
  let html = '';
  const el = {
    style: {},
    dataset: {},
    childNodes: [],
    contains: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
  Object.defineProperty(el, 'innerHTML', {
    get: () => html,
    set: (v) => {
      html = String(v);
      el.childNodes = html ? [{}] : [];
    },
  });
  return el;
}

function makeSettingsRoot() {
  const regions = {
    'settings-nav': makeRegionEl(),
    'settings-mobile-nav': makeRegionEl(),
    'settings-content': makeRegionEl(),
  };
  const layout = {
    querySelector: (sel) => {
      const m = sel.match(/^\[data-region="([^"]+)"\]$/);
      return m ? regions[m[1]] || null : null;
    },
  };
  let rootHtml = '';
  let mounted = false;
  const root = {
    childNodes: [],
    contains: () => false,
    querySelector: (sel) => (mounted && sel === ':scope > .sm-settings-layout[data-view="settings"]' ? layout : null),
  };
  Object.defineProperty(root, 'innerHTML', {
    get: () => rootHtml,
    set: (v) => {
      rootHtml = String(v);
      mounted = rootHtml.includes('data-view="settings"');
      root.childNodes = rootHtml ? [{}] : [];
    },
  });
  return { root, regions };
}

function withMockDocument(fn) {
  const prevDoc = globalThis.document;
  globalThis.document = { activeElement: null };
  try {
    return fn();
  } finally {
    globalThis.document = prevDoc;
  }
}

describe('UI settings state helpers and views', () => {
  it('computes budget tone, defaults, bypass dedupe, attention count, and draft sync', () => {
    assert.equal(getBudgetWarnPercent({ budgetWarnPercent: 40 }), 80);
    assert.equal(getBudgetWarnPercent({ budgetWarnPercent: 75 }), 75);
    assert.equal(getBudgetToneClass(740, 1000, 75), '');
    assert.equal(getBudgetToneClass(750, 1000, 75), 'is-warn');
    assert.equal(getBudgetToneClass(1001, 1000, 75), 'is-danger');
    assert.equal(getDefaultProjectGitExclude({}), true);
    assert.equal(getDefaultProjectGitExclude({ defaultProjectGitExclude: false }), false);

    const data = normalizeStateData({
      tokenBudget: 15000,
      budgetWarnPercent: 70,
      defaultProjectGitExclude: false,
      modelToolVisibility: 'readonly',
      legacySkills: [{ name: 'dup1', kind: 'duplicate' }],
      trashItems: [{ id: 'tr1', originalName: 'old' }],
      sourceStatus: { bypassEntries: [{ scope: 'global', entryPath: '~/.cc-switch/skills', targetPath: '/g/skills.json' }] },
      projects: [{ path: '/p1', external: { bypassEntries: ['~/.cc-switch/skills', '/other/path'] } }],
    });
    assert.equal(collectBypassEntries(data).length, 2);
    assert.equal(getSettingsAttentionCount(data), 4);

    const draft = { tokenBudget: '1', budgetWarnPercent: '99', modelToolVisibility: 'all', dirtyBudget: true, dirtyModelTools: false };
    syncSettingsDraft(draft, data);
    assert.equal(draft.tokenBudget, '1');
    assert.equal(draft.modelToolVisibility, 'readonly');
    syncSettingsDraft(draft, data, true);
    assert.equal(draft.tokenBudget, '15000');
    assert.equal(draft.budgetWarnPercent, '70');
  });

  it('renders slimmed header and collapsed alerts banner cleanly', () => {
    const baseData = normalizeStateData({
      mode: 'ready',
      revision: 2,
      tokenBudget: 1000,
      budgetWarnPercent: 70,
      sourceStatus: { exists: true, totalSkills: 10, globalEnabledCount: 3, globalEnabledTokens: 720, ungroupedCount: 2, bypassEntries: [{ scope: 'global', entryPath: '/s', targetPath: '/g' }] },
      legacySkills: [{ name: 'dup', kind: 'duplicate' }],
      trashItems: [{ id: 't1', originalName: 'loc' }],
      paths: { sourceSkillsDir: '/src', sourceConfigPath: '~/.cc-switch/skills' },
      undoHistory: [{ token: 'a1', label: 'op1', baseRevision: 1, resultingRevision: 2, createdAt: '2027-01-01T00:00:00.000Z', expiresAt: '2027-01-02T00:00:00.000Z', affectedProjectsCount: 0 }],
    });

    const hdrManage = makeRegionEl();
    const hdrSettings = makeRegionEl();
    const alertManage = makeRegionEl();
    const alertSettings = makeRegionEl();
    withMockDocument(() => {
      renderHeader(hdrManage, { data: baseData, ui: { view: 'manage', refreshing: false }, readonly: false });
      renderHeader(hdrSettings, { data: baseData, ui: { view: 'settings', refreshing: false }, readonly: false });
      renderAlerts(alertManage, { data: baseData, ui: { view: 'manage' } });
      renderAlerts(alertSettings, { data: baseData, ui: { view: 'settings' } });
    });

    assert.match(hdrManage.innerHTML, /data-action="open-settings"/);
    assert.match(hdrManage.innerHTML, /is-warn/);
    assert.match(hdrManage.innerHTML, /设置<span class="sm-tab-badge">3<\/span>/);
    for (const removed of ['open-model-tools', 'open-update', 'open-undo-history', '总库']) {
      assert.equal(hdrManage.innerHTML.includes(removed), false, `header must omit ${removed}`);
    }
    assert.match(hdrSettings.innerHTML, /data-action="close-settings"/);
    assert.match(hdrSettings.innerHTML, /返回管理/);

    assert.match(alertManage.innerHTML, /待维护事项/);
    assert.match(alertManage.innerHTML, /data-action="open-settings"/);
    assert.equal(alertManage.innerHTML.includes('open-cleanup'), false);
    assert.equal(alertSettings.innerHTML, '');
  });

  it('renders all 5 settings sections and disables writes in readonly-recovery without auto-checking updates', () => {
    const baseData = normalizeStateData({
      mode: 'readonly-recovery',
      revision: 0,
      recovery: { reason: 'corrupt json', backupPath: '/data/state.corrupt.bak', originalPath: '/data/state.json' },
      tokenBudget: 15000,
      budgetWarnPercent: 75,
      defaultProjectGitExclude: false,
      modelToolVisibility: 'readonly',
      effectiveModelToolVisibility: 'all',
      modelToolVisibilityEnvOverride: 'all',
      envOverrides: { sourceDir: '/custom/skills', modelTools: 'all', homeDir: null, geminiConfigDir: null, appHtml: null },
      paths: {
        sourceSkillsDir: '/custom/skills',
        sourceConfigPath: '/custom/skills',
        geminiConfigDir: '/g',
        legacySkillsDir: '/g/skills',
        layersDir: '/g/skill-layers',
        globalSkillsJsonPath: '/g/skills.json',
        dataDir: '/data',
        statePath: '/data/state.json',
        undoDir: '/data/undo',
        trashDir: '/data/trash',
      },
      sourceStatus: {
        exists: true,
        totalSkills: 5,
        invalidCount: 1,
        missingRefCount: 2,
        externalGlobalInherits: 1,
        externalGlobalEntries: 0,
        bypassEntries: [{ scope: 'global', entryPath: '/custom/skills', targetPath: '/g/skills.json' }],
      },
      legacySkills: [{ name: 'dup', kind: 'duplicate' }],
      trashItems: [{ id: 'tr1', originalName: 'old' }],
      undoHistory: [{ token: 'u1', label: '更新预算', baseRevision: 1, resultingRevision: 2, createdAt: '2027-01-01T00:00:00.000Z', expiresAt: '2027-01-02T00:00:00.000Z', affectedProjectsCount: 1 }],
    });

    const makeCtx = (section) => ({
      data: baseData,
      readonly: true,
      isPending: () => false,
      pendingValue: (_k, fallback) => fallback,
      ui: {
        view: 'settings',
        settingsSection: section,
        settingsDraft: { tokenBudget: '15000', budgetWarnPercent: '75', modelToolVisibility: 'readonly' },
        settingsBusy: {},
        settingsErrors: {},
        settingsUpdate: { checking: false, updating: false, info: null, applied: null, error: '' },
      },
    });

    const { root, regions } = makeSettingsRoot();
    withMockDocument(() => {
      renderSettingsView(root, makeCtx('general'));
      assert.match(regions['settings-content'].innerHTML, /SKILL_MANAGER_MODEL_TOOLS=all/);
      assert.match(regions['settings-content'].innerHTML, /state\.tokenBudget/);
      assert.match(regions['settings-content'].innerHTML, /data-fid="settings-budget-save" disabled/);
      assert.match(regions['settings-content'].innerHTML, /data-fid="settings-mt-save" disabled/);

      renderSettingsView(root, makeCtx('projects'));
      assert.match(regions['settings-content'].innerHTML, /toggle-default-project-git-exclude/);
      assert.match(regions['settings-content'].innerHTML, /绝不修改项目/);

      renderSettingsView(root, makeCtx('maintenance'));
      assert.match(regions['settings-content'].innerHTML, /data-action="open-cleanup"/);
      assert.match(regions['settings-content'].innerHTML, /data-action="open-rollback-managed"/);
      assert.match(regions['settings-content'].innerHTML, /data-action="undo-snapshot"/);
      assert.match(regions['settings-content'].innerHTML, /更新预算/);

      renderSettingsView(root, makeCtx('diagnostics'));
      assert.match(regions['settings-content'].innerHTML, /\/data\/state\.corrupt\.bak/);
      assert.match(regions['settings-content'].innerHTML, /\/data\/undo/);
      assert.match(regions['settings-content'].innerHTML, /SKILL_MANAGER_SOURCE_DIR/);
      assert.match(regions['settings-content'].innerHTML, /\/custom\/skills/);
      assert.match(regions['settings-content'].innerHTML, /全局直连/);

      renderSettingsView(root, makeCtx('about'));
      assert.match(regions['settings-content'].innerHTML, /打开设置页不会自动联网/);
      assert.match(regions['settings-content'].innerHTML, /data-action="settings-check-update"/);
      assert.match(regions['settings-content'].innerHTML, /disabled/);
    });
  });

  it('guards unsaved settings drafts, supports reset, and blocks IME Escape', () => {
    const data = normalizeStateData({
      mode: 'ready',
      tokenBudget: 10000,
      budgetWarnPercent: 80,
      modelToolVisibility: 'off',
    });
    const pushed = [];
    const ui = {
      view: 'settings',
      settingsSection: 'general',
      data,
      overlays: [],
      settingsErrors: {},
      settingsDraft: {
        tokenBudget: '10000',
        budgetWarnPercent: '80',
        modelToolVisibility: 'off',
        dirtyBudget: false,
        dirtyModelTools: false,
      },
    };
    const runtime = {
      ui,
      api: {},
      render: { schedule: () => {}, scheduleData: () => {} },
      toast: { show: () => {} },
      overlays: {
        push: (entry) => {
          pushed.push(entry);
          ui.overlays.push(entry);
        },
        closeTop: () => ui.overlays.pop(),
      },
      mutations: { submitOps: async () => null },
      state: { isReadonly: () => false },
      preview: { nextSeq: () => 1 },
      undo: { getActiveToken: () => '', perform: async () => {} },
      dom: {
        rootEl: { addEventListener: () => {} },
        mounts: { overlay: { addEventListener: () => {} }, main: { querySelector: () => null } },
        ime: { start: () => {}, end: () => {}, isComposing: () => false },
      },
    };
    const actions = createSettingsActions(runtime);

    // Editing back to saved value must not false-trigger dirty guard.
    ui.settingsDraft.dirtyBudget = true;
    ui.settingsDraft.tokenBudget = '10000';
    assert.equal(getSettingsDirtyFlags(ui.settingsDraft, data).budget, false);
    assert.equal(isSettingsDraftDirty(ui), false);

    // Actual unsaved change intercepts switchSection and closeSettings.
    ui.settingsDraft.tokenBudget = '15000';
    assert.equal(isSettingsDraftDirty(ui), true);
    actions.switchSection('about');
    assert.equal(ui.settingsSection, 'general');
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].title, '放弃未保存的设置修改？');

    // Confirm discards draft and performs navigation.
    assert.equal(pushed[0].onConfirm(), true);
    assert.equal(ui.settingsSection, 'about');
    assert.equal(ui.settingsDraft.tokenBudget, '10000');
    assert.equal(ui.settingsDraft.dirtyBudget, false);
    ui.overlays = [];

    // Dirty modelTools intercepts closeSettings; reset clears it.
    ui.settingsDraft.modelToolVisibility = 'all';
    ui.settingsDraft.dirtyModelTools = true;
    actions.closeSettings();
    assert.equal(ui.view, 'settings');
    assert.equal(pushed.length, 2);
    actions.resetModelToolsDraft();
    assert.equal(ui.settingsDraft.modelToolVisibility, 'off');
    assert.equal(isSettingsDraftDirty(ui), false);

    // IME composing Escape must not close settings; non-composing Escape closes it.
    let keydownHandler = null;
    const prevDoc = globalThis.document;
    globalThis.document = {
      addEventListener: (name, fn) => {
        if (name === 'keydown') keydownHandler = fn;
      },
    };
    try {
      ui.overlays = [];
      bindAppEvents(runtime, {
        handleFormSubmit: () => {},
        handleSwitchChange: () => {},
        handleClick: () => {},
        settingsActions: actions,
      });
      keydownHandler({ key: 'Escape', isComposing: true, keyCode: 27, preventDefault: () => {} });
      assert.equal(ui.view, 'settings');
      keydownHandler({ key: 'Escape', isComposing: false, keyCode: 229, preventDefault: () => {} });
      assert.equal(ui.view, 'settings');
      keydownHandler({ key: 'Escape', isComposing: false, keyCode: 27, preventDefault: () => {} });
      assert.equal(ui.view, 'manage');
    } finally {
      globalThis.document = prevDoc;
    }
  });

  it('keeps dark-mode badge contrast, flexible KV columns, wrapped mobile nav, and block inline alerts in CSS', () => {
    const settingsCss = fs.readFileSync(path.join(rootDir, 'src', 'ui', 'styles', 'settings.css'), 'utf8');
    const componentsCss = fs.readFileSync(path.join(rootDir, 'src', 'ui', 'styles', 'components.css'), 'utf8');
    const responsiveCss = fs.readFileSync(path.join(rootDir, 'src', 'ui', 'styles', 'responsive.css'), 'utf8');
    assert.match(settingsCss, /\.sm-settings-nav-btn\.is-active \.sm-settings-badge[\s\S]*?color:\s*var\(--sm-accent-on-solid\);/);
    assert.match(settingsCss, /\.sm-settings-mobile-nav[\s\S]*?flex-wrap:\s*wrap;/);
    assert.match(settingsCss, /\.sm-settings-meter \.sm-budget-line[\s\S]*?flex-wrap:\s*wrap;/);
    assert.match(settingsCss, /grid-template-columns:\s*minmax\(210px,\s*max-content\)\s*minmax\(0,\s*1fr\);/);
    assert.match(componentsCss, /\.sm-inline-alert\s*\{\s*display:\s*block;/);
    assert.match(responsiveCss, /\.sm-header-tools[\s\S]*?flex-wrap:\s*wrap;/);
  });

  it('renders release update states and rollback-managed modal states', () => {
    const baseCtx = (upd) => ({
      data: normalizeStateData({ mode: 'ready' }),
      readonly: false,
      ui: { settingsUpdate: upd },
    });
    const linkHtml = renderSettingsAboutSection(baseCtx({
      info: { supported: false, installMode: 'symlink', currentVersion: '1.0.0', pluginDir: '/p', reason: '开发联接' },
    }));
    assert.match(linkHtml, /开发联接/);
    assert.match(linkHtml, /不支持自动覆盖更新/);

    const availHtml = renderSettingsAboutSection(baseCtx({
      info: {
        supported: true,
        installMode: 'managed-copy',
        currentVersion: '1.0.0',
        remoteVersion: '1.1.0',
        hasUpdate: true,
        canApply: true,
        releaseTag: 'v1.1.0',
        releaseNotes: 'Fixes bug',
        pluginDir: '/p',
        checkedAt: '2027-01-02T00:00:00.000Z',
      },
    }));
    assert.match(availHtml, /data-action="settings-apply-update"/);
    assert.match(availHtml, /SHA-256 校验/);
    assert.match(availHtml, /Fixes bug/);

    const doneHtml = renderSettingsAboutSection(baseCtx({
      applied: { updated: true, previousVersion: '1.0.0', currentVersion: '1.1.0', pluginDir: '/p' },
    }));
    assert.match(doneHtml, /v1\.0\.0 → v1\.1\.0/);

    const modalHtml = renderModalShell({
      instanceId: 'ov-1',
      type: 'rollback-managed',
      preview: {
        hasChanges: true,
        global: { willUpdateSkillsJson: true, managedInheritsCount: 1, preservedInheritsCount: 1, preservedEntriesCount: 0 },
        totals: { projectsAffected: 1, managedSkillCopies: 3, managedLayerFiles: 2, gitExcludeBlocks: 1 },
        projects: [{ path: '/p/demo', name: 'demo', hasManagedDir: true, managedSkillCopies: 3, willDeleteSkillsJson: true, hasGitExcludeBlock: true, preservedExternalCount: 0 }],
        warnings: [],
      },
    }, { data: normalizeStateData({}), readonly: false });
    assert.match(modalHtml, /data-action="confirm-rollback-managed"/);
    assert.match(modalHtml, /删除 skills\.json/);
    assert.match(modalHtml, /移除 exclude 块/);
  });
});
