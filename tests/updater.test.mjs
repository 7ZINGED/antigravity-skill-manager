import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  RUNTIME_FILES,
  encodeReleaseBundle,
  readInstallManifest,
  writeInstallManifest,
} from '../src/store/install-manifest.mjs';
import { createPluginUpdater, detectInstallMode } from '../src/store/updater.mjs';
import { expectStoreError } from './helpers/store-test-env.mjs';

function makeRuntimeDir(root, version = '1.0.0', marker = 'v1') {
  const dir = fs.mkdtempSync(path.join(root, `rt-${version}-`));
  for (const rel of RUNTIME_FILES) {
    const abs = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (rel === 'package.json') {
      fs.writeFileSync(abs, JSON.stringify({ name: 'skill-manager', version }), 'utf8');
    } else if (rel === 'plugin.json') {
      fs.writeFileSync(abs, JSON.stringify({ name: 'skill-manager', version }), 'utf8');
    } else {
      fs.writeFileSync(abs, `// ${rel} ${marker}\n`, 'utf8');
    }
  }
  return dir;
}

function makeResponse(body, { status = 200, headers = {} } = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[String(k).toLowerCase()] ?? null },
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
}

describe('release plugin updater', () => {
  it('blocks symlink/junction and git-checkout directories from auto-overwrite', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-upd-mode-'));
    try {
      const target = makeRuntimeDir(root, '1.0.0');
      const linkPath = path.join(root, 'linked-plugin');
      fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');

      const linkMode = detectInstallMode(linkPath);
      assert.equal(linkMode.mode, 'symlink');
      assert.equal(linkMode.supported, false);

      const linkUpdater = createPluginUpdater({ pluginDir: linkPath, fetchImpl: async () => { throw new Error('must not fetch'); } });
      const linkCheck = await linkUpdater.checkUpdate();
      assert.equal(linkCheck.supported, false);
      assert.equal(linkCheck.installMode, 'symlink');
      await assert.rejects(() => linkUpdater.applyUpdate(), (err) => err.code === 'VALIDATION');

      fs.mkdirSync(path.join(target, '.git'));
      const gitCheck = await createPluginUpdater({ pluginDir: target, fetchImpl: async () => { throw new Error('must not fetch'); } }).checkUpdate();
      assert.equal(gitCheck.supported, false);
      assert.equal(gitCheck.installMode, 'git-checkout');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('handles 404 (no release yet), up-to-date, SHA-256 mismatch, and untrusted hosts', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-upd-checks-'));
    try {
      const installed = makeRuntimeDir(root, '1.2.0', 'old');
      const releaseDir = makeRuntimeDir(root, '1.3.0', 'new');
      const bundle = encodeReleaseBundle({ version: '1.3.0', rootDir: releaseDir });
      const bundleName = 'skill-manager-v1.3.0.bundle.json.gz';

      const notFoundUpdater = createPluginUpdater({
        pluginDir: installed,
        fetchImpl: async () => makeResponse('Not Found', { status: 404 }),
      });
      const nf = await notFoundUpdater.checkUpdate();
      assert.equal(nf.ok, true);
      assert.equal(nf.noReleaseYet, true);
      assert.equal(nf.hasUpdate, false);

      const upToDateUpdater = createPluginUpdater({
        pluginDir: installed,
        fetchImpl: async () =>
          makeResponse({ tag_name: 'v1.2.0', assets: [] }),
      });
      const utd = await upToDateUpdater.checkUpdate();
      assert.equal(utd.hasUpdate, false);
      const utdApply = await upToDateUpdater.applyUpdate();
      assert.equal(utdApply.updated, false);

      const badHostUpdater = createPluginUpdater({
        pluginDir: installed,
        releaseApiUrl: 'https://evil.example.com/release',
        fetchImpl: async () => makeResponse({}),
      });
      await assert.rejects(() => badHostUpdater.checkUpdate(), (err) => err.code === 'VALIDATION');

      const badShaUpdater = createPluginUpdater({
        pluginDir: installed,
        fetchImpl: async (url) => {
          if (url.includes('/releases/latest')) {
            return makeResponse({
              tag_name: 'v1.3.0',
              assets: [
                { name: bundleName, browser_download_url: `https://github.com/7ZINGED/antigravity-skill-manager/releases/download/v1.3.0/${bundleName}` },
                { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/7ZINGED/antigravity-skill-manager/releases/download/v1.3.0/SHA256SUMS.txt' },
              ],
            });
          }
          if (url.endsWith('SHA256SUMS.txt')) {
            return makeResponse(`${'0'.repeat(64)}  ${bundleName}\n`);
          }
          return makeResponse(bundle.gzBuffer);
        },
      });
      await assert.rejects(() => badShaUpdater.applyUpdate(), (err) => err.code === 'VALIDATION' && /SHA-256/.test(err.message));
      assert.match(fs.readFileSync(path.join(installed, 'dist/app.html'), 'utf8'), /old/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rolls back cleanly on mid-swap failure and updates managed copy preserving sourceRoot on success', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-upd-apply-'));
    try {
      const installed = makeRuntimeDir(root, '1.0.0', 'v1');
      writeInstallManifest(installed, {
        schemaVersion: 1,
        id: 'skill-manager',
        version: '1.0.0',
        mode: 'copy',
        sourceRoot: '/dev/source-repo',
        installedAt: '2027-01-01T00:00:00.000Z',
        files: [],
      });
      const releaseDir = makeRuntimeDir(root, '1.1.0', 'v2');
      const bundle = encodeReleaseBundle({ version: '1.1.0', rootDir: releaseDir });
      const bundleName = 'skill-manager-v1.1.0.bundle.json.gz';
      const fetchMock = async (url) => {
        if (url.includes('/releases/latest')) {
          return makeResponse({
            tag_name: 'v1.1.0',
            html_url: 'https://github.com/7ZINGED/antigravity-skill-manager/releases/tag/v1.1.0',
            published_at: '2027-01-02T00:00:00.000Z',
            body: 'Release notes for 1.1.0',
            assets: [
              { name: bundleName, browser_download_url: `https://release-assets.githubusercontent.com/dl/${bundleName}` },
              { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/dl/SHA256SUMS.txt' },
            ],
          });
        }
        if (url.endsWith('SHA256SUMS.txt')) {
          return makeResponse(`${bundle.sha256}  ${bundleName}\n`);
        }
        return makeResponse(bundle.gzBuffer);
      };

      const failUpdater = createPluginUpdater({
        pluginDir: installed,
        fetchImpl: fetchMock,
        beforeSwapFileHook: (rel) => {
          if (rel === 'dist/server.mjs') throw new Error('simulated disk error');
        },
      });
      await assert.rejects(() => failUpdater.applyUpdate(), (err) => err.code === 'WRITE_FAILED' && /已回滚/.test(err.message));
      assert.match(fs.readFileSync(path.join(installed, 'dist/app.html'), 'utf8'), /v1/);
      assert.equal(JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).version, '1.0.0');

      const okUpdater = createPluginUpdater({ pluginDir: installed, fetchImpl: fetchMock });
      const checked = await okUpdater.checkUpdate();
      assert.equal(checked.hasUpdate, true);
      assert.equal(checked.canApply, true);
      assert.equal(checked.remoteVersion, '1.1.0');
      assert.equal(checked.releaseNotes, 'Release notes for 1.1.0');

      const applied = await okUpdater.applyUpdate();
      assert.equal(applied.updated, true);
      assert.equal(applied.needsRestart, true);
      assert.equal(applied.previousVersion, '1.0.0');
      assert.equal(applied.currentVersion, '1.1.0');
      assert.match(fs.readFileSync(path.join(installed, 'dist/app.html'), 'utf8'), /v2/);
      assert.equal(JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).version, '1.1.0');

      const manifest = readInstallManifest(installed);
      assert.equal(manifest.version, '1.1.0');
      assert.equal(manifest.sourceRoot, '/dev/source-repo');
      assert.equal(manifest.files.length, RUNTIME_FILES.length);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
