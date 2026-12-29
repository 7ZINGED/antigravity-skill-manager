import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  COLOR_PALETTE,
  DEFAULT_COLLATOR,
  ID_RE,
  LOCK_RETRY_ATTEMPTS,
  LOCK_STALE_MS,
} from './constants.mjs';

const corruptBackupCache = new Map();

export class StoreError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'StoreError';
    this.code = code;
    if (extra && typeof extra === 'object') {
      for (const [key, value] of Object.entries(extra)) {
        if (value !== undefined) this[key] = value;
      }
    }
  }
}

export function sleepSync(ms) {
  try {
    const sab = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(sab), 0, 0, Math.max(1, ms));
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // busy wait fallback
    }
  }
}

export async function mapWithConcurrency(items, limit, worker) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];
  const concurrency = Math.max(1, Math.min(limit, list.length));
  const results = new Array(list.length);
  let nextIdx = 0;
  const runners = new Array(concurrency);
  for (let r = 0; r < concurrency; r += 1) {
    runners[r] = (async () => {
      while (true) {
        const idx = nextIdx;
        nextIdx += 1;
        if (idx >= list.length) break;
        results[idx] = await worker(list[idx], idx);
      }
    })();
  }
  await Promise.all(runners);
  return results;
}

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function isWindowsLike(p = '') {
  return process.platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(p);
}

export function normalizeSlashes(p) {
  return String(p || '').replace(/\\/g, '/');
}

export function stripTrailingSlashes(p) {
  if (/^[a-zA-Z]:[\\/]?$/.test(p)) return p.slice(0, 2) + path.sep;
  if (p === '/' || p === '\\') return p;
  return p.replace(/[\\/]+$/, '');
}

export function normalizeFsPath(p) {
  if (!p || typeof p !== 'string') return '';
  let resolved = p.trim();
  if (!resolved) return '';
  resolved = path.resolve(resolved);
  resolved = stripTrailingSlashes(resolved);
  if (isWindowsLike(resolved) && /^[a-z]:/.test(resolved)) {
    resolved = resolved[0].toUpperCase() + resolved.slice(1);
  }
  return resolved;
}

export function pathKey(p) {
  const norm = normalizeFsPath(p);
  return isWindowsLike(norm) ? norm.toLowerCase() : norm;
}

export function toAntigravityConfigPath(absPath, homeDir) {
  const normAbs = normalizeSlashes(normalizeFsPath(absPath));
  const normHome = normalizeSlashes(normalizeFsPath(homeDir)).replace(/\/+$/, '');
  const cmpAbs = isWindowsLike(normAbs) ? normAbs.toLowerCase() : normAbs;
  const cmpHome = isWindowsLike(normHome) ? normHome.toLowerCase() : normHome;
  if (cmpHome && (cmpAbs === cmpHome || cmpAbs.startsWith(`${cmpHome}/`))) {
    const rel = normAbs.slice(normHome.length).replace(/^\/+/, '');
    return rel ? `~/${rel}` : '~';
  }
  return normAbs;
}

export function decodeFileUriToPath(uri) {
  if (!uri || typeof uri !== 'string') return '';
  const trimmed = uri.trim();
  if (!trimmed.toLowerCase().startsWith('file://')) return '';
  try {
    return normalizeFsPath(fileURLToPath(trimmed));
  } catch {
    try {
      let raw = trimmed.replace(/^file:\/\//i, '');
      raw = decodeURIComponent(raw);
      if (/^\/[a-zA-Z]:\//.test(raw)) {
        raw = raw.slice(1);
      }
      return normalizeFsPath(raw);
    } catch {
      return '';
    }
  }
}

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function readJsonStrict(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { status: 'missing' };
    return {
      status: 'error',
      code: err?.code || 'READ_FAILED',
      reason: `无法访问文件(${err?.code || 'ERR'}): ${err?.message || err}`,
    };
  }
  if (!stat.isFile()) {
    return { status: 'error', code: 'NOT_FILE', reason: '路径不是普通文件' };
  }
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    return {
      status: 'error',
      code: err?.code || 'READ_FAILED',
      reason: `读取文件失败(${err?.code || 'ERR'}): ${err?.message || err}`,
    };
  }
  const cleaned = raw.replace(/^\uFEFF/, '');
  if (!cleaned.trim()) {
    return { status: 'empty', reason: 'JSON 文件为空' };
  }
  try {
    return { status: 'ok', data: JSON.parse(cleaned) };
  } catch (err) {
    return { status: 'corrupt', reason: `JSON 解析失败: ${err?.message || err}` };
  }
}

