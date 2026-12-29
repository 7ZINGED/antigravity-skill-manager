import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  DEFAULT_SEED_GROUPS,
  buildInitialSeedState,
  suggestCategoryForSkill,
  suggestCategoryIdForSkill,
} from '../src/presets.mjs';
import {
  decodeFileUriToPath,
  parseSkillFrontmatter,
  toAntigravityConfigPath,
} from '../src/store.mjs';
import {
  expectStoreError,
  makeStore,
  makeTempEnv,
  mtimeNs,
  readJson,
  sleep,
  writeJson,
} from './helpers/store-test-env.mjs';

describe('presets and frontmatter parsing', () => {
  it('assigns distinct colors and uses weighted suggestions without general fallback', () => {
    const wealth = DEFAULT_SEED_GROUPS.find((g) => g.id === 'wealth-compliance');
    const quant = DEFAULT_SEED_GROUPS.find((g) => g.id === 'quant-research');
    assert.equal(wealth.color, '#0D9488');
    assert.equal(quant.color, '#D97706');
    assert.notEqual(wealth.color, quant.color);

    const seed = buildInitialSeedState(['tidy', 'pdf']);
    assert.deepEqual(seed.globalEnabledGroupIds, ['general']);
    assert.deepEqual(seed.globalGroups.find((g) => g.id === 'general').skills, ['pdf', 'tidy']);

    const valuation = suggestCategoryForSkill(
      'valuation-model',
      '公司估值建模与估值分析',
      new Set(['general', 'plotting', 'quant-research'])
    );
    assert.equal(valuation.suggestedGroupId, 'quant-research');
    assert.ok(valuation.confidence > 0.5);
    assert.match(valuation.reason, /quant-research/);

    const tie = suggestCategoryForSkill('paper-plot', '', new Set(['academic', 'plotting']));
    assert.equal(tie.suggestedGroupId, null);
    assert.equal(tie.confidence, 0);
    assert.match(tie.reason, /并列/);

    const belowThreshold = suggestCategoryForSkill('mystery-skill', '生成图表', new Set(['plotting']));
    assert.equal(belowThreshold.suggestedGroupId, null);

    const noFallback = suggestCategoryForSkill('totally-unrelated-xyz', 'nothing here', new Set(['general']));
    assert.equal(noFallback.suggestedGroupId, null);

    assert.equal(
      suggestCategoryIdForSkill('matplotlib', 'Create plots', new Set(['plotting'])),
      'plotting'
    );
  });

  it('parses frontmatter variants, inline comments, and escapes in one pass', () => {
    const folded = parseSkillFrontmatter('---\nname: foo\ndescription: >-\n  line one\n  line two\n---\nbody');
    assert.equal(folded.valid, true);
    assert.equal(folded.name, 'foo');
    assert.equal(folded.description, 'line one line two');

    const missing = parseSkillFrontmatter('# no yaml');
    assert.equal(missing.valid, false);
    assert.match(missing.issue, /frontmatter/i);

    // Single-pass unescape: raw "a\\nb" (escaped backslash followed by n) must stay literal backslash + n.
    const escapedBackslash = parseSkillFrontmatter(
      '---\nname: esc1\ndescription: "a\\\\nb"\n---\nbody'
    );
    assert.equal(escapedBackslash.valid, true);
    assert.equal(escapedBackslash.description, 'a\\nb');

    const escapes = parseSkillFrontmatter(
      '---\nname: esc2\ndescription: "line\\nnext\\tq\\"end"\n---\nbody'
    );
    assert.equal(escapes.valid, true);
    assert.equal(escapes.description, 'line next q"end');

    const comment = parseSkillFrontmatter(
      '---\nname: c1\ndescription: Plain text # trailing comment\n---\nbody'
    );
    assert.equal(comment.description, 'Plain text');

    const quotedHash = parseSkillFrontmatter(
      '---\nname: c2\ndescription: "Hash # inside"\n---\nbody'
    );
    assert.equal(quotedHash.description, 'Hash # inside');
  });

  it('detects nameMismatch between frontmatter name and folder name', () => {
    const env = makeTempEnv();
    try {
      env.writeSkill('alias-folder', '---\nname: real-name\ndescription: alias test skill.\n---\n# alias\n');
      const store = makeStore(env);
      const state = store.getState();
      const skill = state.skills.find((s) => s.name === 'alias-folder');
      assert.ok(skill);
      assert.equal(skill.displayName, 'real-name');
      assert.equal(skill.nameMismatch, true);
      const tidy = state.skills.find((s) => s.name === 'tidy');
      assert.equal(tidy.nameMismatch, false);
    } finally {
      env.cleanup();
    }
  });
});

