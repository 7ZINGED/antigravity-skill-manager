import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { StoreError, removePathSafely } from './fs-utils.mjs';
import {
  PLUGIN_DIR_NAME,
  REPO_NAME,
  REPO_OWNER,
  RUNTIME_FILES,
  compareSemver,
  parseSemver,
  parseSha256Sums,
  readInstallManifest,
  readPackageVersion,
  verifyAndDecodeReleaseBundle,
  writeInstallManifest,
} from './install-manifest.mjs';

const DEFAULT_RELEASE_API = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const MAX_CHECKSUM_BYTES = 16 * 1024;
const MAX_BUNDLE_DOWNLOAD_BYTES = 5 * 1024 * 1024;
const MAX_RELEASE_NOTES_CHARS = 1500;
const ALLOWED_HTTPS_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'codeload.github.com',
]);

function assertSafeDownloadUrl(rawUrl, allowLocalUrl = false) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw new StoreError('VALIDATION', `无效的下载地址: ${String(rawUrl)}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (allowLocalUrl && parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) {
    return parsed.href;
  }
  if (parsed.protocol !== 'https:' || !ALLOWED_HTTPS_HOSTS.has(host)) {
    throw new StoreError('VALIDATION', `拒绝访问非受信任的更新地址: ${parsed.origin}`);
  }
  return parsed.href;
}

export function detectInstallMode(pluginDir) {
  try {
    if (fs.lstatSync(pluginDir).isSymbolicLink()) {
      return {
        mode: 'symlink',
        supported: false,
        manifest: null,
        reason: '当前插件目录为开发符号链接/目录联接，请在源码仓库更新构建后刷新，不执行自动覆写。',
      };
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      return {
        mode: 'unknown',
        supported: false,
        manifest: null,
        reason: `无法检查插件目录状态：${err?.message || err}`,
      };
    }
  }
  if (fs.existsSync(path.join(pluginDir, '.git'))) {
    return {
      mode: 'git-checkout',
      supported: false,
      manifest: null,
      reason: '当前插件目录为 Git 源码仓库。请运行 install.ps1 / install.sh 转为正式安装模式，或在源码仓库中手动 git pull 更新。',
    };
  }
  const manifest = readInstallManifest(pluginDir);
  if (manifest) {
    return { mode: 'managed-copy', supported: true, manifest, reason: '' };
  }
  return { mode: 'copy', supported: true, manifest: null, reason: '' };
}

async function readResponseBufferWithLimit(res, maxBytes) {
  const lenHeader = Number(res.headers?.get?.('content-length') || 0);
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
    throw new StoreError('VALIDATION', `下载文件超过安全上限（${maxBytes} B）`);
  }
  const ab = await res.arrayBuffer();
  const buf = Buffer.from(ab);
  if (buf.byteLength > maxBytes) {
    throw new StoreError('VALIDATION', `下载文件超过安全上限（${maxBytes} B）`);
  }
  return buf;
}

export function createPluginUpdater({
  pluginDir,
  fetchImpl = globalThis.fetch,
  releaseApiUrl = DEFAULT_RELEASE_API,
  allowLocalUrl = false,
  timeoutMs = 15000,
  beforeSwapFileHook = null,
}) {
  async function fetchChecked(url, { accept = '*/*', maxBytes = MAX_BUNDLE_DOWNLOAD_BYTES, currentVersion = '0.0.0' } = {}) {
    const safeUrl = assertSafeDownloadUrl(url, allowLocalUrl);
    if (typeof fetchImpl !== 'function') {
      throw new StoreError('NETWORK_ERROR', '当前运行环境缺少 fetch 支持，无法检查更新', { retryable: false });
    }
    let res;
    try {
      res = await fetchImpl(safeUrl, {
        method: 'GET',
        headers: {
          Accept: accept,
          'User-Agent': `antigravity-${PLUGIN_DIR_NAME}/${currentVersion}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new StoreError('NETWORK_ERROR', `网络请求失败：${err?.message || err}`, { retryable: true });
    }
    return { res, maxBytes };
  }

  async function inspectLatestRelease() {
    const currentVersion = readPackageVersion(pluginDir);
    const detected = detectInstallMode(pluginDir);
    const checkedAt = new Date().toISOString();
    if (!detected.supported) {
      return {
        ok: true,
        supported: false,
        installMode: detected.mode,
        pluginDir,
        currentVersion,
        remoteVersion: currentVersion,
        hasUpdate: false,
        canApply: false,
        reason: detected.reason,
        checkedAt,
      };
    }

    const { res } = await fetchChecked(releaseApiUrl, {
      accept: 'application/vnd.github+json',
      maxBytes: 1024 * 1024,
      currentVersion,
    });
    if (res.status === 404) {
      return {
        ok: true,
        supported: true,
        installMode: detected.mode,
        pluginDir,
        currentVersion,
        remoteVersion: currentVersion,
        hasUpdate: false,
        canApply: false,
        noReleaseYet: true,
        message: '远程仓库尚未发布正式 Release 版本。',
        checkedAt,
      };
    }
    if (!res.ok) {
      throw new StoreError('NETWORK_ERROR', `检查更新失败（HTTP ${res.status}）`, { retryable: res.status >= 500 || res.status === 429 });
    }
    let release;
    try {
      const buf = await readResponseBufferWithLimit(res, 1024 * 1024);
      release = JSON.parse(buf.toString('utf8'));
    } catch (err) {
      throw new StoreError('NETWORK_ERROR', `解析 Release 信息失败：${err?.message || err}`, { retryable: true });
    }

    const releaseTag = typeof release?.tag_name === 'string' ? release.tag_name.trim() : '';
    const parsedRemote = parseSemver(releaseTag);
    if (!parsedRemote) {
      throw new StoreError('VALIDATION', `远程 Release 标签不是有效的 SemVer 版本：${releaseTag || '空'}`);
    }
    const remoteVersion = parsedRemote.normalized;
    const assets = Array.isArray(release?.assets) ? release.assets : [];
    const bundleAsset = assets.find((a) => typeof a?.name === 'string' && a.name.endsWith('.bundle.json.gz')) || null;
    const checksumAsset = assets.find((a) => a?.name === 'SHA256SUMS.txt') || null;
    const cmp = compareSemver(remoteVersion, currentVersion);
    const hasUpdate = cmp !== null && cmp > 0;
    const rawBody = typeof release?.body === 'string' ? release.body.trim() : '';
    const releaseNotes = rawBody.length > MAX_RELEASE_NOTES_CHARS ? `${rawBody.slice(0, MAX_RELEASE_NOTES_CHARS)}\n…` : rawBody;

    return {
      ok: true,
      supported: true,
      installMode: detected.mode,
      pluginDir,
      currentVersion,
      remoteVersion,
      hasUpdate,
      canApply: hasUpdate && Boolean(bundleAsset?.browser_download_url && checksumAsset?.browser_download_url),
      releaseTag,
      releaseUrl: typeof release?.html_url === 'string' ? release.html_url : '',
      publishedAt: typeof release?.published_at === 'string' ? release.published_at : '',
      releaseNotes,
      bundleAssetName: bundleAsset?.name || '',
      checkedAt,
      _bundleUrl: bundleAsset?.browser_download_url || '',
      _checksumUrl: checksumAsset?.browser_download_url || '',
      _prevManifest: detected.manifest,
    };
  }

  function stripInternal(info) {
    const { _bundleUrl, _checksumUrl, _prevManifest, ...pub } = info;
    return pub;
  }

  async function checkUpdate() {
    return stripInternal(await inspectLatestRelease());
  }

  async function applyUpdate() {
    const info = await inspectLatestRelease();
    if (!info.supported) {
      throw new StoreError('VALIDATION', info.reason || '当前插件目录不支持自动更新', { retryable: false });
    }
    if (!info.hasUpdate) {
      return {
        ...stripInternal(info),
        updated: false,
        needsRestart: false,
        previousVersion: info.currentVersion,
        message: info.noReleaseYet ? info.message : '当前已是最新版本',
      };
    }
    if (!info.canApply || !info._bundleUrl || !info._checksumUrl) {
      throw new StoreError('VALIDATION', '远程 Release 缺少更新包（.bundle.json.gz）或 SHA256SUMS.txt 校验文件', {
        retryable: false,
      });
    }

    const { res: sumsRes } = await fetchChecked(info._checksumUrl, {
      maxBytes: MAX_CHECKSUM_BYTES,
      currentVersion: info.currentVersion,
    });
    if (!sumsRes.ok) {
      throw new StoreError('NETWORK_ERROR', `下载 SHA256SUMS.txt 失败（HTTP ${sumsRes.status}）`, { retryable: true });
    }
    const sumsBuf = await readResponseBufferWithLimit(sumsRes, MAX_CHECKSUM_BYTES);
    const sumsMap = parseSha256Sums(sumsBuf.toString('utf8'));
    const expectedSha256 = sumsMap.get(info.bundleAssetName);
    if (!expectedSha256) {
      throw new StoreError('VALIDATION', `SHA256SUMS.txt 中缺少 ${info.bundleAssetName} 的校验值`, {
        retryable: false,
      });
    }

    const { res: bundleRes } = await fetchChecked(info._bundleUrl, {
      maxBytes: MAX_BUNDLE_DOWNLOAD_BYTES,
      currentVersion: info.currentVersion,
    });
    if (!bundleRes.ok) {
      throw new StoreError('NETWORK_ERROR', `下载更新包失败（HTTP ${bundleRes.status}）`, { retryable: true });
    }
    const bundleBuf = await readResponseBufferWithLimit(bundleRes, MAX_BUNDLE_DOWNLOAD_BYTES);
    const decoded = verifyAndDecodeReleaseBundle(bundleBuf, {
      expectedSha256,
      expectedVersion: info.remoteVersion,
      allowedFiles: RUNTIME_FILES,
    });

    const nonce = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    const stageDir = path.join(pluginDir, `.sm-update-stage-${nonce}`);
    const backupDir = path.join(pluginDir, `.sm-update-backup-${nonce}`);
    const swapped = [];

    try {
      fs.mkdirSync(stageDir, { recursive: true });
      fs.mkdirSync(backupDir, { recursive: true });
      for (const file of decoded.files) {
        const destInStage = path.join(stageDir, ...file.path.split('/'));
        fs.mkdirSync(path.dirname(destInStage), { recursive: true });
        fs.writeFileSync(destInStage, file.buffer);
      }

      for (const file of decoded.files) {
        const targetAbs = path.join(pluginDir, ...file.path.split('/'));
        const backupAbs = path.join(backupDir, ...file.path.split('/'));
        const stageAbs = path.join(stageDir, ...file.path.split('/'));
        const existed = fs.existsSync(targetAbs);
        if (existed) {
          fs.mkdirSync(path.dirname(backupAbs), { recursive: true });
          fs.copyFileSync(targetAbs, backupAbs);
        }
        if (typeof beforeSwapFileHook === 'function') {
          beforeSwapFileHook(file.path, targetAbs);
        }
        fs.mkdirSync(path.dirname(targetAbs), { recursive: true });
        fs.renameSync(stageAbs, targetAbs);
        swapped.push({ rel: file.path, targetAbs, backupAbs, existed });
      }

      const nowIso = new Date().toISOString();
      const prevManifest = info._prevManifest || {};
      writeInstallManifest(pluginDir, {
        schemaVersion: 1,
        id: PLUGIN_DIR_NAME,
        version: decoded.version,
        mode: 'copy',
        sourceRoot: typeof prevManifest.sourceRoot === 'string' ? prevManifest.sourceRoot : null,
        installedAt: typeof prevManifest.installedAt === 'string' ? prevManifest.installedAt : nowIso,
        updatedAt: nowIso,
        files: decoded.files.map((f) => ({ path: f.path, sha256: f.sha256 })),
      });
    } catch (err) {
      for (let i = swapped.length - 1; i >= 0; i -= 1) {
        const item = swapped[i];
        try {
          if (item.existed && fs.existsSync(item.backupAbs)) {
            fs.copyFileSync(item.backupAbs, item.targetAbs);
          } else if (!item.existed && fs.existsSync(item.targetAbs)) {
            fs.unlinkSync(item.targetAbs);
          }
        } catch {
          // Best-effort rollback of prior files.
        }
      }
      removePathSafely(stageDir);
      removePathSafely(backupDir);
      if (err instanceof StoreError) {
        throw new StoreError(err.code, `${err.message}（已回滚旧版本文件）`, { retryable: err.retryable });
      }
      throw new StoreError('WRITE_FAILED', `应用更新失败，已回滚旧版本文件：${err?.message || err}`, {
        retryable: false,
      });
    }

    removePathSafely(stageDir);
    removePathSafely(backupDir);
    return {
      ...stripInternal(info),
      installMode: 'managed-copy',
      updated: true,
      needsRestart: true,
      previousVersion: info.currentVersion,
      currentVersion: decoded.version,
      remoteVersion: decoded.version,
      hasUpdate: false,
      canApply: false,
      message: `已更新至 v${decoded.version}`,
    };
  }

  return { checkUpdate, applyUpdate };
}
