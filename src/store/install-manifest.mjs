import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { StoreError, readJsonSafe, writeJsonAtomic } from './fs-utils.mjs';

export const PLUGIN_DIR_NAME = 'skill-manager';
export const INSTALL_MANIFEST_FILE = '.sm-install.json';
export const REPO_OWNER = '7ZINGED';
export const REPO_NAME = 'antigravity-skill-manager';
export const MAX_UNCOMPRESSED_BUNDLE_BYTES = 16 * 1024 * 1024;
export const RUNTIME_FILES = Object.freeze([
  'plugin.json',
  'mcp_config.json',
  'package.json',
  'assets/logo.svg',
  'dist/app.html',
  'dist/server.mjs',
  'dist/uninstall.mjs',
  'uninstall.ps1',
  'uninstall.sh',
]);

const SEMVER_RE = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256File(absPath) {
  return sha256Buffer(fs.readFileSync(absPath));
}

export function safeRelativePath(rawPath) {
  const norm = String(rawPath || '').replace(/\\/g, '/').trim();
  if (!norm || /[\x00-\x1f\x7f]/.test(norm)) {
    throw new StoreError('VALIDATION', `无效的相对路径: ${String(rawPath)}`);
  }
  if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) {
    throw new StoreError('VALIDATION', `发布包路径不得为绝对路径: ${norm}`);
  }
  const parts = norm.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      throw new StoreError('VALIDATION', `发布包路径包含非法片段: ${norm}`);
    }
  }
  return parts.join('/');
}

export function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const m = SEMVER_RE.exec(raw.trim());
  if (!m) return null;
  const pre = m[4] ? m[4].split('.') : null;
  if (pre?.some((id) => /^0\d+$/.test(id))) return null;
  return {
    major: m[1],
    minor: m[2],
    patch: m[3],
    pre,
    normalized: `${m[1]}.${m[2]}.${m[3]}${m[4] ? `-${m[4]}` : ''}`,
  };
}

function cmpNumStr(a, b) {
  if (a.length !== b.length) return a.length > b.length ? 1 : -1;
  return a === b ? 0 : a > b ? 1 : -1;
}

export function compareSemver(a, b) {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) return null;
  for (const k of ['major', 'minor', 'patch']) {
    const c = cmpNumStr(x[k], y[k]);
    if (c !== 0) return c;
  }
  if (!x.pre && !y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  const len = Math.max(x.pre.length, y.pre.length);
  for (let i = 0; i < len; i += 1) {
    const lp = x.pre[i];
    const rp = y.pre[i];
    if (lp === undefined) return -1;
    if (rp === undefined) return 1;
    if (lp === rp) continue;
    const ln = /^\d+$/.test(lp);
    const rn = /^\d+$/.test(rp);
    if (ln && rn) return cmpNumStr(lp, rp);
    if (ln !== rn) return ln ? -1 : 1;
    return lp > rp ? 1 : -1;
  }
  return 0;
}

export function readPackageVersion(dir) {
  for (const rel of ['package.json', 'plugin.json']) {
    const parsed = readJsonSafe(path.join(dir, rel), null);
    if (typeof parsed?.version === 'string' && parsed.version.trim()) {
      return parsed.version.trim();
    }
  }
  return '0.0.0';
}

export function readInstallManifest(dir) {
  const filePath = path.join(dir, INSTALL_MANIFEST_FILE);
  const data = readJsonSafe(filePath, null);
  if (!data || typeof data !== 'object' || data.id !== PLUGIN_DIR_NAME) return null;
  return data;
}

export function writeInstallManifest(dir, manifest) {
  writeJsonAtomic(path.join(dir, INSTALL_MANIFEST_FILE), manifest);
}

export function parseSha256Sums(text) {
  const map = new Map();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([0-9a-f]{64})\s+\*?(.+)$/i.exec(line);
    if (m) {
      map.set(m[2].trim(), m[1].toLowerCase());
    }
  }
  return map;
}