describe('skill-manager store core', () => {
  it('initializes seed state idempotently with ~/ forward-slash paths and revision 1', () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      const s1 = store.getState();
      assert.equal(s1.ok, true);
      assert.equal(s1.revision, 1);
      assert.equal(s1.mode, 'ready');
      assert.equal(s1.recovery, null);
      assert.equal(s1.tokenBudget, 10000);
      assert.equal(s1.undoAvailable, null);
      assert.equal(s1.sourceStatus.totalSkills, 7);
      assert.equal(s1.sourceStatus.invalidCount, 1);
      assert.equal(s1.sourceStatus.ungroupedCount, 2); // custom-new-skill + broken-skill
      assert.ok(s1.paths.trashDir.endsWith('trash'));
      assert.ok(Array.isArray(s1.trashItems));
      assert.equal(s1.trashItems.length, 0);

      const globalJson = readJson(path.join(env.geminiConfigDir, 'skills.json'));
      assert.deepEqual(globalJson.inherits, [{ path: '~/.gemini/config/skill-layers/general.json' }]);

      const generalLayer = readJson(path.join(env.geminiConfigDir, 'skill-layers', 'general.json'));
      assert.equal(generalLayer.entries.length, 1);
      assert.equal(generalLayer.entries[0].path, '~/.cc-switch/skills');
      assert.deepEqual(generalLayer.entries[0].include_only, ['pdf', 'tidy']);

      const rawState = readJson(env.statePath);
      assert.equal(rawState.revision, 1);
      assert.ok(Array.isArray(rawState.managedLayerPaths));
      assert.ok(rawState.managedLayerPaths.includes('~/.gemini/config/skill-layers/general.json'));

      const store2 = makeStore(env);
      const s2 = store2.getState();
      assert.equal(s2.revision, 1);
      assert.equal(s2.globalGroups.length, s1.globalGroups.length);
      assert.deepEqual(s2.globalEnabledGroupIds, s1.globalEnabledGroupIds);
    } finally {
      env.cleanup();
    }
  });

  it('handles empty groups safely without emitting include_only: [] or inherits, and skips identical writes', async () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      const before = store.getState();
      const prevIds = new Set(before.globalGroups.map((g) => g.id));
      const afterCreate = store.createGroup({ scope: 'global', name: 'Empty Group', skills: [] });
      const created = afterCreate.globalGroups.find((g) => !prevIds.has(g.id));
      assert.ok(created);

      const globalJsonPath = path.join(env.geminiConfigDir, 'skills.json');
      const globalMtimeBefore = mtimeNs(globalJsonPath);
      await sleep(25);
      store.toggleGlobalGroup({ groupId: created.id, enabled: true });
      const layerPath = path.join(env.geminiConfigDir, 'skill-layers', `${created.id}.json`);
      const layer = readJson(layerPath);
      assert.deepEqual(layer, { entries: [] });
      const globalJson = readJson(globalJsonPath);
      assert.equal(globalJson.inherits.some((i) => i.path.includes(created.id)), false);
      // Content identical -> writeJsonAtomic skipped disk write.
      assert.equal(mtimeNs(globalJsonPath), globalMtimeBefore);

      const s = store.getState();
      const createdState = s.globalGroups.find((g) => g.id === created.id);
      assert.equal(createdState.enabled, true);
      assert.equal(createdState.skillCount, 0);
      assert.equal(createdState.netAddCount, 0);
      assert.deepEqual(s.globalEnabledGroupIds, ['general', created.id]);
    } finally {
      env.cleanup();
    }
  });

  it('preserves non-managed inherits/entries and never deletes user layer files like team.json', () => {
    const env = makeTempEnv();
    try {
      const layersDir = path.join(env.geminiConfigDir, 'skill-layers');
      fs.mkdirSync(layersDir, { recursive: true });
      const teamLayerPath = path.join(layersDir, 'team.json');
      const teamLayerContent = '{"entries":[{"path":"~/team-skills"}]}\n';
      fs.writeFileSync(teamLayerPath, teamLayerContent, 'utf8');
      writeJson(path.join(env.geminiConfigDir, 'skills.json'), {
        inherits: [{ path: '~/.gemini/config/skill-layers/team.json' }],
        entries: [{ path: '~/my-extra-skills' }],
      });

      const store = makeStore(env);
      let state = store.getState();
      assert.equal(state.sourceStatus.externalGlobalInherits, 1);
      assert.equal(state.sourceStatus.externalGlobalEntries, 1);
      assert.equal(fs.existsSync(teamLayerPath), true);
      assert.equal(fs.readFileSync(teamLayerPath, 'utf8'), teamLayerContent);
      assert.equal(readJson(env.statePath).managedLayerPaths.includes('~/.gemini/config/skill-layers/team.json'), false);

      store.toggleGlobalGroup({ groupId: 'academic', enabled: true });
      const globalJson = readJson(path.join(env.geminiConfigDir, 'skills.json'));
      assert.ok(globalJson.inherits.some((i) => i.path === '~/.gemini/config/skill-layers/team.json'));
      assert.ok(globalJson.inherits.some((i) => i.path === '~/.gemini/config/skill-layers/general.json'));
      assert.ok(globalJson.inherits.some((i) => i.path === '~/.gemini/config/skill-layers/academic.json'));
      assert.deepEqual(globalJson.entries, [{ path: '~/my-extra-skills' }]);
      assert.equal(fs.readFileSync(teamLayerPath, 'utf8'), teamLayerContent);

      // Project custom inherit under layersDir must also survive as non-managed.
      const projDir = path.join(env.root, 'proj-preserve');
      fs.mkdirSync(path.join(projDir, '.agents'), { recursive: true });
      writeJson(path.join(projDir, '.agents', 'skills.json'), {
        inherits: [
          { path: 'tools/team-skills.json' },
          { path: '~/.gemini/config/skill-layers/team.json' },
        ],
        entries: [{ path: 'local-skills' }],
      });
      store.toggleProjectGroup({
        projectPath: projDir,
        groupType: 'global',
        groupId: 'plotting',
        enabled: true,
      });
      const projJson = readJson(path.join(projDir, '.agents', 'skills.json'));
      assert.deepEqual(projJson.inherits, [
        { path: 'tools/team-skills.json' },
        { path: '~/.gemini/config/skill-layers/team.json' },
      ]);
      assert.deepEqual(projJson.entries, [
        { path: 'local-skills' },
        { path: '.agents/.sm-skills', include_only: ['matplotlib'] },
      ]);
      assert.equal(fs.existsSync(path.join(projDir, '.agents', '.sm-skills', 'matplotlib', 'SKILL.md')), true);
      state = store.getState();
      const proj = state.projects.find((p) => p.path === projDir);
      assert.equal(proj.external.inheritsCount, 2);
      assert.equal(proj.external.entriesCount, 1);
    } finally {
      env.cleanup();
    }
  });

  it('reports external bypass entries for global and project configs', () => {
    const env = makeTempEnv();
    try {
      writeJson(path.join(env.geminiConfigDir, 'skills.json'), {
        entries: [{ path: '~/.cc-switch/skills' }],
      });
      const projDir = path.join(env.root, 'proj-bypass');
      fs.mkdirSync(path.join(projDir, '.agents'), { recursive: true });
      writeJson(path.join(projDir, '.agents', 'skills.json'), {
        inherits: [{ path: env.sourceSkillsDir }],
        entries: [{ path: '~/extra-project-entries' }],
      });
      const store = makeStore(env);
      store.addProject({ path: projDir });
      const state = store.getState();
      assert.equal(state.sourceStatus.externalGlobalEntries, 1);
      const globalBypass = state.sourceStatus.bypassEntries.find((b) => b.scope === 'global');
      assert.ok(globalBypass);
      assert.equal(globalBypass.targetPath, path.join(env.geminiConfigDir, 'skills.json'));
      assert.equal(globalBypass.entryPath, '~/.cc-switch/skills');

      const proj = state.projects.find((p) => p.path === projDir);
      assert.equal(proj.external.inheritsCount, 1);
      assert.equal(proj.external.entriesCount, 1);
      assert.equal(proj.external.bypassEntries.length, 1);
      assert.equal(proj.external.bypassEntries[0].scope, 'project');
      assert.equal(proj.external.bypassEntries[0].targetPath, proj.skillsJsonPath);
      assert.equal(proj.external.bypassEntries[0].entryPath, env.sourceSkillsDir);
      assert.ok(
        state.sourceStatus.bypassEntries.some((b) => b.scope === 'project' && b.entryPath === env.sourceSkillsDir)
      );
    } finally {
      env.cleanup();
    }
  });

  it('validates colors and IDs strictly on writes and falls back on normalize', () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      store.getState();

      expectStoreError(
        () =>
          store.applyOps({
            ops: [{ op: 'group.create', scope: 'global', name: 'BadColor', color: 'red' }],
          }),
        'VALIDATION'
      );
      expectStoreError(
        () =>
          store.applyOps({
            ops: [{ op: 'group.create', scope: 'global', name: 'BadColor2', color: '#12345' }],
          }),
        'VALIDATION'
      );
      expectStoreError(
        () =>
          store.applyOps({
            ops: [{ op: 'group.update', scope: 'global', groupId: 'general', color: '#GGGGGG' }],
          }),
        'VALIDATION'
      );
      expectStoreError(
        () =>
          store.applyOps({
            ops: [{ op: 'group.update', scope: 'global', groupId: 'Bad_ID!', name: 'x' }],
          }),
        'VALIDATION'
      );
      expectStoreError(
        () =>
          store.applyOps({
            ops: [{ op: 'group.update', scope: 'global', groupId: 'not-found', name: 'x' }],
          }),
        'NOT_FOUND'
      );

      const created = store.applyOps({
        ops: [{ op: 'group.create', scope: 'global', name: 'GoodColor', color: '#0D9488' }],
      });
      const gid = created.effects.created[0].groupId;
      assert.match(gid, /^[a-z0-9][a-z0-9-]{0,62}$/);
      const goodGroup = created.state.globalGroups.find((g) => g.id === gid);
      assert.equal(goodGroup.color, '#0D9488');

      // Corrupt color/id in state.json -> normalize falls back to palette and valid unique IDs.
      const raw = readJson(env.statePath);
      raw.globalGroups[0].color = 'red';
      raw.globalGroups[0].id = 'BAD_ID!';
      raw.globalGroups[1].color = '#12345';
      raw.globalGroups[1].id = raw.globalGroups[2].id; // duplicate id
      writeJson(env.statePath, raw);
      const store2 = makeStore(env);
      const state2 = store2.getState();
      assert.match(state2.globalGroups[0].color, /^#[0-9a-fA-F]{6}$/);
      assert.equal(state2.globalGroups[0].color, '#2563EB');
      assert.match(state2.globalGroups[1].color, /^#[0-9a-fA-F]{6}$/);
      const ids = state2.globalGroups.map((g) => g.id);
      assert.equal(new Set(ids).size, ids.length);
      for (const id of ids) assert.match(id, /^[a-z0-9][a-z0-9-]{0,62}$/);
    } finally {
      env.cleanup();
    }
  });

  it('enters readonly-recovery on corrupt/empty state.json and preserves original + backup', () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      store.getState();
      const statePath = env.statePath;
      fs.writeFileSync(statePath, '{ broken json', 'utf8');

      const store2 = makeStore(env);
      const state = store2.getState();
      assert.equal(state.ok, true);
      assert.equal(state.mode, 'readonly-recovery');
      assert.ok(state.recovery);
      assert.equal(state.recovery.originalPath, statePath);
      assert.ok(state.recovery.reason.length > 0);
      assert.ok(fs.existsSync(state.recovery.backupPath));
      assert.match(path.basename(state.recovery.backupPath), /^state\.json\.corrupt-.+\.bak$/);
      assert.equal(fs.readFileSync(statePath, 'utf8'), '{ broken json');
      assert.equal(fs.readFileSync(state.recovery.backupPath, 'utf8'), '{ broken json');
      assert.equal(state.revision, 0);
      // Second read must not spam backups.
      const backupsBefore = fs.readdirSync(env.dataDir).filter((f) => f.startsWith('state.json.corrupt-')).length;
      store2.getState();
      const backupsAfter = fs.readdirSync(env.dataDir).filter((f) => f.startsWith('state.json.corrupt-')).length;
      assert.equal(backupsAfter, backupsBefore);

      const err = expectStoreError(
        () => store2.applyOps({ ops: [{ op: 'settings.tokenBudget', tokenBudget: 20000 }] }),
        'STATE_CORRUPT'
      );
      assert.ok(err.backupPath);
      assert.equal(fs.readFileSync(statePath, 'utf8'), '{ broken json');

      // Empty state file is also recovery (distinct reason).
      const env2 = makeTempEnv();
      try {
        fs.writeFileSync(path.join(env2.dataDir, 'state.json'), '', 'utf8');
        const store3 = makeStore(env2);
        const st3 = store3.getState();
        assert.equal(st3.mode, 'readonly-recovery');
        assert.ok(st3.recovery.backupPath);
        assert.match(st3.recovery.reason, /空/);
      } finally {
        env2.cleanup();
      }
    } finally {
      env.cleanup();
    }
  });

  it('backs up corrupt global/project skills.json and throws PARSE_ERROR without overwriting', () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      store.getState();
      const globalJsonPath = path.join(env.geminiConfigDir, 'skills.json');
      fs.writeFileSync(globalJsonPath, '{not valid json', 'utf8');

      const err = expectStoreError(
        () => store.toggleGlobalGroup({ groupId: 'academic', enabled: true }),
        'PARSE_ERROR'
      );
      assert.ok(err.backupPath);
      assert.ok(fs.existsSync(err.backupPath));
      assert.equal(fs.readFileSync(globalJsonPath, 'utf8'), '{not valid json');
      assert.equal(fs.readFileSync(err.backupPath, 'utf8'), '{not valid json');
      assert.equal(store.getState().revision, 1);

      // Project skills.json corruption.
      const projDir = path.join(env.root, 'proj-corrupt-json');
      fs.mkdirSync(path.join(projDir, '.agents'), { recursive: true });
      const projJsonPath = path.join(projDir, '.agents', 'skills.json');
      fs.writeFileSync(projJsonPath, '[' + 'broken', 'utf8');
      const err2 = expectStoreError(
        () =>
          store.toggleProjectGroup({
            projectPath: projDir,
            groupType: 'global',
            groupId: 'academic',
            enabled: true,
          }),
        'PARSE_ERROR'
      );
      assert.ok(err2.backupPath);
      assert.equal(fs.readFileSync(projJsonPath, 'utf8'), '[' + 'broken');
      assert.equal(store.getState().revision, 1);
    } finally {
      env.cleanup();
    }
  });
});