export function backupCorruptFile(filePath) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return '';
  }
  const cacheKey = `${normalizeSlashes(normalizeFsPath(filePath))}|${stat.mtimeMs}|${stat.size}`;
  if (corruptBackupCache.has(cacheKey)) {
    const cached = corruptBackupCache.get(cacheKey);
    if (cached && fs.existsSync(cached)) return cached;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let backupPath = `${filePath}.corrupt-${stamp}.bak`;
  let n = 1;
  while (fs.existsSync(backupPath)) {
    backupPath = `${filePath}.corrupt-${stamp}-${n}.bak`;
    n += 1;
  }
  try {
    fs.copyFileSync(filePath, backupPath);
    corruptBackupCache.set(cacheKey, backupPath);
    return backupPath;
  } catch {
    return '';
  }
}

function renameWithRetry(tmpPath, filePath) {
  let lastErr = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      lastErr = err;
      if (err?.code === 'EPERM' || err?.code === 'EBUSY') {
        sleepSync(20 * (attempt + 1));
        continue;
      }
      break;
    }
  }
  throw new StoreError(
    'WRITE_FAILED',
    `写入文件失败: ${filePath}: ${lastErr?.message || lastErr}`,
    { retryable: lastErr?.code === 'EPERM' || lastErr?.code === 'EBUSY' }
  );
}

export function writeJsonAtomic(filePath, data, { mode } = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const content = `${JSON.stringify(data, null, 2)}\n`;
  try {
    const existingRaw = fs.readFileSync(filePath, 'utf8');
    if (existingRaw === content) return false;
  } catch {
    // ignore: missing or unreadable existing file
  }
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, mode ? { encoding: 'utf8', mode } : 'utf8');
    renameWithRetry(tmpPath, filePath);
    return true;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    if (err instanceof StoreError) throw err;
    throw new StoreError('WRITE_FAILED', `写入文件失败: ${filePath}: ${err?.message || err}`, { retryable: false });
  }
}

export function writeTextAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    renameWithRetry(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    if (err instanceof StoreError) throw err;
    throw new StoreError('WRITE_FAILED', `写入文件失败: ${filePath}: ${err?.message || err}`, { retryable: false });
  }
}

export function removePathSafely(target) {
  let lst = null;
  try {
    lst = fs.lstatSync(target);
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    throw err;
  }
  if (lst.isSymbolicLink()) {
    try {
      fs.unlinkSync(target);
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'EISDIR') fs.rmdirSync(target);
      else throw err;
    }
    return;
  }
  if (lst.isDirectory()) {
    fs.rmSync(target, { recursive: true, force: true });
    return;
  }
  fs.unlinkSync(target);
}

export function movePathSync(src, dest, lst) {
  try {
    fs.renameSync(src, dest);
    return;
  } catch (err) {
    if (
      err?.code !== 'EXDEV' &&
      err?.code !== 'EPERM' &&
      err?.code !== 'EBUSY' &&
      err?.code !== 'ENOTEMPTY' &&
      err?.code !== 'EEXIST'
    ) {
      throw err;
    }
  }
  if (lst && lst.isSymbolicLink()) {
    const linkTarget = fs.readlinkSync(src);
    try {
      fs.symlinkSync(linkTarget, dest);
    } catch {
      try {
        fs.symlinkSync(linkTarget, dest, 'dir');
      } catch {
        fs.symlinkSync(linkTarget, dest, 'file');
      }
    }
    try {
      fs.unlinkSync(src);
    } catch {
      try {
        fs.rmdirSync(src);
      } catch {
        // ignore
      }
    }
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: true, dereference: false, verbatimSymlinks: true });
  fs.rmSync(src, { recursive: true, force: true });
}

