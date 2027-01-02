import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { isGitExcluded } from '../src/store.mjs';
import {
  collectBypassEntries,
  getBudgetToneClass,
  getBudgetWarnPercent,
  getDefaultProjectGitExclude,
  getSettingsAttentionCount,
  normalizeStateData,
  syncSettingsDraft,
} from '../src/ui/state.mjs';
import { renderHeader } from '../src/ui/views/header.mjs';
import { renderAlerts } from '../src/ui/views/alerts.mjs';
import { renderSettingsView } from '../src/ui/views/settings.mjs';
import { startMcpClient } from './helpers/mcp-client.mjs';
import { expectStoreError, makeStore, makeTempEnv, readJson, serverPath, writeJson } from './helpers/store-test-env.mjs';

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

describe('store settings: budgetWarnPercent, defaultProjectGitExclude, diagnostics', () => {
  it('defaults missing legacy fields and exposes dataDir, undoDir, and envOverrides', () => {
    const env = makeTempEnv();
    const prevEnv = {
      source: process.env.SKILL_MANAGER_SOURCE_DIR,
      home: process.env.SKILL_MANAGER_HOME_DIR,
      gemini: process.env.SKILL_MANAGER_GEMINI_CONFIG_DIR,
      appHtml: process.env.SKILL_MANAGER_APP_HTML,
    };
    process.env.SKILL_MANAGER_SOURCE_DIR = env.sourceSkillsDir;
    process.env.SKILL_MANAGER_APP_HTML = '   ';
    delete process.env.SKILL_MANAGER_HOME_DIR;
    delete process.env.SKILL_MANAGER_GEMINI_CONFIG_DIR;
    try {
      writeJson(env.statePath, {
        version: 1,
        seeded: true,
        revision: 3,
        tokenBudget: 12000,
        globalGroups: [{ id: 'general', name: '通用', description: '', color: '#2563EB', skills: ['tidy'] }],
        globalEnabledGroupIds: ['general'],
        projects: {},
      });
      const store = makeStore(env);
      const st = store.getState();
      assert.equal(st.budgetWarnPercent, 80);
      assert.equal(st.defaultProjectGitExclude, true);
      assert.equal(st.paths.dataDir, env.dataDir);
      assert.equal(st.paths.undoDir, env.undoDir);
      assert.equal(st.envOverrides.sourceDir, env.sourceSkillsDir);
      assert.equal(st.envOverrides.appHtml, null);
      assert.equal(st.envOverrides.homeDir, null);
    } finally {
      for (const [k, v] of [
        ['SKILL_MANAGER_SOURCE_DIR', prevEnv.source],
        ['SKILL_MANAGER_HOME_DIR', prevEnv.home],
        ['SKILL_MANAGER_GEMINI_CONFIG_DIR', prevEnv.gemini],
        ['SKILL_MANAGER_APP_HTML', prevEnv.appHtml],
      ]) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      env.cleanup();
    }
  });

  it('validates settings.budgetWarnPercent, supports no-op, atomic combo tx, and undo', () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      const s0 = store.getState();
      assert.equal(s0.budgetWarnPercent, 80);

      const noOp = store.applyOps({ ops: [{ op: 'settings.budgetWarnPercent', budgetWarnPercent: 80 }] });
      assert.equal(noOp.noOp, true);
      assert.equal(noOp.revision, s0.revision);

      for (const bad of [49, 96, 75.5, '80', Number.NaN, null]) {
        expectStoreError(
          () => store.applyOps({ ops: [{ op: 'settings.budgetWarnPercent', budgetWarnPercent: bad }] }),
          'VALIDATION'
        );
      }

      const r1 = store.applyOps({
        ops: [
          { op: 'settings.tokenBudget', tokenBudget: 25000 },
          { op: 'settings.budgetWarnPercent', budgetWarnPercent: 90 },
        ],
      });
      assert.equal(r1.noOp, false);
      assert.equal(r1.revision, s0.revision + 1);
      assert.equal(r1.state.tokenBudget, 25000);
      assert.equal(r1.state.budgetWarnPercent, 90);
      assert.equal(readJson(env.statePath).budgetWarnPercent, 90);

      const rBoundary = store.applyOps({ ops: [{ op: 'settings.budgetWarnPercent', budgetWarnPercent: 50 }] });
      assert.equal(rBoundary.state.budgetWarnPercent, 50);

      const u1 = store.undo({ token: rBoundary.undo.token, expectedRevision: rBoundary.revision });
      assert.equal(u1.state.budgetWarnPercent, 90);

      const r2 = store.applyOps({ ops: [{ op: 'settings.budgetWarnPercent', budgetWarnPercent: 95 }] });
      assert.equal(r2.state.budgetWarnPercent, 95);

      const uReset = store.applyOps({
        ops: [
          { op: 'settings.tokenBudget', tokenBudget: 10000 },
          { op: 'settings.budgetWarnPercent', budgetWarnPercent: 80 },
        ],
      });
      const uBack = store.undo({ token: uReset.undo.token, expectedRevision: uReset.revision });
      assert.equal(uBack.state.tokenBudget, 25000);
      assert.equal(uBack.state.budgetWarnPercent, 95);
    } finally {
      env.cleanup();
    }
  });

  it('applies defaultProjectGitExclude only to new/unconfigured projects without touching existing ones', () => {
    const env = makeTempEnv();
    try {
      const existingRepo = path.join(env.root, 'existing-repo');
      const newRepo = path.join(env.root, 'new-repo');
      const discRepo = path.join(env.root, 'disc-repo');
      const laterRepo = path.join(env.root, 'later-repo');
      for (const dir of [existingRepo, newRepo, discRepo, laterRepo]) {
        fs.mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
      }
      writeJson(path.join(env.projectsIndexDir, 'disc.json'), {
        name: 'DiscRepo',
        projectResources: { resources: [{ folderUri: pathToFileURL(discRepo).href }] },
      });

      const store = makeStore(env);
      store.addProject({ path: existingRepo });
      store.applyOps({
        ops: [{ op: 'projectGroup.toggle', projectPath: existingRepo, kind: 'global', groupId: 'academic', enabled: true }],
      });
      assert.equal(isGitExcluded(existingRepo), true);

      expectStoreError(
        () => store.applyOps({ ops: [{ op: 'settings.defaultProjectGitExclude', enabled: 'false' }] }),
        'VALIDATION'
      );

      const offRes = store.applyOps({ ops: [{ op: 'settings.defaultProjectGitExclude', enabled: false }] });
      assert.equal(offRes.state.defaultProjectGitExclude, false);
      assert.equal(offRes.state.projects.find((p) => p.path === existingRepo).gitExclude, true);
      assert.equal(isGitExcluded(existingRepo), true);
      assert.equal(offRes.state.projects.find((p) => p.path === discRepo).gitExclude, false);

      const afterAddNew = store.addProject({ path: newRepo });
      assert.equal(afterAddNew.projects.find((p) => p.path === newRepo).gitExclude, false);

      const togDisc = store.applyOps({
        ops: [{ op: 'projectGroup.toggle', projectPath: discRepo, kind: 'global', groupId: 'academic', enabled: true }],
      });
      assert.equal(togDisc.state.projects.find((p) => p.path === discRepo).gitExclude, false);
      assert.equal(isGitExcluded(discRepo), false);

      const onRes = store.applyOps({ ops: [{ op: 'settings.defaultProjectGitExclude', enabled: true }] });
      assert.equal(onRes.state.defaultProjectGitExclude, true);
      assert.equal(onRes.state.projects.find((p) => p.path === newRepo).gitExclude, false);
      assert.equal(onRes.state.projects.find((p) => p.path === discRepo).gitExclude, false);

      const afterAddLater = store.addProject({ path: laterRepo });
      assert.equal(afterAddLater.projects.find((p) => p.path === laterRepo).gitExclude, true);

      const rBack = store.applyOps({ ops: [{ op: 'settings.defaultProjectGitExclude', enabled: false }] });
      const rUndo = store.undo({ token: rBack.undo.token, expectedRevision: rBack.revision });
      assert.equal(rUndo.state.defaultProjectGitExclude, true);
    } finally {
      env.cleanup();
    }
  });

  it('rejects new settings ops in readonly-recovery mode', () => {
    const env = makeTempEnv();
    try {
      fs.writeFileSync(env.statePath, '{ broken json', 'utf8');
      const store = makeStore(env);
      const st = store.getState();
      assert.equal(st.mode, 'readonly-recovery');
      expectStoreError(
        () => store.applyOps({ ops: [{ op: 'settings.budgetWarnPercent', budgetWarnPercent: 70 }] }),
        'STATE_CORRUPT'
      );
      expectStoreError(
        () => store.applyOps({ ops: [{ op: 'settings.defaultProjectGitExclude', enabled: false }] }),
        'STATE_CORRUPT'
      );
    } finally {
      env.cleanup();
    }
  });
});

