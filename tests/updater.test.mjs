import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createPluginUpdater } from '../src/store/updater.mjs';
import { expectStoreError } from './helpers/store-test-env.mjs';

function git(cwd, args) {
  return execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function makeGitFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-updater-'));
  const bareDir = path.join(root, 'remote.git');
  const seedDir = path.join(root, 'seed');
  const cloneDir = path.join(root, 'plugin');

  fs.mkdirSync(bareDir, { recursive: true });
  git(bareDir, ['init', '--bare', '--initial-branch=main']);

  fs.mkdirSync(seedDir, { recursive: true });
  git(seedDir, ['init', '-b', 'main']);
  fs.writeFileSync(path.join(seedDir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0' }), 'utf8');
  fs.writeFileSync(path.join(seedDir, 'index.mjs'), 'export const v = 1;\n', 'utf8');
  git(seedDir, ['add', '.']);
  git(seedDir, ['commit', '-m', 'chore: initial']);
  git(seedDir, ['remote', 'add', 'origin', bareDir]);
  git(seedDir, ['push', '-u', 'origin', 'main']);

  git(root, ['clone', bareDir, cloneDir]);

  return {
    root,
    bareDir,
    seedDir,
    cloneDir,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

describe('plugin updater', () => {
  it('reports unsupported for non-git directories', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-updater-nogit-'));
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1.2.3' }), 'utf8');
      const updater = createPluginUpdater({ pluginDir: dir });
      const info = updater.checkUpdate();
      assert.equal(info.ok, true);
      assert.equal(info.supported, false);
      assert.equal(info.currentVersion, '1.2.3');
      expectStoreError(() => updater.applyUpdate(), 'VALIDATION');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects remote update, blocks dirty tree, fast-forwards clean tree, and supports forceReset on divergence', () => {
    const fx = makeGitFixture();
    try {
      const updater = createPluginUpdater({ pluginDir: fx.cloneDir });
      const upToDate = updater.checkUpdate();
      assert.equal(upToDate.supported, true);
      assert.equal(upToDate.hasUpdate, false);
      assert.equal(upToDate.behindCount, 0);
      assert.equal(upToDate.aheadCount, 0);

      // Push a new version commit to remote.
      fs.writeFileSync(path.join(fx.seedDir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.1.0' }), 'utf8');
      fs.writeFileSync(path.join(fx.seedDir, 'index.mjs'), 'export const v = 2;\n', 'utf8');
      git(fx.seedDir, ['add', '.']);
      git(fx.seedDir, ['commit', '-m', 'feat: bump to 1.1.0']);
      git(fx.seedDir, ['push', 'origin', 'main']);

      const available = updater.checkUpdate();
      assert.equal(available.hasUpdate, true);
      assert.equal(available.behindCount, 1);
      assert.equal(available.currentVersion, '1.0.0');
      assert.equal(available.remoteVersion, '1.1.0');
      assert.equal(available.canFastForward, true);
      assert.equal(available.recentCommits.length, 1);
      assert.match(available.recentCommits[0].subject, /bump to 1\.1\.0/);

      // Dirty tree must block applyUpdate without touching local edit.
      const dirtyFile = path.join(fx.cloneDir, 'local-note.txt');
      fs.writeFileSync(dirtyFile, 'keep me', 'utf8');
      expectStoreError(() => updater.applyUpdate(), 'VALIDATION');
      assert.equal(fs.readFileSync(dirtyFile, 'utf8'), 'keep me');
      fs.unlinkSync(dirtyFile);

      // Clean tree fast-forwards cleanly.
      const applied = updater.applyUpdate();
      assert.equal(applied.updated, true);
      assert.equal(applied.needsRestart, true);
      assert.equal(applied.method, 'ff-only');
      assert.equal(applied.currentVersion, '1.1.0');
      assert.equal(applied.hasUpdate, false);

      // Create diverged history: local commit + new remote commit.
      fs.writeFileSync(path.join(fx.cloneDir, 'local.txt'), 'local commit', 'utf8');
      git(fx.cloneDir, ['add', 'local.txt']);
      git(fx.cloneDir, ['commit', '-m', 'local: diverge']);

      fs.writeFileSync(path.join(fx.seedDir, 'package.json'), JSON.stringify({ name: 'demo', version: '1.2.0' }), 'utf8');
      git(fx.seedDir, ['add', 'package.json']);
      git(fx.seedDir, ['commit', '-m', 'feat: bump to 1.2.0']);
      git(fx.seedDir, ['push', 'origin', 'main']);

      const diverged = updater.checkUpdate();
      assert.equal(diverged.diverged, true);
      assert.equal(diverged.canFastForward, false);
      expectStoreError(() => updater.applyUpdate({ forceReset: false }), 'VALIDATION');

      const resetRes = updater.applyUpdate({ forceReset: true });
      assert.equal(resetRes.updated, true);
      assert.equal(resetRes.method, 'reset');
      assert.equal(resetRes.currentVersion, '1.2.0');
      assert.equal(resetRes.aheadCount, 0);
      assert.equal(resetRes.behindCount, 0);
    } finally {
      fx.cleanup();
    }
  });
});