export function slugifyId(name, prefix = 'grp') {
  const ascii = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
    .replace(/-+$/g, '');
  const rand = crypto.randomBytes(3).toString('hex');
  return ascii ? `${ascii}-${rand}` : `${prefix}-${rand}`;
}

export function generateUniqueGroupId(name, prefix, usedIds) {
  for (let i = 0; i < 30; i += 1) {
    const id = slugifyId(name, prefix);
    if (ID_RE.test(id) && !usedIds.has(id)) return id;
  }
  let fallback = `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
  while (usedIds.has(fallback)) {
    fallback = `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
  }
  return fallback;
}

export function pickDefaultColor(index, offset = 0) {
  const n = COLOR_PALETTE.length;
  return COLOR_PALETTE[(((index + offset) % n) + n) % n];
}

export function projectHash(projectPath) {
  return crypto.createHash('sha1').update(pathKey(projectPath)).digest('hex').slice(0, 12);
}

export function uniqueSorted(arr) {
  return Array.from(
    new Set(
      (Array.isArray(arr) ? arr : [])
        .map((x) => (typeof x === 'string' ? x.trim() : ''))
        .filter(Boolean)
    )
  ).sort(DEFAULT_COLLATOR.compare);
}

export function dedupePreserveOrder(arr) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(arr) ? arr : []) {
    if (typeof item !== 'string') continue;
    const value = item.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

export function arraysEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function setEquals(a, b) {
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

export function assertSingleSegmentName(name) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new StoreError('VALIDATION', '目录名不能为空');
  }
  const clean = name.trim();
  if (
    clean === '.' ||
    clean === '..' ||
    clean.includes('/') ||
    clean.includes('\\') ||
    clean.includes(':') ||
    clean.includes('\0')
  ) {
    throw new StoreError('VALIDATION', `非法目录名: ${name}`);
  }
  return clean;
}

export function createLockManager({ dataDir, lockDir }) {
  return function acquireLock() {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const token = crypto.randomBytes(6).toString('hex');
    for (let attempt = 0; attempt < LOCK_RETRY_ATTEMPTS; attempt += 1) {
      try {
        fs.mkdirSync(lockDir);
        try {
          fs.writeFileSync(
            path.join(lockDir, 'owner.json'),
            JSON.stringify({ pid: process.pid, at: Date.now(), token }),
            'utf8'
          );
        } catch {
          // ignore owner write failure
        }
        return () => {
          try {
            fs.rmSync(lockDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
        };
      } catch (err) {
        if (err?.code !== 'EEXIST') {
          throw new StoreError('WRITE_FAILED', `无法获取写锁: ${err?.message || err}`, { retryable: true });
        }
        let stale = false;
        try {
          const st = fs.statSync(lockDir);
          let owner = null;
          try {
            owner = JSON.parse(fs.readFileSync(path.join(lockDir, 'owner.json'), 'utf8'));
          } catch {
            owner = null;
          }
          const ownerAt = owner && typeof owner.at === 'number' ? owner.at : st.mtimeMs;
          const age = Date.now() - ownerAt;
          if (age > LOCK_STALE_MS) {
            stale = true;
          } else if (owner && typeof owner.pid === 'number') {
            try {
              process.kill(owner.pid, 0);
            } catch (pidErr) {
              if (pidErr?.code === 'ESRCH') stale = true;
            }
          }
        } catch {
          stale = false;
        }
        if (stale) {
          try {
            fs.rmSync(lockDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
          continue;
        }
        sleepSync(25 + Math.min(attempt * 10, 100));
      }
    }
    throw new StoreError('WRITE_FAILED', '写锁被占用，请稍后重试', { retryable: true });
  };
}