describe('MCP stdio contract for P1 settings', () => {
  it('exposes new settings fields, paths, and ops while keeping exact 13 sm_* tools', async () => {
    const env = makeTempEnv();
    const client = startMcpClient({
      scriptPath: serverPath,
      dataDir: env.dataDir,
      env: {
        SKILL_MANAGER_HOME_DIR: env.homeDir,
        SKILL_MANAGER_SOURCE_DIR: env.sourceSkillsDir,
        SKILL_MANAGER_GEMINI_CONFIG_DIR: env.geminiConfigDir,
      },
    });
    const sendReq = (method, params) => client.sendReq(method, params);
    const callTool = (name, args = {}) => sendReq('tools/call', { name, arguments: args });
    try {
      await sendReq('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'settings-test', version: '1.0.0' },
      });
      client.sendNotification('notifications/initialized', {});

      const listRes = await sendReq('tools/list', {});
      assert.equal(listRes.tools.filter((t) => t.name.startsWith('sm_')).length, 13);

      const res = await callTool('sm_apply_ops', {
        ops: [
          { op: 'settings.budgetWarnPercent', budgetWarnPercent: 65 },
          { op: 'settings.defaultProjectGitExclude', enabled: false },
        ],
      });
      assert.equal(res.isError, undefined);
      assert.equal(res.structuredContent.state.budgetWarnPercent, 65);
      assert.equal(res.structuredContent.state.defaultProjectGitExclude, false);
      const summary = JSON.parse(res.content[0].text);
      assert.equal(summary.state.budgetWarnPercent, 65);
      assert.equal(summary.state.defaultProjectGitExclude, false);

      const stRes = await callTool('sm_get_state', {});
      const st = stRes.structuredContent;
      assert.equal(st.budgetWarnPercent, 65);
      assert.equal(st.defaultProjectGitExclude, false);
      assert.equal(st.paths.dataDir, env.dataDir);
      assert.equal(st.paths.undoDir, env.undoDir);
      assert.equal(st.envOverrides.sourceDir, env.sourceSkillsDir);
    } finally {
      client.close();
      env.cleanup();
    }
  });
});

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
});
