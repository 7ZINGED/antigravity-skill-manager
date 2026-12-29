import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  expectStoreError,
  makeStore,
  makeTempEnv,
  mtimeNs,
  readJson,
  sleep,
  writeJson,
} from './helpers/store-test-env.mjs';

describe('applyOps, undo, ordering and idempotency', () => {
  it('supports dryRun zero-write, requestId idempotency, CAS conflicts, noOp, and undoAvailable', async () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      store.getState();
      const stateBeforeRaw = fs.readFileSync(env.statePath, 'utf8');
      const generalLayerPath = path.join(env.geminiConfigDir, 'skill-layers', 'general.json');
      const layerBefore = fs.readFileSync(generalLayerPath, 'utf8');

      const dry = store.applyOps({
        dryRun: true,
        expectedRevision: 1,
        ops: [{ op: 'member.set', scope: 'global', groupId: 'general', skill: 'custom-new-skill', present: true }],
      });
      assert.equal(dry.ok, true);
      assert.equal(dry.dryRun, true);
      assert.equal(dry.baseRevision, 1);
      assert.ok(dry.preview.added.includes('custom-new-skill'));
      assert.ok(dry.preview.tokensDelta > 0);
      assert.ok(dry.preview.affectedGroups.includes('general'));
      assert.deepEqual(dry.preview.affectedProjects, []);
      assert.ok(Array.isArray(dry.preview.warnings));
      assert.equal(fs.readFileSync(env.statePath, 'utf8'), stateBeforeRaw);
      assert.equal(fs.readFileSync(generalLayerPath, 'utf8'), layerBefore);

      const r1 = store.applyOps({
        requestId: 'req-1',
        expectedRevision: 1,
        label: 'add custom skill',
        ops: [{ op: 'member.set', scope: 'global', groupId: 'general', skill: 'custom-new-skill', present: true }],
      });
      assert.equal(r1.ok, true);
      assert.equal(r1.dryRun, false);
      assert.equal(r1.revision, 2);
      assert.equal(r1.noOp, false);
      assert.deepEqual(r1.effects.added, ['custom-new-skill']);
      assert.ok(r1.effects.tokensDelta > 0);
      assert.deepEqual(r1.effects.created, []);
      assert.ok(r1.undo && r1.undo.token);
      assert.equal(r1.undo.label, 'add custom skill');
      assert.ok(r1.undo.expiresAt);
      assert.deepEqual(r1.warnings, []);
      assert.equal(r1.state.revision, 2);
      assert.equal(r1.state.undoAvailable.token, r1.undo.token);
      const generalGroup = r1.state.globalGroups.find((g) => g.id === 'general');
      assert.ok(generalGroup.skills.includes('custom-new-skill'));
      assert.deepEqual(
        readJson(generalLayerPath).entries[0].include_only,
        ['custom-new-skill', 'pdf', 'tidy']
      );

      // Same requestId replays cached result even with stale expectedRevision.
      const replay = store.applyOps({
        requestId: 'req-1',
        expectedRevision: 1,
        ops: [{ op: 'member.set', scope: 'global', groupId: 'general', skill: 'custom-new-skill', present: true }],
      });
      assert.equal(replay.ok, true);
      assert.equal(replay.revision, 2);
      assert.equal(replay.noOp, false);
      assert.deepEqual(replay.effects.added, ['custom-new-skill']);
      assert.equal(readJson(env.statePath).revision, 2);
      assert.equal(
        replay.state.globalGroups.find((g) => g.id === 'general').skills.filter((s) => s === 'custom-new-skill').length,
        1
      );

      const conflict = expectStoreError(
        () =>
          store.applyOps({
            requestId: 'req-2',
            expectedRevision: 1,
            ops: [{ op: 'globalGroup.toggle', groupId: 'academic', enabled: true }],
          }),
        'REVISION_CONFLICT'
      );
      assert.equal(conflict.currentRevision, 2);
      assert.equal(conflict.retryable, true);

      // NoOp does not bump revision or touch state.json.
      const stateMtime = mtimeNs(env.statePath);
      await sleep(25);
      const noop = store.applyOps({
        expectedRevision: 2,
        ops: [{ op: 'member.set', scope: 'global', groupId: 'general', skill: 'custom-new-skill', present: true }],
      });
      assert.equal(noop.ok, true);
      assert.equal(noop.noOp, true);
      assert.equal(noop.revision, 2);
      assert.equal(noop.undo, null);
      assert.deepEqual(noop.effects, { added: [], removed: [], tokensDelta: 0, created: [] });
      assert.equal(mtimeNs(env.statePath), stateMtime);
      assert.equal(fs.existsSync(env.lockDir), false);
    } finally {
      env.cleanup();
    }
  });

  it('recovers from stale write locks and keeps revision monotonic', () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      store.getState();
      fs.mkdirSync(env.lockDir, { recursive: true });
      fs.writeFileSync(
        path.join(env.lockDir, 'owner.json'),
        JSON.stringify({ pid: process.pid, at: Date.now() - 60000, token: 'stale' }),
        'utf8'
      );
      const res = store.applyOps({
        expectedRevision: 1,
        ops: [{ op: 'settings.tokenBudget', tokenBudget: 15000 }],
      });
      assert.equal(res.ok, true);
      assert.equal(res.revision, 2);
      assert.equal(res.state.tokenBudget, 15000);
      assert.equal(fs.existsSync(env.lockDir), false);
    } finally {
      env.cleanup();
    }
  });

  it('supports all 11 ops including create/update/delete/duplicate/merge/reorder/toggle/tokenBudget', async () => {
    const env = makeTempEnv();
    try {
      const projDir = path.join(env.root, 'ops-proj');
      fs.mkdirSync(projDir, { recursive: true });
      const store = makeStore(env);
      store.getState();
      let rev = 1;
      const run = (ops, extra = {}) => {
        const res = store.applyOps({ expectedRevision: rev, ops, ...extra });
        if (!res.noOp) rev = res.revision;
        return res;
      };

      // group.create global (with ghost skill warning + present skill)
      const rCreate = run([
        {
          op: 'group.create',
          scope: 'global',
          name: 'Alpha',
          description: 'desc',
          color: '#0D9488',
          skills: ['tidy', 'ghost-x'],
        },
      ]);
      assert.equal(rCreate.ok, true);
      assert.equal(rCreate.effects.created.length, 1);
      const alphaId = rCreate.effects.created[0].groupId;
      assert.equal(rCreate.effects.created[0].scope, 'global');
      assert.equal(rCreate.effects.created[0].projectPath, null);
      assert.ok(rCreate.warnings.some((w) => w.includes('ghost-x')));
      const alphaLayerPath = path.join(env.geminiConfigDir, 'skill-layers', `${alphaId}.json`);
      assert.deepEqual(readJson(alphaLayerPath).entries[0].include_only, ['tidy']);
      const alphaGroup = rCreate.state.globalGroups.find((g) => g.id === alphaId);
      assert.equal(alphaGroup.color, '#0D9488');
      assert.ok(alphaGroup.skills.includes('ghost-x'));
      assert.match(alphaGroup.missingSkills.join(','), /ghost-x/);

      // group.update metadata only -> no recompile (layer mtime untouched)
      const alphaMtime = mtimeNs(alphaLayerPath);
      await sleep(25);
      const rUpdate = run([
        { op: 'group.update', scope: 'global', groupId: alphaId, name: 'Alpha2', description: 'new', color: '#123456' },
      ]);
      assert.equal(rUpdate.effects.added.length, 0);
      const updated = rUpdate.state.globalGroups.find((g) => g.id === alphaId);
      assert.equal(updated.name, 'Alpha2');
      assert.equal(updated.description, 'new');
      assert.equal(updated.color, '#123456');
      assert.equal(mtimeNs(alphaLayerPath), alphaMtime);

      // group.duplicate global
      const rDup = run([{ op: 'group.duplicate', scope: 'global', groupId: alphaId, name: 'Beta' }]);
      const betaId = rDup.effects.created[0].groupId;
      assert.notEqual(betaId, alphaId);
      const betaGroup = rDup.state.globalGroups.find((g) => g.id === betaId);
      assert.equal(betaGroup.name, 'Beta');
      assert.ok(betaGroup.skills.includes('tidy'));
      const betaLayerPath = path.join(env.geminiConfigDir, 'skill-layers', `${betaId}.json`);
      assert.equal(fs.existsSync(betaLayerPath), true);

      // Enable alpha globally + enable alpha as project overlay before merge.
      run([{ op: 'globalGroup.toggle', groupId: alphaId, enabled: true }]);
      run([{ op: 'projectGroup.toggle', projectPath: projDir, kind: 'global', groupId: alphaId, enabled: true }]);
      let state = store.getState();
      assert.deepEqual(state.globalEnabledGroupIds, ['general', alphaId]);
      let proj = state.projects.find((p) => p.path === projDir);
      assert.deepEqual(proj.enabledGlobalGroupIds, [alphaId]);

      // group.merge global: alpha -> beta (enabled state and project references follow).
      const rMerge = run([
        { op: 'group.merge', scope: 'global', sourceGroupId: alphaId, targetGroupId: betaId },
      ]);
      state = rMerge.state;
      assert.equal(state.globalGroups.some((g) => g.id === alphaId), false);
      const betaMerged = state.globalGroups.find((g) => g.id === betaId);
      assert.ok(betaMerged.skills.includes('ghost-x'));
      assert.ok(betaMerged.skills.includes('tidy'));
      assert.ok(state.globalEnabledGroupIds.includes(betaId));
      assert.equal(state.globalEnabledGroupIds.includes(alphaId), false);
      proj = state.projects.find((p) => p.path === projDir);
      assert.deepEqual(proj.enabledGlobalGroupIds, [betaId]);
      assert.equal(fs.existsSync(alphaLayerPath), false);
      const mergedProjJson = readJson(path.join(projDir, '.agents', 'skills.json'));
      assert.equal(JSON.stringify(mergedProjJson).includes(`${betaId}.json`), false);
      assert.deepEqual(mergedProjJson.entries, [
        { path: '.agents/.sm-skills', include_only: ['tidy'] },
      ]);
      assert.equal(fs.existsSync(path.join(projDir, '.agents', '.sm-skills', 'tidy', 'SKILL.md')), true);
      // Disable the project overlay before testing project-exclusive cleanup.
      run([
        { op: 'projectGroup.toggle', projectPath: projDir, kind: 'global', groupId: betaId, enabled: false },
      ]);
      assert.equal(fs.existsSync(path.join(projDir, '.agents', 'skills.json')), false);

      // project group create/update/delete + projectGroup.toggle exclusive.
      const rProjCreate = run([
        {
          op: 'group.create',
          scope: 'project',
          projectPath: projDir,
          name: 'ProjGroup',
          skills: ['pdf', 'akquant'],
        },
      ]);
      assert.equal(rProjCreate.effects.created.length, 1);
      assert.equal(rProjCreate.effects.created[0].scope, 'project');
      assert.equal(rProjCreate.effects.created[0].projectPath, projDir);
      const pgroupId = rProjCreate.effects.created[0].groupId;
      assert.equal(fs.existsSync(path.join(projDir, '.agents', 'skills.json')), true);

      run([
        {
          op: 'group.update',
          scope: 'project',
          projectPath: projDir,
          groupId: pgroupId,
          name: 'ProjGroup2',
        },
      ]);
      state = store.getState();
      assert.equal(
        state.projects.find((p) => p.path === projDir).exclusiveGroups.find((g) => g.id === pgroupId).name,
        'ProjGroup2'
      );

      const rToggleOff = run([
        {
          op: 'projectGroup.toggle',
          projectPath: projDir,
          kind: 'exclusive',
          groupId: pgroupId,
          enabled: false,
        },
      ]);
      assert.equal(rToggleOff.ok, true);
      assert.equal(fs.existsSync(path.join(projDir, '.agents', 'skills.json')), false);
      run([
        {
          op: 'projectGroup.toggle',
          projectPath: projDir,
          kind: 'exclusive',
          groupId: pgroupId,
          enabled: true,
        },
      ]);
      assert.equal(fs.existsSync(path.join(projDir, '.agents', 'skills.json')), true);
      run([{ op: 'group.delete', scope: 'project', projectPath: projDir, groupId: pgroupId }]);
      assert.equal(fs.existsSync(path.join(projDir, '.agents', 'skills.json')), false);

      // globalGroup.reorder reverses groups and enabled order follows group order.
      run([{ op: 'globalGroup.toggle', groupId: 'plotting', enabled: true }]);
      run([{ op: 'globalGroup.toggle', groupId: 'academic', enabled: true }]);
      state = store.getState();
      assert.deepEqual(state.globalEnabledGroupIds, ['general', betaId, 'plotting', 'academic']);
      const reversedIds = state.globalGroups.map((g) => g.id).reverse();
      const rReorder = run([{ op: 'globalGroup.reorder', groupIds: reversedIds }]);
      assert.deepEqual(rReorder.state.globalGroups.map((g) => g.id), reversedIds);
      assert.deepEqual(rReorder.state.globalEnabledGroupIds, [betaId, 'plotting', 'academic', 'general']);
      const globalJson = readJson(path.join(env.geminiConfigDir, 'skills.json'));
      const inheritPaths = globalJson.inherits.map((i) => i.path);
      assert.ok(inheritPaths[0].endsWith(`/${betaId}.json`));
      assert.ok(inheritPaths[1].endsWith('/plotting.json'));
      assert.ok(inheritPaths[2].endsWith('/academic.json'));
      assert.ok(inheritPaths[3].endsWith('/general.json'));

      // group.delete global cleans layer file and removes refs.
      const rDeleteBeta = run([{ op: 'group.delete', scope: 'global', groupId: betaId }]);
      assert.equal(rDeleteBeta.state.globalGroups.some((g) => g.id === betaId), false);
      assert.equal(fs.existsSync(betaLayerPath), false);
      assert.equal(
        rDeleteBeta.state.projects.find((p) => p.path === projDir).enabledGlobalGroupIds.includes(betaId),
        false
      );

      // settings.tokenBudget
      const rBudget = run([{ op: 'settings.tokenBudget', tokenBudget: 12345 }]);
      assert.equal(rBudget.state.tokenBudget, 12345);
      assert.equal(rBudget.effects.added.length, 0);
      expectStoreError(
        () => store.applyOps({ ops: [{ op: 'settings.tokenBudget', tokenBudget: 0 }] }),
        'VALIDATION'
      );
      expectStoreError(
        () => store.applyOps({ ops: [{ op: 'unknown.op' }] }),
        'VALIDATION'
      );
      assert.equal(store.getState().revision, rev);
    } finally {
      env.cleanup();
    }
  });

  it('keeps globalEnabledGroupIds and project enabledGlobalGroupIds in user order (no alphabetical sort)', () => {
    const env = makeTempEnv();
    try {
      const projDir = path.join(env.root, 'order-proj');
      fs.mkdirSync(projDir, { recursive: true });
      const store = makeStore(env);
      store.getState();
      let res = store.applyOps({
        ops: [
          { op: 'globalGroup.toggle', groupId: 'plotting', enabled: true },
          { op: 'globalGroup.toggle', groupId: 'academic', enabled: true },
        ],
      });
      assert.deepEqual(res.state.globalEnabledGroupIds, ['general', 'plotting', 'academic']);
      const globalJson = readJson(path.join(env.geminiConfigDir, 'skills.json'));
      assert.deepEqual(
        globalJson.inherits.map((i) => path.basename(i.path)),
        ['general.json', 'plotting.json', 'academic.json']
      );

      // Disable then re-enable preserves relative order of others and appends at end.
      res = store.applyOps({
        ops: [
          { op: 'globalGroup.toggle', groupId: 'plotting', enabled: false },
          { op: 'globalGroup.toggle', groupId: 'plotting', enabled: true },
        ],
      });
      assert.deepEqual(res.state.globalEnabledGroupIds, ['general', 'academic', 'plotting']);

      res = store.applyOps({
        expectedRevision: res.revision,
        ops: [
          { op: 'projectGroup.toggle', projectPath: projDir, kind: 'global', groupId: 'academic', enabled: true },
          { op: 'projectGroup.toggle', projectPath: projDir, kind: 'global', groupId: 'plotting', enabled: true },
        ],
      });
      const proj = res.state.projects.find((p) => p.path === projDir);
      assert.deepEqual(proj.enabledGlobalGroupIds, ['academic', 'plotting']);
      const projJson = readJson(path.join(projDir, '.agents', 'skills.json'));
      assert.equal(Array.isArray(projJson.inherits), false);
      assert.deepEqual(projJson.entries, [
        { path: '.agents/.sm-skills', include_only: ['academic-paper', 'matplotlib'] },
      ]);

      const store2 = makeStore(env);
      const reloaded = store2.getState();
      assert.deepEqual(reloaded.globalEnabledGroupIds, ['general', 'academic', 'plotting']);
      assert.deepEqual(
        reloaded.projects.find((p) => p.path === projDir).enabledGlobalGroupIds,
        ['academic', 'plotting']
      );
    } finally {
      env.cleanup();
    }
  });

  it('never compiles ghost members into include_only and reports missingSkills/missingCount', () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      store.getState();
      const res = store.applyOps({
        expectedRevision: 1,
        ops: [{ op: 'member.set', scope: 'global', groupId: 'general', skill: 'ghost-skill', present: true }],
      });
      assert.equal(res.ok, true);
      assert.ok(res.warnings.some((w) => w.includes('ghost-skill')));
      const general = res.state.globalGroups.find((g) => g.id === 'general');
      assert.ok(general.skills.includes('ghost-skill'));
      assert.equal(general.missingCount, 1);
      assert.deepEqual(general.missingSkills, ['ghost-skill']);
      assert.equal(general.skillCount, 2);
      const layer = readJson(path.join(env.geminiConfigDir, 'skill-layers', 'general.json'));
      assert.deepEqual(layer.entries[0].include_only, ['pdf', 'tidy']);
      assert.equal(res.state.sourceStatus.missingRefCount, 1);
      assert.equal(res.state.skills.some((s) => s.name === 'ghost-skill'), false);
    } finally {
      env.cleanup();
    }
  });
});
