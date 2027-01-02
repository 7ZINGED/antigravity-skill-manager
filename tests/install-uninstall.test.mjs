import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildRelease } from '../scripts/build-release.mjs';
import { installPlugin } from '../scripts/install.mjs';
import {
  RUNTIME_FILES,
  parseSha256Sums,
  readInstallManifest,
  verifyAndDecodeReleaseBundle,
} from '../src/store/install-manifest.mjs';
import { runUninstallCli } from '../src/uninstall-cli.mjs';
import { isGitExcluded } from '../src/store.mjs';
import { makeStore, makeTempEnv, readJson, writeJson } from './helpers/store-test-env.mjs';

const REPO_ROOT = path.resolve('.');

describe('install, managed rollback, uninstall, and release packaging', () => {
  it('installs runtime copy with manifest, supports --link, and refuses overwriting foreign plugins', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-inst-home-'));
    const foreignHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-inst-foreign-'));
    try {
      const copyRes = installPlugin({ sourceDir: REPO_ROOT, homeDir: tmpHome, link: false });
      assert.equal(copyRes.ok, true);
      assert.equal(copyRes.mode, 'copy');
      assert.equal(fs.existsSync(path.join(copyRes.installedDir, '.git')), false);
      for (const rel of RUNTIME_FILES) {
        assert.equal(fs.existsSync(path.join(copyRes.installedDir, ...rel.split('/'))), true, `missing ${rel}`);
      }
      const manifest = readInstallManifest(copyRes.installedDir);
      assert.equal(manifest.id, 'skill-manager');
      assert.equal(manifest.files.length, RUNTIME_FILES.length);

      // Re-installing over managed copy succeeds cleanly.
      const upgradeRes = installPlugin({ sourceDir: REPO_ROOT, homeDir: tmpHome, link: false });
      assert.equal(upgradeRes.ok, true);

      // --link creates symlink/junction pointing to source repo.
      const linkRes = installPlugin({ sourceDir: REPO_ROOT, homeDir: tmpHome, link: true });
      assert.equal(linkRes.mode, 'link');
      assert.equal(fs.lstatSync(linkRes.installedDir).isSymbolicLink(), true);

      // Uninstall on --link removes ONLY the link and keeps source repo untouched.
      const unlinked = runUninstallCli(['--home', tmpHome]);
      assert.equal(unlinked.pluginRemoval, 'unlinked');
      assert.equal(fs.existsSync(linkRes.installedDir), false);
      assert.equal(fs.existsSync(path.join(REPO_ROOT, 'package.json')), true);

      // Foreign plugin dir must never be overwritten.
      const foreignDir = path.join(foreignHome, '.gemini', 'config', 'plugins', 'skill-manager');
      fs.mkdirSync(foreignDir, { recursive: true });
      fs.writeFileSync(path.join(foreignDir, 'plugin.json'), JSON.stringify({ name: 'other-plugin' }), 'utf8');
      assert.throws(() => installPlugin({ sourceDir: REPO_ROOT, homeDir: foreignHome }), /不是 skill-manager/);
      assert.equal(fs.existsSync(path.join(foreignDir, 'plugin.json')), true);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
      fs.rmSync(foreignHome, { recursive: true, force: true });
    }
  });

  it('previews and executes lossless managed rollback preserving user layers, external entries, .gitignore, and source dir', () => {
    const env = makeTempEnv();
    try {
      const repo = path.join(env.root, 'demo-repo');
      fs.mkdirSync(path.join(repo, '.git', 'info'), { recursive: true });
      fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n', 'utf8');
      fs.writeFileSync(path.join(repo, '.git', 'info', 'exclude'), '# user rule\n*.local\n', 'utf8');
      writeJson(path.join(env.projectsIndexDir, 'demo.json'), {
        name: 'DemoRepo',
        projectResources: { resources: [{ folderUri: pathToFileURL(repo).href }] },
      });

      const store = makeStore(env);
      const layersDir = path.join(env.geminiConfigDir, 'skill-layers');
      const globalSkillsJsonPath = path.join(env.geminiConfigDir, 'skills.json');
      // Add external user layer + external global inherit.
      fs.mkdirSync(layersDir, { recursive: true });
      writeJson(path.join(layersDir, 'team.json'), { entries: [{ path: '~/team-skills' }] });
      writeJson(globalSkillsJsonPath, { inherits: [{ path: '~/.gemini/config/skill-layers/team.json' }] });

      store.getState();
      // Enable project overlay + external entry.
      fs.mkdirSync(path.join(repo, '.agents'), { recursive: true });
      writeJson(path.join(repo, '.agents', 'skills.json'), {
        entries: [{ path: './custom-user-skills' }],
      });
      store.applyOps({
        ops: [{ op: 'projectGroup.toggle', projectPath: repo, kind: 'global', groupId: 'academic', enabled: true }],
      });

      assert.equal(fs.existsSync(path.join(repo, '.agents', '.sm-skills')), true);
      assert.equal(isGitExcluded(repo), true);

      const sourceBefore = fs.readdirSync(env.sourceSkillsDir).sort();
      const dry = store.rollbackManagedFiles({ dryRun: true });
      assert.equal(dry.dryRun, true);
      assert.equal(dry.hasChanges, true);
      assert.equal(dry.totals.projectsAffected, 1);
      assert.equal(dry.totals.gitExcludeBlocks, 1);
      assert.ok(dry.totals.managedSkillCopies > 0);
      assert.ok(dry.totals.managedLayerFiles > 0);
      // Dry-run must not mutate disk.
      assert.equal(fs.existsSync(path.join(repo, '.agents', '.sm-skills')), true);
      assert.equal(isGitExcluded(repo), true);

      const exec = store.rollbackManagedFiles({ dryRun: false });
      assert.equal(exec.dryRun, false);
      assert.equal(exec.summary.projectsCleaned, 1);
      assert.equal(exec.summary.gitExcludeBlocksRemoved, 1);
      assert.equal(exec.summary.globalSkillsJsonAction, 'updated');
      assert.equal(fs.existsSync(path.join(repo, '.agents', '.sm-skills')), false);
      assert.equal(isGitExcluded(repo), false);

      // User data strictly preserved!
      assert.deepEqual(fs.readdirSync(env.sourceSkillsDir).sort(), sourceBefore);
      assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), 'node_modules/\n');
      const excludeAfter = fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8');
      assert.match(excludeAfter, /\*\.local/);
      assert.equal(excludeAfter.includes('skill-manager'), false);
      assert.equal(fs.existsSync(path.join(layersDir, 'team.json')), true);
      const globalAfter = readJson(globalSkillsJsonPath);
      assert.deepEqual(globalAfter.inherits, [{ path: '~/.gemini/config/skill-layers/team.json' }]);
      const projAfter = readJson(path.join(repo, '.agents', 'skills.json'));
      assert.deepEqual(projAfter.entries, [{ path: './custom-user-skills' }]);

      // Second dry-run finds zero remaining managed files.
      const cleanDry = store.rollbackManagedFiles({ dryRun: true });
      assert.equal(cleanDry.hasChanges, false);
    } finally {
      env.cleanup();
    }
  });

  it('uninstall CLI deletes plugin copy and data dir, or preserves data dir with --keep-data', () => {
    const env = makeTempEnv();
    try {
      const repo = path.join(env.root, 'proj-a');
      fs.mkdirSync(path.join(repo, '.git', 'info'), { recursive: true });
      writeJson(path.join(env.projectsIndexDir, 'a.json'), {
        name: 'ProjA',
        projectResources: { resources: [{ folderUri: pathToFileURL(repo).href }] },
      });

      const store = makeStore(env);
      store.getState();
      store.applyOps({
        ops: [{ op: 'projectGroup.toggle', projectPath: repo, kind: 'global', groupId: 'academic', enabled: true }],
      });
      const inst = installPlugin({ sourceDir: REPO_ROOT, homeDir: env.homeDir, link: false });
      assert.equal(fs.existsSync(inst.installedDir), true);
      assert.equal(fs.existsSync(env.dataDir), true);

      const keepRes = runUninstallCli(['--home', env.homeDir, '--data-dir', env.dataDir, '--keep-data']);
      assert.equal(keepRes.pluginRemoval, 'removed');
      assert.equal(fs.existsSync(inst.installedDir), false);
      assert.equal(fs.existsSync(path.join(repo, '.agents', '.sm-skills')), false);
      assert.equal(fs.existsSync(env.dataDir), true);

      // Re-install and remove including data dir.
      installPlugin({ sourceDir: REPO_ROOT, homeDir: env.homeDir, link: false });
      const purgeRes = runUninstallCli(['--home', env.homeDir, '--data-dir', env.dataDir]);
      assert.equal(purgeRes.pluginRemoval, 'removed');
      assert.equal(fs.existsSync(env.dataDir), false);
    } finally {
      env.cleanup();
    }
  });

  it('builds verifiable release bundle, zip, and SHA256SUMS.txt', () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-rel-out-'));
    try {
      const rel = buildRelease({ srcRoot: REPO_ROOT, outDir });
      assert.equal(fs.existsSync(rel.bundlePath), true);
      assert.equal(fs.existsSync(rel.zipPath), true);
      assert.equal(fs.existsSync(rel.sumsPath), true);

      const sums = parseSha256Sums(fs.readFileSync(rel.sumsPath, 'utf8'));
      assert.equal(sums.get(rel.bundleName), rel.bundleSha256);
      assert.equal(sums.get(rel.zipName), rel.zipSha256);

      const decoded = verifyAndDecodeReleaseBundle(fs.readFileSync(rel.bundlePath), {
        expectedSha256: sums.get(rel.bundleName),
        expectedVersion: rel.version,
      });
      assert.equal(decoded.version, rel.version);
      assert.equal(decoded.files.length, RUNTIME_FILES.length);
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });
});
