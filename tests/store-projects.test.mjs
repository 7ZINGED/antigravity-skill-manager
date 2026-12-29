import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  makeStore,
  makeTempEnv,
  readJson,
  sleep,
  writeJson,
} from './helpers/store-test-env.mjs';

describe('project exclusive groups, stats and managed copies', () => {
  it('manages project-exclusive groups, strict stats breakdown, and cleanup on disable/delete', () => {
    const env = makeTempEnv();
    try {
      const projDir = path.join(env.root, 'my-proj');
      fs.mkdirSync(projDir, { recursive: true });
      const store = makeStore(env);
      store.getState();
      const tokenOf = (state, name) => state.skills.find((s) => s.name === name).tokens;

      let state = store.createGroup({
        scope: 'project',
        projectPath: projDir,
        name: 'ProjOnly',
        skills: ['tidy', 'akquant'],
      });
      let proj = state.projects.find((p) => p.path === projDir);
      assert.ok(proj);
      assert.equal(proj.exclusiveGroups.length, 1);
      assert.equal(proj.exclusiveGroups[0].missingCount, 0);
      assert.deepEqual(proj.exclusiveGroups[0].missingSkills, []);
      const exId = proj.exclusiveGroups[0].id;
      assert.equal(proj.stats.globalCount, 2);
      assert.equal(proj.stats.overlayOnlyCount, 0);
      assert.equal(proj.stats.overlayOverlapCount, 0);
      assert.equal(proj.stats.exclusiveOnlyCount, 1); // akquant
      assert.equal(proj.stats.exclusiveOverlapCount, 1); // tidy overlaps with global
      assert.equal(proj.stats.exclusiveTokensDelta, tokenOf(state, 'akquant'));
      assert.equal(proj.stats.overlayCount, 2);
      assert.equal(proj.stats.mergedCount, 3);
      assert.equal(proj.stats.mergedTokens, tokenOf(state, 'tidy') + tokenOf(state, 'pdf') + tokenOf(state, 'akquant'));
      assert.equal(fs.existsSync(path.join(projDir, '.agents', 'skills.json')), true);

      state = store.toggleProjectGroup({
        projectPath: projDir,
        groupType: 'exclusive',
        groupId: exId,
        enabled: false,
      });
      assert.equal(fs.existsSync(path.join(projDir, '.agents', 'skills.json')), false);

      store.toggleProjectGroup({
        projectPath: projDir,
        groupType: 'exclusive',
        groupId: exId,
        enabled: true,
      });
      assert.equal(fs.existsSync(path.join(projDir, '.agents', 'skills.json')), true);
      state = store.deleteGroup({ scope: 'project', projectPath: projDir, groupId: exId });
      proj = state.projects.find((p) => p.path === projDir);
      assert.equal(proj.exclusiveGroups.length, 0);
      assert.equal(fs.existsSync(path.join(projDir, '.agents', 'skills.json')), false);
    } finally {
      env.cleanup();
    }
  });

  it('computes sequential union stats, global group netAdd/usedByProjectCount, and previews compiled config', () => {
    const env = makeTempEnv();
    try {
      const projDir = path.join(env.root, 'stats-proj');
      fs.mkdirSync(path.join(projDir, '.agents'), { recursive: true });
      writeJson(path.join(projDir, '.agents', 'skills.json'), {
        inherits: [{ path: '~/user-shared.json' }],
        entries: [{ path: '~/local-extra' }],
      });

      const store = makeStore(env);
      store.getState();
      let state = store.getState();
      const tokenOf = (name) => state.skills.find((s) => s.name === name).tokens;

      // Global: keep general enabled (tidy, pdf). Project overlay: academic (academic-paper).
      // Exclusive group: tidy + matplotlib (enabled).
      state = store.applyOps({
        ops: [
          { op: 'projectGroup.toggle', projectPath: projDir, kind: 'global', groupId: 'academic', enabled: true },
        ],
      }).state;
      const created = store.applyOps({
        ops: [
          {
            op: 'group.create',
            scope: 'project',
            projectPath: projDir,
            name: 'ExclusiveMix',
            skills: ['tidy', 'matplotlib'],
          },
        ],
      });
      const exId = created.effects.created[0].groupId;
      state = store.getState();

      const general = state.globalGroups.find((g) => g.id === 'general');
      assert.equal(general.enabled, true);
      assert.equal(general.netAddCount, 0);
      assert.equal(general.netAddTokens, 0);
      assert.equal(general.usedByProjectCount, 0);
      const academic = state.globalGroups.find((g) => g.id === 'academic');
      assert.equal(academic.enabled, false);
      assert.equal(academic.netAddCount, 1);
      assert.equal(academic.netAddTokens, tokenOf('academic-paper'));
      assert.equal(academic.usedByProjectCount, 1);

      const proj = state.projects.find((p) => p.path === projDir);
      assert.equal(proj.external.inheritsCount, 1);
      assert.equal(proj.external.entriesCount, 1);
      assert.deepEqual(proj.enabledGlobalGroupIds, ['academic']);
      const exGroup = proj.exclusiveGroups.find((g) => g.id === exId);
      assert.equal(exGroup.enabled, true);

      assert.equal(proj.stats.globalCount, 2);
      assert.equal(proj.stats.globalTokens, tokenOf('tidy') + tokenOf('pdf'));
      assert.equal(proj.stats.overlayOnlyCount, 1);
      assert.equal(proj.stats.overlayOverlapCount, 0);
      assert.equal(proj.stats.overlayTokensDelta, tokenOf('academic-paper'));
      assert.equal(proj.stats.exclusiveOnlyCount, 1); // matplotlib (tidy already in global union)
      assert.equal(proj.stats.exclusiveOverlapCount, 1); // tidy
      assert.equal(proj.stats.exclusiveTokensDelta, tokenOf('matplotlib'));
      assert.equal(proj.stats.overlayCount, 3); // academic-paper, tidy, matplotlib
      assert.equal(proj.stats.mergedCount, 4); // + pdf
      assert.equal(
        proj.stats.mergedTokens,
        tokenOf('tidy') + tokenOf('pdf') + tokenOf('academic-paper') + tokenOf('matplotlib')
      );

      // Preview global matches real compiled output.
      const previewGlobal = store.previewCompiledConfig({ scope: 'global' });
      assert.equal(previewGlobal.ok, true);
      assert.equal(previewGlobal.targetPath, path.join(env.geminiConfigDir, 'skills.json'));
      assert.deepEqual(previewGlobal.plannedJson, readJson(path.join(env.geminiConfigDir, 'skills.json')));
      assert.equal(previewGlobal.externalInheritsCount, 0);
      assert.equal(previewGlobal.externalEntriesCount, 0);
      assert.ok(previewGlobal.currentJson !== null);

      // Preview project matches real compiled output and exposes external counts.
      const previewProj = store.previewCompiledConfig({ scope: 'project', projectPath: projDir });
      assert.equal(previewProj.ok, true);
      assert.equal(previewProj.targetPath, proj.skillsJsonPath);
      assert.deepEqual(previewProj.plannedJson, readJson(proj.skillsJsonPath));
      assert.equal(previewProj.externalInheritsCount, 1);
      assert.equal(previewProj.externalEntriesCount, 1);
      assert.ok(previewProj.plannedJson.inherits.some((i) => i.path === '~/user-shared.json'));
      assert.deepEqual(previewProj.plannedJson.entries, [
        { path: '~/local-extra' },
        { path: '.agents/.sm-skills', include_only: ['academic-paper', 'matplotlib', 'tidy'] },
      ]);
    } finally {
      env.cleanup();
    }
  });

  it('keeps project layer directory and skills.json when removeProject removeSkillsJson is false', () => {
    const env = makeTempEnv();
    try {
      const projDir = path.join(env.root, 'proj-remove');
      fs.mkdirSync(projDir, { recursive: true });
      const store = makeStore(env);
      store.getState();
      const res = store.createGroup({
        scope: 'project',
        projectPath: projDir,
        name: 'KeepLayers',
        skills: ['tidy'],
      });
      const exId = res.projects.find((p) => p.path === projDir).exclusiveGroups[0].id;
      const skillsJsonPath = path.join(projDir, '.agents', 'skills.json');
      const skillsJsonBefore = fs.readFileSync(skillsJsonPath, 'utf8');
      const rawBefore = readJson(env.statePath);
      const layerPaths = rawBefore.managedLayerPaths.filter((p) => p.includes('/projects/'));
      assert.equal(layerPaths.length, 1);
      const layerAbs = path.join(env.homeDir, layerPaths[0].slice(2));

      const afterFalse = store.removeProject({ path: projDir, removeSkillsJson: false });
      assert.equal(afterFalse.projects.some((p) => p.path === projDir), false);
      assert.equal(fs.existsSync(skillsJsonPath), true);
      assert.equal(fs.readFileSync(skillsJsonPath, 'utf8'), skillsJsonBefore);
      assert.equal(fs.existsSync(layerAbs), true);
      assert.ok(readJson(env.statePath).managedLayerPaths.includes(layerPaths[0]));

      // Later global compile must not orphan-delete the retained project layer.
      store.toggleGlobalGroup({ groupId: 'academic', enabled: true });
      assert.equal(fs.existsSync(layerAbs), true);
      assert.equal(fs.existsSync(skillsJsonPath), true);

      // removeSkillsJson true removes managed skills.json and project layer dir.
      const projDir2 = path.join(env.root, 'proj-remove-hard');
      fs.mkdirSync(projDir2, { recursive: true });
      const res2 = store.createGroup({
        scope: 'project',
        projectPath: projDir2,
        name: 'DropLayers',
        skills: ['tidy'],
      });
      assert.ok(res2.projects.find((p) => p.path === projDir2));
      const skillsJsonPath2 = path.join(projDir2, '.agents', 'skills.json');
      assert.equal(fs.existsSync(skillsJsonPath2), true);
      store.removeProject({ path: projDir2 });
      assert.equal(fs.existsSync(skillsJsonPath2), false);
      const afterTrue = store.getState();
      assert.equal(afterTrue.projects.some((p) => p.path === projDir2), false);
    } finally {
      env.cleanup();
    }
  });

  it('materializes project skills inside the workspace, syncs updates, and cleans stale copies', async () => {
    const env = makeTempEnv();
    try {
      const projDir = path.join(env.root, 'repo-managed');
      fs.mkdirSync(path.join(projDir, '.git', 'info'), { recursive: true });
      const refsDir = path.join(env.sourceSkillsDir, 'akquant', 'references');
      fs.mkdirSync(refsDir, { recursive: true });
      fs.writeFileSync(path.join(refsDir, 'guide.md'), 'v1', 'utf8');

      const store = makeStore(env);
      store.getState();
      const res = store.createGroup({
        scope: 'project',
        projectPath: projDir,
        name: 'ManagedCopies',
        skills: ['akquant'],
      });
      const exId = res.projects.find((p) => p.path === projDir).exclusiveGroups[0].id;

      const cfgPath = path.join(projDir, '.agents', 'skills.json');
      const cfg = readJson(cfgPath);
      assert.equal(cfg.inherits, undefined);
      assert.deepEqual(cfg.entries, [{ path: '.agents/.sm-skills', include_only: ['akquant'] }]);

      const managedRoot = path.join(projDir, '.agents', '.sm-skills');
      const copyDir = path.join(managedRoot, 'akquant');
      assert.equal(fs.existsSync(path.join(copyDir, 'SKILL.md')), true);
      assert.equal(fs.readFileSync(path.join(copyDir, 'references', 'guide.md'), 'utf8'), 'v1');
      assert.equal(fs.existsSync(path.join(managedRoot, '.sm-manifest.json')), true);

      const excludeText = fs.readFileSync(path.join(projDir, '.git', 'info', 'exclude'), 'utf8');
      assert.match(excludeText, /^\.agents\/skills\.json$/m);
      assert.match(excludeText, /^\.agents\/\.sm-skills\/$/m);

      let proj = store.getState().projects.find((p) => p.path === projDir);
      assert.equal(proj.external.inheritsCount, 0);
      assert.equal(proj.external.entriesCount, 0);
      assert.equal(proj.hasSkillsJson, true);

      // Source content change is picked up on the next project compile without toggling the group.
      await sleep(30);
      fs.writeFileSync(path.join(refsDir, 'guide.md'), 'v2-updated-content', 'utf8');
      store.setProjectGitExclude({ projectPath: projDir, gitExclude: false });
      assert.equal(
        fs.readFileSync(path.join(copyDir, 'references', 'guide.md'), 'utf8'),
        'v2-updated-content'
      );
      store.setProjectGitExclude({ projectPath: projDir, gitExclude: true });

      // Disabling the group removes both the managed directory and the manifest entry.
      store.toggleProjectGroup({
        projectPath: projDir,
        groupType: 'exclusive',
        groupId: exId,
        enabled: false,
      });
      assert.equal(fs.existsSync(managedRoot), false);
      assert.equal(fs.existsSync(cfgPath), false);
    } finally {
      env.cleanup();
    }
  });

  it('refreshes project copies when a non-empty overlaid global group changes membership', () => {
    const env = makeTempEnv();
    try {
      const projDir = path.join(env.root, 'repo-overlay-refresh');
      fs.mkdirSync(projDir, { recursive: true });
      const store = makeStore(env);
      store.getState();
      store.toggleProjectGroup({
        projectPath: projDir,
        groupType: 'global',
        groupId: 'academic',
        enabled: true,
      });
      const managedRoot = path.join(projDir, '.agents', '.sm-skills');
      assert.equal(fs.existsSync(path.join(managedRoot, 'academic-paper', 'SKILL.md')), true);

      // academic is already non-empty before and after; project copies must still refresh.
      store.applyOps({
        ops: [
          {
            op: 'member.set',
            scope: 'global',
            groupId: 'academic',
            skill: 'custom-new-skill',
            present: true,
          },
        ],
      });
      assert.equal(fs.existsSync(path.join(managedRoot, 'custom-new-skill', 'SKILL.md')), true);
      assert.deepEqual(readJson(path.join(projDir, '.agents', 'skills.json')).entries, [
        {
          path: '.agents/.sm-skills',
          include_only: ['academic-paper', 'custom-new-skill'],
        },
      ]);

      store.applyOps({
        ops: [
          {
            op: 'member.set',
            scope: 'global',
            groupId: 'academic',
            skill: 'custom-new-skill',
            present: false,
          },
        ],
      });
      assert.equal(fs.existsSync(path.join(managedRoot, 'custom-new-skill')), false);
      assert.deepEqual(readJson(path.join(projDir, '.agents', 'skills.json')).entries, [
        { path: '.agents/.sm-skills', include_only: ['academic-paper'] },
      ]);
    } finally {
      env.cleanup();
    }
  });
});
