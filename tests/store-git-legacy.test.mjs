import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { isGitExcluded, syncGitExclude } from '../src/store.mjs';
import {
  expectStoreError,
  findLegacyMarkers,
  makeStore,
  makeTempEnv,
  readJson,
  writeJson,
} from './helpers/store-test-env.mjs';

describe('git exclude and legacy cleanup', () => {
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
});
