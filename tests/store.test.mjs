import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SEED_GROUPS,
  buildInitialSeedState,
  suggestCategoryForSkill,
  suggestCategoryIdForSkill,
} from '../src/presets.mjs';
import {
  createSkillManagerStore,
  decodeFileUriToPath,
  isGitExcluded,
  parseSkillFrontmatter,
  syncGitExclude,
  toAntigravityConfigPath,
} from '../src/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.resolve(__dirname, '..', 'src', 'server.mjs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-mgr-test-'));
  const homeDir = path.join(root, 'home');
  const sourceSkillsDir = path.join(homeDir, '.cc-switch', 'skills');
  const geminiConfigDir = path.join(homeDir, '.gemini', 'config');
  const legacySkillsDir = path.join(geminiConfigDir, 'skills');
  const projectsIndexDir = path.join(geminiConfigDir, 'projects');
  const dataDir = path.join(root, 'data');

  fs.mkdirSync(sourceSkillsDir, { recursive: true });
  fs.mkdirSync(legacySkillsDir, { recursive: true });
  fs.mkdirSync(projectsIndexDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const writeSkill = (name, mdContent) => {
    const dir = path.join(sourceSkillsDir, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), mdContent, 'utf8');
  };

  writeSkill(
    'tidy',
    '---\nname: tidy\ndescription: Clean up dead code and redundant rules in a project.\n---\n# tidy\n'
  );
  writeSkill(
    'pdf',
    '---\nname: pdf\ndescription: >-\n  Extract text and tables from PDF\n  documents and generate PDFs.\n---\n# pdf\n'
  );
  writeSkill(
    'academic-paper',
    '---\nname: academic-paper\ndescription: "Write academic papers with citations and LaTeX."\n---\n# paper\n'
  );
  writeSkill(
    'matplotlib',
    '---\nname: matplotlib\ndescription: Create publication quality plots in Python.\n---\n# matplotlib\n'
  );
  writeSkill(
    'akquant',
    '---\nname: akquant\ndescription: 生成 akquant 量化回测策略代码。\n---\n# akquant\n'
  );
  writeSkill(
    'custom-new-skill',
    '---\nname: custom-new-skill\ndescription: Brand new GitHub skill for testing ungrouped state.\n---\n# custom\n'
  );
  writeSkill('broken-skill', '# Missing frontmatter\nNo YAML here.\n');

  return {
    root,
    homeDir,
    sourceSkillsDir,
    geminiConfigDir,
    legacySkillsDir,
    projectsIndexDir,
    dataDir,
    statePath: path.join(dataDir, 'state.json'),
    trashDir: path.join(dataDir, 'trash'),
    undoDir: path.join(dataDir, 'undo'),
    lockDir: path.join(dataDir, '.state.lock'),
    writeSkill,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

function makeStore(env, options = {}) {
  return createSkillManagerStore({
    homeDir: env.homeDir,
    sourceSkillsDir: env.sourceSkillsDir,
    geminiConfigDir: env.geminiConfigDir,
    dataDir: env.dataDir,
    ...options,
  });
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function mtimeNs(filePath) {
  return fs.statSync(filePath, { bigint: true }).mtimeNs;
}

function expectStoreError(fn, code) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `expected error with code ${code}`);
  assert.equal(caught.code, code, `expected ${code}, got ${caught.code}: ${caught.message}`);
  return caught;
}