export function encodeReleaseBundle({ version, rootDir, files = RUNTIME_FILES }) {
  const parsedVer = parseSemver(version);
  if (!parsedVer) {
    throw new StoreError('VALIDATION', `无效的发布版本号: ${String(version)}`);
  }
  const entries = [];
  const manifestFiles = [];
  for (const rawRel of files) {
    const rel = safeRelativePath(rawRel);
    const abs = path.join(rootDir, ...rel.split('/'));
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new StoreError('VALIDATION', `打包缺少运行时文件: ${rel}`);
    }
    const buf = fs.readFileSync(abs);
    const sha256 = sha256Buffer(buf);
    entries.push({ path: rel, sha256, encoding: 'base64', data: buf.toString('base64') });
    manifestFiles.push({ path: rel, sha256 });
  }
  const payload = {
    schemaVersion: 1,
    id: PLUGIN_DIR_NAME,
    version: parsedVer.normalized,
    createdAt: new Date().toISOString(),
    files: entries,
  };
  const json = JSON.stringify(payload);
  const gzBuffer = zlib.gzipSync(Buffer.from(json, 'utf8'), { level: 9 });
  return {
    json,
    gzBuffer,
    sha256: sha256Buffer(gzBuffer),
    manifestFiles,
  };
}

export function verifyAndDecodeReleaseBundle(
  gzBuffer,
  { expectedSha256, expectedVersion = null, allowedFiles = RUNTIME_FILES } = {}
) {
  const buf = Buffer.isBuffer(gzBuffer) ? gzBuffer : Buffer.from(gzBuffer || []);
  const wantHex = String(expectedSha256 || '').trim().toLowerCase();
  if (!SHA256_HEX_RE.test(wantHex)) {
    throw new StoreError('VALIDATION', '发布包缺少有效的 SHA-256 校验值');
  }
  const actualHex = sha256Buffer(buf);
  if (actualHex !== wantHex) {
    throw new StoreError('VALIDATION', `发布包 SHA-256 校验失败（期望 ${wantHex.slice(0, 12)}…，实际 ${actualHex.slice(0, 12)}…）`);
  }
  let rawJson;
  try {
    rawJson = zlib.gunzipSync(buf, { maxOutputLength: MAX_UNCOMPRESSED_BUNDLE_BYTES }).toString('utf8');
  } catch (err) {
    throw new StoreError('VALIDATION', `发布包解压失败: ${err?.message || err}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new StoreError('VALIDATION', `发布包 JSON 解析失败: ${err?.message || err}`);
  }
  if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== 1 || parsed.id !== PLUGIN_DIR_NAME) {
    throw new StoreError('VALIDATION', '发布包清单结构或插件 ID 无效');
  }
  const bundleVer = parseSemver(parsed.version);
  if (!bundleVer) {
    throw new StoreError('VALIDATION', `发布包版本号无效: ${String(parsed.version)}`);
  }
  if (expectedVersion) {
    const expVer = parseSemver(expectedVersion);
    if (!expVer || compareSemver(bundleVer.normalized, expVer.normalized) !== 0) {
      throw new StoreError(
        'VALIDATION',
        `发布包版本不匹配（期望 ${expectedVersion}，包内为 ${bundleVer.normalized}）`
      );
    }
  }
  if (!Array.isArray(parsed.files)) {
    throw new StoreError('VALIDATION', '发布包缺少 files 列表');
  }
  const allowedSet = new Set(allowedFiles.map(safeRelativePath));
  const seen = new Set();
  const decoded = [];
  for (const item of parsed.files) {
    if (!item || typeof item !== 'object') {
      throw new StoreError('VALIDATION', '发布包 files 项无效');
    }
    const rel = safeRelativePath(item.path);
    if (!allowedSet.has(rel)) {
      throw new StoreError('VALIDATION', `发布包包含未授权文件路径: ${rel}`);
    }
    if (seen.has(rel)) {
      throw new StoreError('VALIDATION', `发布包包含重复文件路径: ${rel}`);
    }
    if (item.encoding !== 'base64' || typeof item.data !== 'string') {
      throw new StoreError('VALIDATION', `发布包文件编码无效: ${rel}`);
    }
    const itemSha = String(item.sha256 || '').trim().toLowerCase();
    if (!SHA256_HEX_RE.test(itemSha)) {
      throw new StoreError('VALIDATION', `发布包文件缺少有效 SHA-256: ${rel}`);
    }
    const fileBuf = Buffer.from(item.data, 'base64');
    if (sha256Buffer(fileBuf) !== itemSha) {
      throw new StoreError('VALIDATION', `发布包内文件校验失败: ${rel}`);
    }
    seen.add(rel);
    decoded.push({ path: rel, sha256: itemSha, buffer: fileBuf });
  }
  for (const reqRel of allowedSet) {
    if (!seen.has(reqRel)) {
      throw new StoreError('VALIDATION', `发布包缺少必需文件: ${reqRel}`);
    }
  }
  return { version: bundleVer.normalized, files: decoded };
}
