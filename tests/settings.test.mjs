import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { isGitExcluded } from '../src/store.mjs';
import { startMcpClient } from './helpers/mcp-client.mjs';
import { expectStoreError, makeStore, makeTempEnv, readJson, serverPath, writeJson } from './helpers/store-test-env.mjs';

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
  it('exposes new settings fields, paths, and ops while keeping exact 14 sm_* tools', async () => {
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
      assert.equal(listRes.tools.filter((t) => t.name.startsWith('sm_')).length, 14);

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