function findLegacyMarkers(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  return {
    content,
    startCount: (content.match(/# >>> skill-manager/g) || []).length,
    endCount: (content.match(/# <<< skill-manager/g) || []).length,
  };
}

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

  it('applies its own git exclude block, preserves user rules, and refuses unsafe writes', async () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      store.getState();

      const repoDir = path.join(env.root, 'repo-std');
      fs.mkdirSync(path.join(repoDir, '.git', 'info'), { recursive: true });
      fs.writeFileSync(path.join(repoDir, '.gitignore'), 'node_modules/\n', 'utf8');
      const excludePath = path.join(repoDir, '.git', 'info', 'exclude');
      // User-authored identical marker lines + other rules must never be deleted.
      fs.writeFileSync(
        excludePath,
        '# header\n*.log\n.agents/skills.json\n.agents/.sm-skills/\n',
        'utf8'
      );

      store.toggleProjectGroup({ projectPath: repoDir, groupType: 'global', groupId: 'academic', enabled: true });
      let markers = findLegacyMarkers(excludePath);
      assert.equal(markers.startCount, 1);
      assert.equal(markers.endCount, 1);
      assert.match(markers.content, /# >>> skill-manager/);
      assert.match(markers.content, /\.agents\/skills\.json/);
      assert.match(markers.content, /\.agents\/\.sm-skills\//);
      assert.equal(fs.readFileSync(path.join(repoDir, '.gitignore'), 'utf8'), 'node_modules/\n');

      store.setProjectGitExclude({ projectPath: repoDir, gitExclude: false });
      markers = findLegacyMarkers(excludePath);
      assert.equal(markers.startCount, 0);
      assert.equal(markers.endCount, 0);
      assert.match(markers.content, /# header/);
      assert.match(markers.content, /\*\.log/);
      // User's hand-written marker lines survived; actual git exclusion stays true.
      assert.match(markers.content, /^\.agents\/skills\.json$/m);
      assert.match(markers.content, /^\.agents\/\.sm-skills\/$/m);
      assert.equal(isGitExcluded(repoDir), true);

      // Legacy-only single-line file (no other rules) migrates cleanly.
      const repoDir2 = path.join(env.root, 'repo-legacy');
      fs.mkdirSync(path.join(repoDir2, '.git', 'info'), { recursive: true });
      const excludePath2 = path.join(repoDir2, '.git', 'info', 'exclude');
      fs.writeFileSync(excludePath2, '.agents/skills.json\n.agents/.sm-skills/\n', 'utf8');
      store.toggleProjectGroup({ projectPath: repoDir2, groupType: 'global', groupId: 'academic', enabled: true });
      let m2 = findLegacyMarkers(excludePath2);
      assert.equal(m2.startCount, 1);
      assert.equal((m2.content.match(/^\.agents\/skills\.json$/gm) || []).length, 1);
      assert.equal((m2.content.match(/^\.agents\/\.sm-skills\/$/gm) || []).length, 1);
      store.setProjectGitExclude({ projectPath: repoDir2, gitExclude: false });
      m2 = findLegacyMarkers(excludePath2);
      assert.equal(m2.startCount, 0);
      assert.equal(m2.content.includes('.agents/skills.json'), false);
      assert.equal(m2.content.includes('.agents/.sm-skills'), false);
      assert.equal(isGitExcluded(repoDir2), false);

      // Worktree .git file with commondir.
      const commonGitDir = path.join(env.root, 'common-git');
      const wtGitDir = path.join(commonGitDir, 'worktrees', 'wt1');
      const wtDir = path.join(env.root, 'repo-wt');
      fs.mkdirSync(path.join(commonGitDir, 'info'), { recursive: true });
      fs.mkdirSync(wtGitDir, { recursive: true });
      fs.mkdirSync(wtDir, { recursive: true });
      fs.writeFileSync(path.join(wtGitDir, 'commondir'), '../..\n', 'utf8');
      fs.writeFileSync(path.join(wtDir, '.git'), `gitdir: ${wtGitDir}\n`, 'utf8');
      store.toggleProjectGroup({ projectPath: wtDir, groupType: 'global', groupId: 'plotting', enabled: true });
      assert.match(fs.readFileSync(path.join(commonGitDir, 'info', 'exclude'), 'utf8'), /\.agents\/skills\.json/);

      // Missing project directory: refuse silent success for writes, allow read/remove path.
      const missingDir = path.join(env.root, 'does-not-exist');
      const missingErr = expectStoreError(() => syncGitExclude(missingDir, true), 'PROJECT_MISSING');
      assert.equal(missingErr.message.includes('不存在'), true);
      assert.doesNotThrow(() => {
        const res = syncGitExclude(missingDir, false);
        assert.equal(res.isGitRepo, false);
      });
      const storeErr = expectStoreError(
        () => store.setProjectGitExclude({ projectPath: missingDir, gitExclude: true }),
        'PROJECT_MISSING'
      );
      assert.ok(storeErr.message.includes('不存在'));

      // Read failure (exclude path is a directory) throws instead of clobbering rules.
      const repoDir3 = path.join(env.root, 'repo-readfail');
      fs.mkdirSync(path.join(repoDir3, '.git', 'info', 'exclude'), { recursive: true });
      expectStoreError(() => syncGitExclude(repoDir3, false), 'WRITE_FAILED');
      assert.equal(fs.statSync(path.join(repoDir3, '.git', 'info', 'exclude')).isDirectory(), true);

      // Worktree pointing at missing gitDir must not mkdir info.
      const badWt = path.join(env.root, 'repo-bad-wt');
      fs.mkdirSync(badWt, { recursive: true });
      fs.writeFileSync(path.join(badWt, '.git'), `gitdir: ${path.join(env.root, 'missing-gitdir')}\n`, 'utf8');
      const badRes = syncGitExclude(badWt, true);
      assert.equal(badRes.isGitRepo, false);
      assert.equal(fs.existsSync(path.join(env.root, 'missing-gitdir')), false);
    } finally {
      env.cleanup();
    }
  });

  it('cleans legacy skills by grade, trashes local-only, supports restore, and lazily expires trash', () => {
    const env = makeTempEnv();
    try {
      fs.mkdirSync(path.join(env.legacySkillsDir, 'pdf'), { recursive: true });
      fs.writeFileSync(path.join(env.legacySkillsDir, 'pdf', 'SKILL.md'), 'dup', 'utf8');
      fs.mkdirSync(path.join(env.legacySkillsDir, '.cc-switch-toggle-ABC'), { recursive: true });
      fs.mkdirSync(path.join(env.legacySkillsDir, 'my-local-only'), { recursive: true });
      fs.writeFileSync(path.join(env.legacySkillsDir, 'my-local-only', 'SKILL.md'), 'local-only-content', 'utf8');

      let hasSymlink = false;
      try {
        fs.symlinkSync(
          path.join(env.root, 'missing-target-for-broken-link'),
          path.join(env.legacySkillsDir, 'matplotlib'),
          'dir'
        );
        hasSymlink = true;
      } catch {
        hasSymlink = false;
      }

      const store = makeStore(env);
      const initial = store.getState();
      assert.equal(initial.legacySkills.find((x) => x.name === 'pdf')?.kind, 'duplicate');
      assert.equal(initial.legacySkills.find((x) => x.name === '.cc-switch-toggle-ABC')?.kind, 'temp');
      assert.equal(initial.legacySkills.find((x) => x.name === 'my-local-only')?.defaultSelected, false);
      if (hasSymlink) assert.equal(initial.legacySkills.find((x) => x.name === 'matplotlib')?.kind, 'duplicate');

      const names = ['../escape', 'a/b', 'C:\\Windows', 'pdf', '.cc-switch-toggle-ABC', 'my-local-only'];
      if (hasSymlink) names.push('matplotlib');
      const res = store.cleanupLegacySkills({ names });
      assert.equal(res.ok, true);
      assert.deepEqual(res.errors.length, 3);
      assert.deepEqual(
        res.removed,
        hasSymlink ? ['pdf', '.cc-switch-toggle-ABC', 'matplotlib'] : ['pdf', '.cc-switch-toggle-ABC']
      );
      assert.equal(res.trashed.length, 1);
      assert.equal(res.trashed[0].name, 'my-local-only');
      const trashId = res.trashed[0].trashId;
      assert.match(trashId, /^\d+_my-local-only$/);
      assert.equal(fs.existsSync(path.join(env.legacySkillsDir, 'pdf')), false);
      assert.equal(fs.existsSync(path.join(env.legacySkillsDir, '.cc-switch-toggle-ABC')), false);
      assert.equal(fs.existsSync(path.join(env.legacySkillsDir, 'my-local-only')), false);
      if (hasSymlink) {
        assert.equal(fs.existsSync(path.join(env.legacySkillsDir, 'matplotlib')), false);
        // Source skill untouched (link target never traversed/deleted).
        assert.equal(fs.existsSync(path.join(env.sourceSkillsDir, 'matplotlib', 'SKILL.md')), true);
      }
      assert.equal(fs.existsSync(path.join(env.sourceSkillsDir, 'pdf', 'SKILL.md')), true);
      assert.ok(fs.existsSync(path.join(env.trashDir, trashId, 'metadata.json')));
      assert.equal(res.state.trashItems.length, 1);
      assert.equal(res.state.trashItems[0].id, trashId);
      assert.equal(res.state.trashItems[0].originalName, 'my-local-only');

      const restored = store.restoreLegacyTrash({ id: trashId });
      assert.equal(restored.ok, true);
      assert.equal(restored.restoredName, 'my-local-only');
      assert.equal(
        fs.readFileSync(path.join(env.legacySkillsDir, 'my-local-only', 'SKILL.md'), 'utf8'),
        'local-only-content'
      );
      assert.equal(restored.state.trashItems.length, 0);
      assert.equal(fs.existsSync(path.join(env.trashDir, trashId)), false);
      expectStoreError(() => store.restoreLegacyTrash({ id: trashId }), 'NOT_FOUND');

      // Expired trash is lazily cleaned on getState.
      fs.mkdirSync(path.join(env.legacySkillsDir, 'old-local'), { recursive: true });
      fs.writeFileSync(path.join(env.legacySkillsDir, 'old-local', 'SKILL.md'), 'old', 'utf8');
      const res2 = store.cleanupLegacySkills({ names: ['old-local'] });
      const oldId = res2.trashed[0].trashId;
      const metaPath = path.join(env.trashDir, oldId, 'metadata.json');
      const meta = readJson(metaPath);
      meta.expiresAt = new Date(Date.now() - 1000).toISOString();
      writeJson(metaPath, meta);
      const afterExpire = store.getState();
      assert.equal(afterExpire.trashItems.some((item) => item.id === oldId), false);
      assert.equal(fs.existsSync(path.join(env.trashDir, oldId)), false);
    } finally {
      env.cleanup();
    }
  });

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
      void exId;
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

  it('undo restores snapshot, bumps revision monotonically, and rejects stale/expired/unknown tokens', () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      store.getState();
      const r1 = store.applyOps({
        expectedRevision: 1,
        label: 'add custom',
        ops: [{ op: 'member.set', scope: 'global', groupId: 'general', skill: 'custom-new-skill', present: true }],
      });
      assert.equal(r1.revision, 2);
      assert.ok(r1.undo.token);
      assert.equal(
        readJson(path.join(env.geminiConfigDir, 'skill-layers', 'general.json')).entries[0].include_only.includes(
          'custom-new-skill'
        ),
        true
      );

      const u1 = store.undo({ token: r1.undo.token, expectedRevision: 2 });
      assert.equal(u1.ok, true);
      assert.equal(u1.revision, 3);
      assert.equal(u1.restoredLabel, 'add custom');
      assert.equal(u1.undo, null);
      assert.equal(
        u1.state.globalGroups.find((g) => g.id === 'general').skills.includes('custom-new-skill'),
        false
      );
      assert.deepEqual(
        readJson(path.join(env.geminiConfigDir, 'skill-layers', 'general.json')).entries[0].include_only,
        ['pdf', 'tidy']
      );
      assert.equal(readJson(env.statePath).revision, 3);
      assert.equal(store.getState().revision, 3);
      expectStoreError(() => store.undo({ token: r1.undo.token, expectedRevision: 3 }), 'NOT_FOUND');

      // Two transactions; older snapshot conflicts once state advanced without expectedRevision.
      const r2 = store.applyOps({
        expectedRevision: 3,
        label: 'toggle academic',
        ops: [{ op: 'globalGroup.toggle', groupId: 'academic', enabled: true }],
      });
      assert.equal(r2.revision, 4);
      const r3 = store.applyOps({
        expectedRevision: 4,
        label: 'raise budget',
        ops: [{ op: 'settings.tokenBudget', tokenBudget: 18000 }],
      });
      assert.equal(r3.revision, 5);
      const conflictOld = expectStoreError(
        () => store.undo({ token: r2.undo.token, expectedRevision: 4 }),
        'UNDO_CONFLICT'
      );
      assert.equal(conflictOld.currentRevision, 5);
      // Even when expectedRevision matches latest revision, stale token must still conflict.
      const conflictStaleWithLatestRev = expectStoreError(
        () => store.undo({ token: r2.undo.token, expectedRevision: 5 }),
        'UNDO_CONFLICT'
      );
      assert.equal(conflictStaleWithLatestRev.currentRevision, 5);
      expectStoreError(
        () => store.undo({ token: r3.undo.token, expectedRevision: 4 }),
        'UNDO_CONFLICT'
      );
      // Latest snapshot still valid and restores budget change.
      const u3 = store.undo({ token: r3.undo.token, expectedRevision: 5 });
      assert.equal(u3.ok, true);
      assert.equal(u3.revision, 6);
      assert.equal(u3.state.tokenBudget, 10000);
      assert.equal(u3.undo && u3.undo.token, r2.undo.token);

      // Expired snapshot -> UNDO_EXPIRED.
      const tokenPath = path.join(env.undoDir, `${r2.undo.token}.json`);
      const meta = readJson(tokenPath);
      meta.expiresAt = new Date(Date.now() - 1000).toISOString();
      writeJson(tokenPath, meta);
      expectStoreError(() => store.undo({ token: r2.undo.token, expectedRevision: 6 }), 'UNDO_EXPIRED');
      expectStoreError(() => store.undo({ token: 'deadbeefdeadbeef' }), 'NOT_FOUND');
    } finally {
      env.cleanup();
    }
  });
});

describe('autoClassify and previewSkill', () => {
  it('autoClassify dryRun skips invalid skills, never falls back to general, and applies tweaked assignments', () => {
    const env = makeTempEnv();
    try {
      env.writeSkill(
        'quant-strategy-extra',
        '---\nname: quant-strategy-extra\ndescription: 量化回测与交易策略分析\n---\n# q\n'
      );
      env.writeSkill(
        'plot-helper',
        '---\nname: plot-helper\ndescription: data visualization charts\n---\n# p\n'
      );
      env.writeSkill(
        'unrelated-xyz',
        '---\nname: unrelated-xyz\ndescription: nothing matches here at all\n---\n# u\n'
      );
      const store = makeStore(env);
      store.getState();
      const statePathBefore = fs.readFileSync(env.statePath, 'utf8');

      const dry = store.autoClassifyUngrouped({ dryRun: true });
      assert.equal(dry.ok, true);
      assert.equal(dry.dryRun, true);
      assert.equal(fs.readFileSync(env.statePath, 'utf8'), statePathBefore);
      assert.equal(dry.summary.totalUngrouped, 5);
      assert.equal(dry.summary.invalidCount, 1);
      assert.equal(dry.summary.suggestedCount, 2);
      assert.equal(dry.summary.unmatchedCount, 2);
      assert.equal(dry.skippedInvalid.length, 1);
      assert.equal(dry.skippedInvalid[0].name, 'broken-skill');
      assert.ok(dry.skippedInvalid[0].issue.length > 0);
      assert.equal(dry.suggestions.length, 4);
      const customSug = dry.suggestions.find((s) => s.name === 'custom-new-skill');
      assert.equal(customSug.suggestedGroupId, null);
      const quantSug = dry.suggestions.find((s) => s.name === 'quant-strategy-extra');
      assert.equal(quantSug.suggestedGroupId, 'quant-research');
      assert.ok(quantSug.confidence >= 0.5);
      const plotSug = dry.suggestions.find((s) => s.name === 'plot-helper');
      assert.equal(plotSug.suggestedGroupId, 'plotting');

      const res = store.autoClassifyUngrouped({
        dryRun: false,
        assignments: [
          { name: 'custom-new-skill', groupId: 'engineering' },
          { name: 'broken-skill', groupId: 'engineering' },
          { name: 'plot-helper', groupId: 'academic' },
          { name: 'quant-strategy-extra', groupId: 'quant-research' },
        ],
      });
      assert.equal(res.ok, true);
      assert.equal(res.dryRun, false);
      assert.equal(res.classifiedCount, 3);
      assert.equal(res.skippedCount, 2);
      assert.ok(res.undo && res.undo.token);
      const st = res.state;
      assert.ok(st.globalGroups.find((g) => g.id === 'engineering').skills.includes('custom-new-skill'));
      assert.ok(st.globalGroups.find((g) => g.id === 'academic').skills.includes('plot-helper'));
      assert.ok(st.globalGroups.find((g) => g.id === 'quant-research').skills.includes('quant-strategy-extra'));
      assert.equal(st.globalGroups.find((g) => g.id === 'general').skills.includes('custom-new-skill'), false);
      assert.equal(
        st.globalGroups.some((g) => g.skills.includes('broken-skill')),
        false
      );
      assert.equal(st.revision, 2);
      expectStoreError(
        () => store.autoClassifyUngrouped({ dryRun: false, assignments: 'bad' }),
        'VALIDATION'
      );
    } finally {
      env.cleanup();
    }
  });

  it('autoClassify without assignments applies only high-confidence suggestions', () => {
    const env = makeTempEnv();
    try {
      env.writeSkill(
        'quant-strategy-extra',
        '---\nname: quant-strategy-extra\ndescription: 量化回测与交易策略分析\n---\n# q\n'
      );
      env.writeSkill(
        'plot-helper',
        '---\nname: plot-helper\ndescription: data visualization charts\n---\n# p\n'
      );
      const store = makeStore(env);
      store.getState();
      const res = store.autoClassifyUngrouped({});
      assert.equal(res.ok, true);
      assert.equal(res.classifiedCount, 2);
      assert.equal(res.skippedCount, 2); // custom-new-skill + broken-skill
      const st = res.state;
      assert.ok(st.globalGroups.find((g) => g.id === 'quant-research').skills.includes('quant-strategy-extra'));
      assert.ok(st.globalGroups.find((g) => g.id === 'plotting').skills.includes('plot-helper'));
      assert.equal(st.globalGroups.find((g) => g.id === 'general').skills.includes('custom-new-skill'), false);
    } finally {
      env.cleanup();
    }
  });

  it('previewSkill supports up to 65536 chars with default 48000', () => {
    const env = makeTempEnv();
    try {
      env.writeSkill('big-skill', '---\nname: big-skill\ndescription: big\n---\n' + 'a'.repeat(70000));
      const store = makeStore(env);
      const def = store.previewSkill({ name: 'big-skill' });
      assert.equal(def.ok, true);
      assert.equal(def.exists, true);
      assert.equal(def.truncated, true);
      assert.equal(def.content.length, 48000);
      assert.match(def.content, /内容过长已截断/);

      const max = store.previewSkill({ name: 'big-skill', maxChars: 100000 });
      assert.equal(max.truncated, true);
      assert.equal(max.content.length, 65536);

      const small = store.previewSkill({ name: 'big-skill', maxChars: 1000 });
      assert.equal(small.content.length, 1000);

      const tiny = store.previewSkill({ name: 'big-skill', maxChars: 5 });
      assert.equal(tiny.content.length, 5);

      const missing = store.previewSkill({ name: 'not-there' });
      assert.equal(missing.exists, false);
      assert.equal(missing.content, '');
      assert.equal(missing.truncated, false);
      expectStoreError(() => store.previewSkill({ name: '../escape' }), 'VALIDATION');
    } finally {
      env.cleanup();
    }
  });
});

describe('MCP stdio server', () => {
  it('runs handshake, metadata visibility, UI resource, all new/legacy tools and structured errors', async () => {
    const env = makeTempEnv();
    const child = spawn(process.execPath, [serverPath, `--data-dir=${env.dataDir}`], {
      env: {
        ...process.env,
        SKILL_MANAGER_HOME_DIR: env.homeDir,
        SKILL_MANAGER_SOURCE_DIR: env.sourceSkillsDir,
        SKILL_MANAGER_GEMINI_CONFIG_DIR: env.geminiConfigDir,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const rl = readline.createInterface({ input: child.stdout });
    const pending = new Map();
    let stderrBuf = '';
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
    });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });

    let nextId = 1;
    const sendReq = (method, params) =>
      new Promise((resolve, reject) => {
        const id = nextId;
        nextId += 1;
        const timer = setTimeout(
          () => reject(new Error(`Timeout waiting for ${method}. stderr=${stderrBuf}`)),
          10000
        );
        pending.set(id, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    const callTool = (name, args = {}) => sendReq('tools/call', { name, arguments: args });

    try {
      const initRes = await sendReq('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      });
      assert.ok(initRes.capabilities?.tools);
      assert.ok(initRes.capabilities?.resources);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n');

      const toolsRes = await sendReq('tools/list', {});
      const tools = toolsRes.tools || [];
      const opener = tools.find((t) => t.name === 'skill_manager_panel');
      assert.ok(opener, 'skill_manager_panel should be listed');
      assert.equal(opener._meta?.ui?.resourceUri, 'ui://skill-manager/app.html');
      const entrypoints = opener._meta?.['com.google.antigravity/ui']?.entrypoints || [];
      assert.ok(entrypoints.some((e) => e.type === 'global'));
      assert.ok(entrypoints.some((e) => e.type === 'aux_pane'));

      const appTools = tools.filter((t) => t.name.startsWith('sm_'));
      const expectedNames = [
        'sm_get_state',
        'sm_apply_ops',
        'sm_undo',
        'sm_auto_classify_ungrouped',
        'sm_cleanup_legacy_skills',
        'sm_restore_legacy_trash',
        'sm_preview_compiled_config',
        'sm_preview_skill',
        'sm_create_group',
        'sm_update_group',
        'sm_delete_group',
        'sm_toggle_global_group',
        'sm_add_project',
        'sm_remove_project',
        'sm_toggle_project_group',
        'sm_set_project_git_exclude',
      ];
      assert.equal(appTools.length, expectedNames.length);
      for (const name of expectedNames) {
        assert.ok(appTools.some((t) => t.name === name), `missing tool ${name}`);
      }
      for (const tool of appTools) {
        if (tool.name === 'sm_cleanup_legacy_skills' || tool.name === 'sm_restore_legacy_trash') {
          assert.deepEqual(
            tool._meta?.ui?.visibility,
            ['app'],
            `${tool.name} must be UI-only via visibility: ['app']`
          );
        } else {
          assert.deepEqual(
            tool._meta?.ui?.visibility,
            ['app', 'model'],
            `Tool ${tool.name} must be visible to both app and model`
          );
        }
      }

      const resRead = await sendReq('resources/read', { uri: 'ui://skill-manager/app.html' });
      assert.equal(resRead.contents[0].mimeType, 'text/html;profile=mcp-app');
      assert.match(resRead.contents[0].text, /<!doctype html>/i);

      const stateCall = await callTool('sm_get_state', {});
      assert.equal(stateCall.isError, undefined);
      const st = stateCall.structuredContent;
      assert.equal(st.ok, true);
      assert.equal(st.revision, 1);
      assert.equal(st.mode, 'ready');
      assert.equal(st.recovery, null);
      assert.equal(st.tokenBudget, 10000);
      assert.equal(st.sourceStatus.totalSkills, 7);
      assert.equal(typeof st.sourceStatus.externalGlobalInherits, 'number');
      assert.ok(st.paths.trashDir);
      assert.ok(Array.isArray(st.trashItems));
      assert.ok(st.skills.some((s) => s.name === 'akquant'));
      const modelSummary = JSON.parse(stateCall.content[0].text);
      assert.ok(Array.isArray(modelSummary.globalGroups));
      assert.equal(modelSummary.sourceStatus.totalSkills, 7);
      assert.ok(modelSummary.availableSkillNames.includes('akquant'));
      assert.equal(modelSummary.globalGroups[0].skills, undefined);

      const call1 = await callTool('sm_apply_ops', {
        requestId: 'mcp-1',
        expectedRevision: 1,
        label: 'mcp add',
        ops: [{ op: 'member.set', scope: 'global', groupId: 'general', skill: 'custom-new-skill', present: true }],
      });
      assert.equal(call1.isError, undefined);
      assert.equal(call1.structuredContent.ok, true);
      assert.equal(call1.structuredContent.revision, 2);
      assert.deepEqual(call1.structuredContent.effects.added, ['custom-new-skill']);
      assert.ok(call1.structuredContent.undo.token);
      const undoToken = call1.structuredContent.undo.token;
      const call1Summary = JSON.parse(call1.content[0].text);
      assert.equal(call1Summary.revision, 2);
      assert.equal(call1Summary.state.globalGroups[0].skills, undefined);

      // Business error: CAS conflict -> isError true + structuredContent.error
      const conflict = await callTool('sm_apply_ops', {
        expectedRevision: 1,
        ops: [{ op: 'globalGroup.toggle', groupId: 'academic', enabled: true }],
      });
      assert.equal(conflict.isError, true);
      assert.equal(conflict.structuredContent.ok, false);
      assert.equal(conflict.structuredContent.error.code, 'REVISION_CONFLICT');
      assert.equal(conflict.structuredContent.error.currentRevision, 2);
      assert.equal(conflict.content[0].text, conflict.structuredContent.error.message);

      // Business error: validation
      const invalid = await callTool('sm_apply_ops', {
        expectedRevision: 2,
        ops: [{ op: 'group.create', scope: 'global', name: 'Bad', color: 'red' }],
      });
      assert.equal(invalid.isError, true);
      assert.equal(invalid.structuredContent.error.code, 'VALIDATION');
      assert.equal(invalid.content[0].text, invalid.structuredContent.error.message);

      const undoCall = await callTool('sm_undo', { token: undoToken, expectedRevision: 2 });
      assert.equal(undoCall.isError, undefined);
      assert.equal(undoCall.structuredContent.ok, true);
      assert.equal(undoCall.structuredContent.revision, 3);
      assert.equal(undoCall.structuredContent.restoredLabel, 'mcp add');
      assert.equal(undoCall.structuredContent.undo, null);
      assert.equal(
        undoCall.structuredContent.state.globalGroups
          .find((g) => g.id === 'general')
          .skills.includes('custom-new-skill'),
        false
      );

      const previewCfg = await callTool('sm_preview_compiled_config', { scope: 'global' });
      assert.equal(previewCfg.isError, undefined);
      assert.equal(previewCfg.structuredContent.ok, true);
      assert.ok(previewCfg.structuredContent.targetPath.endsWith('skills.json'));
      assert.ok(previewCfg.structuredContent.plannedJson.inherits.length >= 1);
      assert.equal(previewCfg.structuredContent.externalInheritsCount, 0);

      const autoDry = await callTool('sm_auto_classify_ungrouped', { dryRun: true });
      assert.equal(autoDry.isError, undefined);
      assert.equal(autoDry.structuredContent.dryRun, true);
      assert.ok(Array.isArray(autoDry.structuredContent.suggestions));
      assert.ok(Array.isArray(autoDry.structuredContent.skippedInvalid));

      // Large preview skill: structuredContent up to 65536, model text <= 4096.
      env.writeSkill('big-skill', '---\nname: big-skill\ndescription: big\n---\n' + 'b'.repeat(70000));
      const previewBig = await callTool('sm_preview_skill', { name: 'big-skill', maxChars: 65536 });
      assert.equal(previewBig.isError, undefined);
      assert.equal(previewBig.structuredContent.ok, true);
      assert.equal(previewBig.structuredContent.truncated, true);
      assert.equal(previewBig.structuredContent.content.length, 65536);
      assert.ok(previewBig.content[0].text.length <= 4096);
      assert.match(previewBig.content[0].text, /^Path: /);

      // Legacy cleanup + restore trash (app-only tools are still callable through stdio).
      fs.mkdirSync(path.join(env.legacySkillsDir, 'pdf'), { recursive: true });
      fs.mkdirSync(path.join(env.legacySkillsDir, 'my-local'), { recursive: true });
      fs.writeFileSync(path.join(env.legacySkillsDir, 'my-local', 'SKILL.md'), 'local', 'utf8');
      const cleanupCall = await callTool('sm_cleanup_legacy_skills', { names: ['pdf', 'my-local'] });
      assert.equal(cleanupCall.isError, undefined);
      assert.equal(cleanupCall.structuredContent.ok, true);
      assert.deepEqual(cleanupCall.structuredContent.removed, ['pdf']);
      assert.equal(cleanupCall.structuredContent.trashed.length, 1);
      const trashId = cleanupCall.structuredContent.trashed[0].trashId;

      const restoreCall = await callTool('sm_restore_legacy_trash', { id: trashId });
      assert.equal(restoreCall.isError, undefined);
      assert.equal(restoreCall.structuredContent.ok, true);
      assert.equal(restoreCall.structuredContent.restoredName, 'my-local');
      assert.ok(
        restoreCall.structuredContent.state.legacySkills.some((l) => l.name === 'my-local' && l.kind === 'local-only')
      );
      const restoreMissing = await callTool('sm_restore_legacy_trash', { id: trashId });
      assert.equal(restoreMissing.isError, true);
      assert.equal(restoreMissing.structuredContent.ok, false);
      assert.equal(restoreMissing.structuredContent.error.code, 'NOT_FOUND');

      // Compatible legacy tool still works and returns ok/revision/state.
      const legacyCreate = await callTool('sm_create_group', {
        scope: 'global',
        name: 'ViaLegacy',
        skills: ['tidy'],
      });
      assert.equal(legacyCreate.isError, undefined);
      assert.equal(legacyCreate.structuredContent.ok, true);
      assert.ok(legacyCreate.structuredContent.revision >= 4);
      assert.ok(legacyCreate.structuredContent.state.globalGroups.some((g) => g.name === 'ViaLegacy'));

      const missingProjectErr = await callTool('sm_set_project_git_exclude', {
        projectPath: path.join(env.root, 'nope'),
        gitExclude: true,
      });
      assert.equal(missingProjectErr.isError, true);
      assert.equal(missingProjectErr.structuredContent.ok, false);
      assert.equal(missingProjectErr.structuredContent.error.code, 'PROJECT_MISSING');
    } finally {
      rl.close();
      child.kill();
      env.cleanup();
    }
  });
});
