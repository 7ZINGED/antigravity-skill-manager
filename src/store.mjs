import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildInitialSeedState, suggestCategoryForSkill } from './presets.mjs';

const EXCLUDE_MARKER = '.agents/skills.json';
const EXCLUDE_MANAGED_DIR_MARKER = '.agents/.sm-skills/';
const EXCLUDE_BLOCK_START = '# >>> skill-manager';
const EXCLUDE_BLOCK_END = '# <<< skill-manager';

// Antigravity rejects workspace-level skills.json entries/inherits that resolve
// outside the workspace root. Project skills are therefore materialized into a
// workspace-local managed directory and referenced through a relative entry.
const PROJECT_MANAGED_DIR_NAME = '.sm-skills';
const PROJECT_MANAGED_ENTRY_PATH = '.agents/.sm-skills';
const PROJECT_MANAGED_MANIFEST = '.sm-manifest.json';

const COLOR_PALETTE = [
  '#2563EB',
  '#7C3AED',
  '#0891B2',
  '#D97706',
  '#059669',
  '#4F46E5',
  '#E11D48',
  '#B45309',
  '#0EA5E9',
  '#64748B',
];

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

const DEFAULT_TOKEN_BUDGET = 10000;
const UNDO_TTL_MS = 24 * 60 * 60 * 1000;
const TRASH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_UNDO_SNAPSHOTS = 10;
const MAX_REQUEST_CACHE = 64;
const LOCK_STALE_MS = 15000;
const LOCK_RETRY_ATTEMPTS = 40;
const PREVIEW_DEFAULT_MAX_CHARS = 48000;
const PREVIEW_MAX_MAX_CHARS = 65536;
const AUTO_CLASSIFY_MIN_CONFIDENCE = 0.5;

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

function sleepSync(ms) {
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

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isWindowsLike(p = '') {
  return process.platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(p);
}

function normalizeSlashes(p) {
  return String(p || '').replace(/\\/g, '/');
}

function stripTrailingSlashes(p) {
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

export function estimateTokens(text) {
  if (!text) return 0;
  const cjkMatches = text.match(/[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjkCount = Math.max(0, text.length - cjkCount);
  return Math.ceil(cjkCount * 1.5 + nonCjkCount / 4);
}

function stripYamlInlineComment(raw) {
  const s = String(raw || '');
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inDouble) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") {
        if (s[i + 1] === "'") {
          i += 1;
          continue;
        }
        inSingle = false;
      }
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(s[i - 1]))) {
      return s.slice(0, i).trimEnd();
    }
  }
  return s;
}

function unquoteYamlScalar(raw) {
  const val = String(raw || '').trim();
  if (val.length >= 2 && ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))) {
    const inner = val.slice(1, -1);
    if (val.startsWith('"')) {
      return inner.replace(/\\(n|t|r|"|\\)/g, (_, esc) => {
        if (esc === 'n') return '\n';
        if (esc === 't') return '\t';
        if (esc === 'r') return '\r';
        if (esc === '"') return '"';
        return '\\';
      });
    }
    return inner.replace(/''/g, "'");
  }
  return val;
}

export function parseSkillFrontmatter(markdown) {
  if (typeof markdown !== 'string') {
    return { valid: false, name: '', description: '', issue: 'SKILL.md 内容不可读' };
  }
  const clean = markdown.replace(/^\uFEFF/, '');
  const match = clean.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) {
    return { valid: false, name: '', description: '', issue: '缺少 YAML frontmatter (---)' };
  }

  const lines = match[1].split(/\r?\n/);
  const fields = {};
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() || /^\s*#/.test(line)) {
      i += 1;
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      i += 1;
      continue;
    }
    const key = kv[1].toLowerCase();
    const rawRest = kv[2];
    const rest = stripYamlInlineComment(rawRest.trim()).trim();

    if (/^[>|][+-]?$/.test(rest)) {
      const isFolded = rest.startsWith('>');
      const blockLines = [];
      let baseIndent = null;
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (!nextLine.trim()) {
          blockLines.push('');
          i += 1;
          continue;
        }
        const indent = (nextLine.match(/^(\s*)/)?.[1] || '').length;
        if (indent === 0) break;
        if (baseIndent === null) baseIndent = indent;
        blockLines.push(nextLine.slice(Math.min(indent, baseIndent)));
        i += 1;
      }
      if (isFolded) {
        const paragraphs = [];
        let buf = [];
        for (const bl of blockLines) {
          if (!bl.trim()) {
            if (buf.length) {
              paragraphs.push(buf.join(' '));
              buf = [];
            }
          } else {
            buf.push(bl.trim());
          }
        }
        if (buf.length) paragraphs.push(buf.join(' '));
        fields[key] = paragraphs.join('\n').trim();
      } else {
        fields[key] = blockLines.join('\n').trim();
      }
      continue;
    }

    if (rest === '') {
      // Check if followed by indented scalar continuation or nested map.
      const subLines = [];
      i += 1;
      while (i < lines.length) {
        const nextLine = lines[i];
        if (!nextLine.trim()) {
          subLines.push('');
          i += 1;
          continue;
        }
        if (!/^\s+/.test(nextLine)) break;
        subLines.push(nextLine.trim());
        i += 1;
      }
      fields[key] = subLines.join(' ').trim();
      continue;
    }

    fields[key] = unquoteYamlScalar(rest);
    i += 1;
  }

  const name = (fields.name || '').trim();
  const description = (fields.description || '').replace(/\s+/g, ' ').trim();
  if (!name && !description) {
    return { valid: false, name: '', description: '', issue: 'frontmatter 缺少 name 和 description' };
  }
  if (!name) {
    return { valid: false, name: '', description, issue: 'frontmatter 缺少 name' };
  }
  if (!description) {
    return { valid: false, name, description: '', issue: 'frontmatter 缺少 description' };
  }
  return { valid: true, name, description, issue: '' };
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function readJsonStrict(filePath) {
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

function backupCorruptFile(filePath) {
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

function writeJsonAtomic(filePath, data, { mode } = {}) {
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
    let lastErr = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.renameSync(tmpPath, filePath);
        return true;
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

function writeTextAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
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

function slugifyId(name, prefix = 'grp') {
  const ascii = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
    .replace(/-+$/g, '');
  const rand = crypto.randomBytes(3).toString('hex');
  return ascii ? `${ascii}-${rand}` : `${prefix}-${rand}`;
}

function generateUniqueGroupId(name, prefix, usedIds) {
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

function projectHash(projectPath) {
  return crypto.createHash('sha1').update(pathKey(projectPath)).digest('hex').slice(0, 12);
}

export function resolveGitExcludeFile(projectPath) {
  const normPath = normalizeFsPath(projectPath);
  if (!normPath) return null;
  const dotGit = path.join(normPath, '.git');
  let stat;
  try {
    stat = fs.statSync(dotGit);
  } catch {
    return null;
  }
  if (stat.isDirectory()) {
    return path.join(dotGit, 'info', 'exclude');
  }
  if (stat.isFile()) {
    try {
      const content = fs.readFileSync(dotGit, 'utf8');
      const m = content.match(/^gitdir:\s*(.+)$/im);
      if (!m) return null;
      const gitDir = path.resolve(normPath, m[1].trim());
      let gitStat;
      try {
        gitStat = fs.statSync(gitDir);
      } catch {
        return null;
      }
      if (!gitStat.isDirectory()) return null;
      let commonDir = gitDir;
      const commonDirFile = path.join(gitDir, 'commondir');
      if (fs.existsSync(commonDirFile)) {
        const relCommon = fs.readFileSync(commonDirFile, 'utf8').trim();
        if (relCommon) {
          const resolvedCommon = path.resolve(gitDir, relCommon);
          try {
            if (fs.statSync(resolvedCommon).isDirectory()) commonDir = resolvedCommon;
            else return null;
          } catch {
            return null;
          }
        }
      }
      return path.join(commonDir, 'info', 'exclude');
    } catch {
      return null;
    }
  }
  return null;
}

function isExcludeMarkerLine(rawLine, marker) {
  const t = String(rawLine || '').trim();
  const bare = marker.replace(/\/+$/, '');
  return t === marker || t === bare || t === `/${bare}` || t === `/${marker}`;
}

export function isGitExcluded(projectPath) {
  const excludeFile = resolveGitExcludeFile(projectPath);
  if (!excludeFile) return false;
  try {
    const lines = fs.readFileSync(excludeFile, 'utf8').split(/\r?\n/);
    let hasSkillsJson = false;
    let hasManagedDir = false;
    for (const line of lines) {
      if (isExcludeMarkerLine(line, EXCLUDE_MARKER)) hasSkillsJson = true;
      if (isExcludeMarkerLine(line, EXCLUDE_MANAGED_DIR_MARKER)) hasManagedDir = true;
    }
    return hasSkillsJson && hasManagedDir;
  } catch {
    return false;
  }
}

export function syncGitExclude(projectPath, shouldExclude) {
  const normPath = normalizeFsPath(projectPath);
  if (!normPath) throw new StoreError('VALIDATION', '项目路径无效');
  const want = Boolean(shouldExclude);
  let projStat = null;
  try {
    projStat = fs.statSync(normPath);
  } catch {
    projStat = null;
  }
  const projectExists = Boolean(projStat && projStat.isDirectory());
  if (!projectExists) {
    if (want) throw new StoreError('PROJECT_MISSING', `项目目录不存在: ${normPath}`);
    return { isGitRepo: false, excluded: false, gitExcluded: false };
  }
  const excludeFile = resolveGitExcludeFile(normPath);
  if (!excludeFile) return { isGitRepo: false, excluded: false, gitExcluded: false };

  let existing = '';
  let fileExists = false;
  let fst = null;
  try {
    fst = fs.statSync(excludeFile);
  } catch (err) {
    if (err?.code && err.code !== 'ENOENT') {
      throw new StoreError('WRITE_FAILED', `无法访问 git exclude 文件，已中止: ${err?.message || err}`, { retryable: false });
    }
    if (!err?.code) {
      throw new StoreError('WRITE_FAILED', `无法访问 git exclude 文件，已中止: ${err?.message || err}`, { retryable: false });
    }
  }
  if (fst) {
    if (fst.isDirectory()) {
      throw new StoreError('WRITE_FAILED', `git exclude 路径是目录，无法读取: ${excludeFile}`, { retryable: false });
    }
    fileExists = fst.isFile();
  }
  if (fileExists) {
    try {
      existing = fs.readFileSync(excludeFile, 'utf8');
    } catch (err) {
      throw new StoreError(
        'WRITE_FAILED',
        `读取 git exclude 文件失败，已中止以保护现有规则: ${err?.message || err}`,
        { retryable: false }
      );
    }
  }

  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  const lines = existing.length ? existing.split(/\r?\n/) : [];
  while (lines.length && lines[lines.length - 1] === '') lines.pop();

  const blockIdx = new Set();
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === EXCLUDE_BLOCK_START) {
      let j = i + 1;
      while (j < lines.length && lines[j].trim() !== EXCLUDE_BLOCK_END) j += 1;
      if (j < lines.length) {
        for (let k = i; k <= j; k += 1) blockIdx.add(k);
        i = j;
      }
    }
  }
  const isBareMarker = (line) =>
    isExcludeMarkerLine(line, EXCLUDE_MARKER) || isExcludeMarkerLine(line, EXCLUDE_MANAGED_DIR_MARKER);
  const hasSignificantUserLine = lines.some(
    (line, idx) => !blockIdx.has(idx) && line.trim() && !isBareMarker(line)
  );
  const keptLines = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (blockIdx.has(i)) continue;
    const line = lines[i];
    if (isBareMarker(line)) {
      // Conservative migration of pre-block single-line excludes: only drop when the
      // file has no other user-authored rules at all (never delete a user's own line).
      const onlyLegacyContent = !hasSignificantUserLine;
      if (onlyLegacyContent) continue;
    }
    keptLines.push(line);
  }
  const nextLines = keptLines.slice();
  if (want) {
    nextLines.push(EXCLUDE_BLOCK_START, EXCLUDE_MARKER, EXCLUDE_MANAGED_DIR_MARKER, EXCLUDE_BLOCK_END);
  }
  const nextContent = nextLines.length ? nextLines.join(eol) + eol : '';
  const changed = nextContent !== existing || (want && !fileExists);
  if (changed) {
    const infoDir = path.dirname(excludeFile);
    const gitDir = path.dirname(infoDir);
    let gitDirOk = false;
    try {
      gitDirOk = fs.statSync(gitDir).isDirectory();
    } catch {
      gitDirOk = false;
    }
    if (!gitDirOk) return { isGitRepo: false, excluded: false, gitExcluded: false };
    fs.mkdirSync(infoDir, { recursive: true });
    writeTextAtomic(excludeFile, nextContent);
  }
  const actualExcluded = isGitExcluded(normPath);
  return { isGitRepo: true, excluded: actualExcluded, gitExcluded: actualExcluded };
}

function uniqueSorted(arr) {
  return Array.from(
    new Set(
      (Array.isArray(arr) ? arr : [])
        .map((x) => (typeof x === 'string' ? x.trim() : ''))
        .filter(Boolean)
    )
  ).sort((a, b) => a.localeCompare(b));
}

function dedupePreserveOrder(arr) {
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

function arraysEqual(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function setEquals(a, b) {
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

function assertSingleSegmentName(name) {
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

export function createSkillManagerStore(options = {}) {
  const homeDir = normalizeFsPath(options.homeDir || process.env.SKILL_MANAGER_HOME_DIR || os.homedir());
  const sourceSkillsDir = normalizeFsPath(
    options.sourceSkillsDir || process.env.SKILL_MANAGER_SOURCE_DIR || path.join(homeDir, '.cc-switch', 'skills')
  );
  const geminiConfigDir = normalizeFsPath(
    options.geminiConfigDir || process.env.SKILL_MANAGER_GEMINI_CONFIG_DIR || path.join(homeDir, '.gemini', 'config')
  );
  const legacySkillsDir = normalizeFsPath(options.legacySkillsDir || path.join(geminiConfigDir, 'skills'));
  const layersDir = normalizeFsPath(options.layersDir || path.join(geminiConfigDir, 'skill-layers'));
  const globalSkillsJsonPath = normalizeFsPath(
    options.globalSkillsJsonPath || path.join(geminiConfigDir, 'skills.json')
  );
  const projectsIndexDir = normalizeFsPath(options.projectsIndexDir || path.join(geminiConfigDir, 'projects'));

  let resolvedDataDir = options.dataDir;
  if (!resolvedDataDir || String(resolvedDataDir).includes('${PLUGIN_DATA}')) {
    resolvedDataDir = path.join(geminiConfigDir, 'skill-manager-data');
  }
  const dataDir = normalizeFsPath(resolvedDataDir);
  const statePath = path.join(dataDir, 'state.json');
  const trashDir = path.join(dataDir, 'trash');
  const undoDir = path.join(dataDir, 'undo');
  const lockDir = path.join(dataDir, '.state.lock');

  const metaCache = new Map();
  const recoveryCache = new Map();
  let lastState = null;

  const sourceConfigPath = toAntigravityConfigPath(sourceSkillsDir, homeDir);
  const layersConfigPrefix = toAntigravityConfigPath(layersDir, homeDir).replace(/\/+$/, '') + '/';
  const layersNormPrefix = normalizeSlashes(layersDir).replace(/\/+$/, '').toLowerCase() + '/';

  function canonicalConfigKey(entryPath) {
    if (!entryPath || typeof entryPath !== 'string') return '';
    let s = entryPath.trim();
    if (!s) return '';
    if (s === '~') s = homeDir;
    else if (s.startsWith('~/') || s.startsWith('~\\')) s = path.join(homeDir, s.slice(2));
    return pathKey(s);
  }

  function expandConfigPathToAbs(entryPath) {
    if (!entryPath || typeof entryPath !== 'string') return '';
    let s = entryPath.trim();
    if (!s) return '';
    if (s === '~') s = homeDir;
    else if (s.startsWith('~/') || s.startsWith('~\\')) s = path.join(homeDir, s.slice(2));
    return normalizeFsPath(s);
  }

  function isManagedLayerPath(entryPath, manifest = null) {
    if (!entryPath || typeof entryPath !== 'string') return false;
    const key = canonicalConfigKey(entryPath);
    if (!key) return false;
    const list = Array.isArray(manifest) ? manifest : [];
    for (const managed of list) {
      if (canonicalConfigKey(managed) === key) return true;
    }
    return false;
  }

  // Backward compatible exported-like helper (not exported but used internally for diagnostics).
  function isLegacyLayerPrefix(entryPath) {
    if (!entryPath || typeof entryPath !== 'string') return false;
    const norm = normalizeSlashes(entryPath.trim());
    const cmp = isWindowsLike(norm) || isWindowsLike(layersDir) ? norm.toLowerCase() : norm;
    const cmpConfigPrefix = isWindowsLike(layersDir) ? layersConfigPrefix.toLowerCase() : layersConfigPrefix;
    if (cmp.startsWith(cmpConfigPrefix)) return true;
    if (cmp.startsWith(layersNormPrefix)) return true;
    if (norm.startsWith('~/')) {
      const expanded = normalizeSlashes(normalizeFsPath(path.join(homeDir, norm.slice(2))));
      const cmpExpanded = isWindowsLike(expanded) ? expanded.toLowerCase() : expanded;
      if (cmpExpanded.startsWith(layersNormPrefix)) return true;
    }
    return false;
  }

  function globalLayerPath(groupId) {
    return path.join(layersDir, `${groupId}.json`);
  }

  function projectLayersDir(normProjectPath) {
    return path.join(layersDir, 'projects', projectHash(normProjectPath));
  }

  function projectLayerPath(normProjectPath, groupId) {
    return path.join(projectLayersDir(normProjectPath), `${groupId}.json`);
  }

  function layerConfigPath(layerFilePath) {
    return toAntigravityConfigPath(layerFilePath, homeDir);
  }

  function globalLayerConfigPath(groupId) {
    return layerConfigPath(globalLayerPath(groupId));
  }

  function projectLayerConfigPath(normProjectPath, groupId) {
    return layerConfigPath(projectLayerPath(normProjectPath, groupId));
  }

  function collectExpectedLayerPaths(state) {
    const out = [];
    const seen = new Set();
    const add = (raw) => {
      const key = canonicalConfigKey(raw);
      if (!key || seen.has(key)) return;
      seen.add(key);
      out.push(raw);
    };
    for (const grp of state.globalGroups || []) {
      add(globalLayerConfigPath(grp.id));
    }
    for (const [projKey, cfg] of Object.entries(state.projects || {})) {
      const normPath = normalizeFsPath(projKey);
      for (const eg of cfg?.exclusiveGroups || []) {
        add(projectLayerConfigPath(normPath, eg.id));
      }
    }
    return out;
  }

  function pickDefaultColor(index, offset = 0) {
    const n = COLOR_PALETTE.length;
    return COLOR_PALETTE[(((index + offset) % n) + n) % n];
  }

  function acquireLock() {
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
  }

  function scanSourceSkills({ refresh = false } = {}) {
    if (refresh) metaCache.clear();
    let dirEntries = [];
    let sourceExists = true;
    let sourceError = '';
    try {
      dirEntries = fs.readdirSync(sourceSkillsDir, { withFileTypes: true });
    } catch (err) {
      sourceExists = false;
      sourceError = err?.code === 'ENOENT' ? '源目录不存在' : String(err?.message || err);
    }

    const activeNames = new Set();
    const skills = [];

    for (const entry of dirEntries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      if (entry.name.startsWith('.')) continue;
      const name = entry.name;
      activeNames.add(name);
      const skillDir = path.join(sourceSkillsDir, name);
      const skillMdPath = path.join(skillDir, 'SKILL.md');

      let stat;
      try {
        stat = fs.statSync(skillMdPath);
      } catch {
        skills.push({
          name,
          displayName: name,
          nameMismatch: false,
          description: '',
          tokens: estimateTokens(`- ${name} (${skillMdPath}): `),
          valid: false,
          issue: '缺少 SKILL.md',
          path: skillDir,
          skillMdPath,
          updatedAt: null,
        });
        continue;
      }

      const cacheKey = `${stat.mtimeMs}:${stat.size}`;
      let cached = metaCache.get(name);
      if (!cached || cached.cacheKey !== cacheKey) {
        try {
          const raw = fs.readFileSync(skillMdPath, 'utf8');
          const parsed = parseSkillFrontmatter(raw);
          const displayName = parsed.name || name;
          const injectedLine = `- ${displayName} (${skillMdPath}): ${parsed.description}`;
          cached = {
            cacheKey,
            displayName,
            nameMismatch: Boolean(parsed.name) && parsed.name !== name,
            description: parsed.description,
            tokens: estimateTokens(injectedLine),
            valid: parsed.valid,
            issue: parsed.issue,
            updatedAt: new Date(stat.mtimeMs).toISOString(),
          };
        } catch (err) {
          cached = {
            cacheKey,
            displayName: name,
            nameMismatch: false,
            description: '',
            tokens: estimateTokens(`- ${name} (${skillMdPath}): `),
            valid: false,
            issue: `读取失败: ${err?.message || err}`,
            updatedAt: new Date(stat.mtimeMs).toISOString(),
          };
        }
        metaCache.set(name, cached);
      }

      skills.push({
        name,
        displayName: cached.displayName,
        nameMismatch: cached.nameMismatch,
        description: cached.description,
        tokens: cached.tokens,
        valid: cached.valid,
        issue: cached.issue,
        path: skillDir,
        skillMdPath,
        updatedAt: cached.updatedAt,
      });
    }

    for (const key of metaCache.keys()) {
      if (!activeNames.has(key)) metaCache.delete(key);
    }

    skills.sort((a, b) => a.name.localeCompare(b.name));
    return { skills, sourceExists, sourceError };
  }

  function prepareSource(refresh = false) {
    const scan = scanSourceSkills({ refresh });
    const nameSet = new Set(scan.skills.map((s) => s.name));
    const tokenMap = new Map(scan.skills.map((s) => [s.name, s.tokens]));
    return { scan, nameSet, tokenMap };
  }

  function scanLegacySkills(sourceSkillNameSet) {
    let entries = [];
    try {
      entries = fs.readdirSync(legacySkillsDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const lowerSource = new Set();
    for (const s of sourceSkillNameSet || []) lowerSource.add(String(s).toLowerCase());
    const items = [];
    for (const entry of entries) {
      if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
      const name = entry.name;
      const isTemp = /^\.cc-switch-toggle-/i.test(name);
      const isDup = lowerSource.has(name.toLowerCase());
      let kind = 'local-only';
      if (isTemp) kind = 'temp';
      else if (isDup) kind = 'duplicate';
      items.push({
        name,
        kind,
        path: path.join(legacySkillsDir, name),
        defaultSelected: kind === 'duplicate' || kind === 'temp',
      });
    }
    items.sort((a, b) => {
      const rank = { duplicate: 0, temp: 1, 'local-only': 2 };
      return (rank[a.kind] ?? 3) - (rank[b.kind] ?? 3) || a.name.localeCompare(b.name);
    });
    return items;
  }

  function discoverProjects(state) {
    const byKey = new Map();

    let files = [];
    try {
      files = fs.readdirSync(projectsIndexDir).filter((f) => f.endsWith('.json'));
    } catch {
      files = [];
    }

    for (const file of files) {
      const json = readJsonSafe(path.join(projectsIndexDir, file), null);
      if (!json || typeof json !== 'object') continue;
      const projName = typeof json.name === 'string' && json.name.trim() ? json.name.trim() : '';
      const resources = Array.isArray(json?.projectResources?.resources) ? json.projectResources.resources : [];
      const foundPaths = [];
      for (const res of resources) {
        if (res?.folderUri) {
          const decoded = decodeFileUriToPath(res.folderUri);
          if (decoded) foundPaths.push(decoded);
        }
        if (res?.gitFolder?.folderUri) {
          const decoded = decodeFileUriToPath(res.gitFolder.folderUri);
          if (decoded) foundPaths.push(decoded);
        }
      }
      const uniqueMap = new Map();
      for (const rawPath of foundPaths) {
        const norm = normalizeFsPath(rawPath);
        if (!norm) continue;
        const key = pathKey(norm);
        if (!uniqueMap.has(key)) uniqueMap.set(key, norm);
      }
      const uniquePaths = Array.from(uniqueMap.values());
      for (const folderPath of uniquePaths) {
        const key = pathKey(folderPath);
        if (!byKey.has(key)) {
          const baseName = path.basename(folderPath) || folderPath;
          const displayName = projName
            ? uniquePaths.length > 1
              ? `${projName} / ${baseName}`
              : projName
            : baseName;
          byKey.set(key, {
            path: folderPath,
            pathKey: key,
            name: displayName,
            antigravityProjectName: projName,
            discovered: true,
            manual: false,
          });
        }
      }
    }

    const stateProjects = state?.projects && typeof state.projects === 'object' ? state.projects : {};
    for (const [rawPath, cfg] of Object.entries(stateProjects)) {
      const normPath = normalizeFsPath(rawPath);
      if (!normPath) continue;
      const key = pathKey(normPath);
      const prev = byKey.get(key);
      if (prev) {
        byKey.set(key, {
          ...prev,
          path: normPath,
          pathKey: key,
          name: cfg?.name || prev.name,
          manual: Boolean(cfg?.manual),
        });
      } else {
        byKey.set(key, {
          path: normPath,
          pathKey: key,
          name: cfg?.name || path.basename(normPath) || normPath,
          antigravityProjectName: '',
          discovered: false,
          manual: Boolean(cfg?.manual ?? true),
        });
      }
    }

    const result = Array.from(byKey.values()).map((entry) => {
      let exists = false;
      try {
        exists = fs.statSync(entry.path).isDirectory();
      } catch {
        exists = false;
      }
      const gitExcludeFile = exists ? resolveGitExcludeFile(entry.path) : null;
      const isGitRepo = Boolean(gitExcludeFile);
      const skillsJsonPath = path.join(entry.path, '.agents', 'skills.json');
      let hasSkillsJson = false;
      try {
        hasSkillsJson = exists && fs.existsSync(skillsJsonPath);
      } catch {
        hasSkillsJson = false;
      }
      return {
        ...entry,
        exists,
        isGitRepo,
        gitExcluded: isGitRepo ? isGitExcluded(entry.path) : false,
        skillsJsonPath,
        hasSkillsJson,
      };
    });

    result.sort((a, b) => {
      if (a.exists !== b.exists) return a.exists ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
    return result;
  }

  function findStateProjectKey(state, inputPath) {
    const targetKey = pathKey(inputPath);
    if (!targetKey) return null;
    for (const key of Object.keys(state.projects || {})) {
      if (pathKey(key) === targetKey) return key;
    }
    return null;
  }

  function normalizeState(raw) {
    const now = new Date().toISOString();
    const state = {
      version: 1,
      seeded: Boolean(raw?.seeded ?? true),
      revision: Number.isInteger(raw?.revision) && raw.revision >= 1 ? raw.revision : 1,
      tokenBudget:
        typeof raw?.tokenBudget === 'number' && Number.isFinite(raw.tokenBudget) && raw.tokenBudget > 0
          ? Math.floor(raw.tokenBudget)
          : DEFAULT_TOKEN_BUDGET,
      globalGroups: [],
      globalEnabledGroupIds: [],
      projects: {},
      managedLayerPaths: [],
      requestCache: [],
    };

    const rawGlobalGroups = Array.isArray(raw?.globalGroups) ? raw.globalGroups : [];
    const usedGlobalIds = new Set();
    rawGlobalGroups.forEach((g, idx) => {
      let id = typeof g?.id === 'string' && ID_RE.test(g.id.trim()) ? g.id.trim() : '';
      if (!id || usedGlobalIds.has(id)) {
        id = generateUniqueGroupId(g?.name || `group-${idx}`, 'grp', usedGlobalIds);
      }
      usedGlobalIds.add(id);
      const colorRaw = typeof g?.color === 'string' ? g.color.trim() : '';
      const color = HEX_COLOR_RE.test(colorRaw) ? colorRaw : pickDefaultColor(idx, 0);
      state.globalGroups.push({
        id,
        name: typeof g?.name === 'string' && g.name.trim() ? g.name.trim() : '未命名分组',
        description: typeof g?.description === 'string' ? g.description : '',
        color,
        skills: uniqueSorted(g?.skills || []),
        updatedAt: typeof g?.updatedAt === 'string' && g.updatedAt ? g.updatedAt : now,
      });
    });
    state.globalEnabledGroupIds = dedupePreserveOrder(raw?.globalEnabledGroupIds).filter((id) =>
      usedGlobalIds.has(id)
    );

    const rawProjects = isPlainObject(raw?.projects) ? raw.projects : {};
    const projectKeyByPathKey = new Map();
    for (const [rawPath, rawCfg] of Object.entries(rawProjects)) {
      const normPath = normalizeFsPath(rawPath);
      if (!normPath) continue;
      const pk = pathKey(normPath);
      const existingKey = projectKeyByPathKey.get(pk) || null;
      const usedExIds = new Set(
        existingKey ? (state.projects[existingKey]?.exclusiveGroups || []).map((g) => g.id) : []
      );
      const rawExclusive = Array.isArray(rawCfg?.exclusiveGroups) ? rawCfg.exclusiveGroups : [];
      const exclusiveGroups = rawExclusive.map((g, idx) => {
        let id = typeof g?.id === 'string' && ID_RE.test(g.id.trim()) ? g.id.trim() : '';
        if (!id || usedExIds.has(id)) {
          id = generateUniqueGroupId(g?.name || `proj-${idx}`, 'pgrp', usedExIds);
        }
        usedExIds.add(id);
        const colorRaw = typeof g?.color === 'string' ? g.color.trim() : '';
        const color = HEX_COLOR_RE.test(colorRaw) ? colorRaw : pickDefaultColor(idx, 2);
        return {
          id,
          name: typeof g?.name === 'string' && g.name.trim() ? g.name.trim() : '专属分组',
          description: typeof g?.description === 'string' ? g.description : '',
          color,
          enabled: g?.enabled !== false,
          skills: uniqueSorted(g?.skills || []),
          updatedAt: typeof g?.updatedAt === 'string' && g.updatedAt ? g.updatedAt : now,
        };
      });
      const enabledIds = dedupePreserveOrder(rawCfg?.enabledGlobalGroupIds).filter((id) =>
        usedGlobalIds.has(id)
      );
      if (existingKey) {
        const target = state.projects[existingKey];
        target.enabledGlobalGroupIds = dedupePreserveOrder([...target.enabledGlobalGroupIds, ...enabledIds]);
        target.exclusiveGroups.push(...exclusiveGroups);
        if (rawCfg?.manual) target.manual = true;
        if (rawCfg?.gitExclude === false) target.gitExclude = false;
      } else {
        state.projects[normPath] = {
          name:
            typeof rawCfg?.name === 'string' && rawCfg.name.trim()
              ? rawCfg.name.trim()
              : path.basename(normPath) || normPath,
          manual: Boolean(rawCfg?.manual),
          enabledGlobalGroupIds: enabledIds,
          gitExclude: rawCfg?.gitExclude !== false,
          exclusiveGroups,
        };
        projectKeyByPathKey.set(pk, normPath);
      }
    }

    if (Array.isArray(raw?.managedLayerPaths)) {
      const seenKeys = new Set();
      const list = [];
      for (const item of raw.managedLayerPaths) {
        if (typeof item !== 'string' || !item.trim()) continue;
        const key = canonicalConfigKey(item);
        if (!key || seenKeys.has(key)) continue;
        seenKeys.add(key);
        list.push(item.trim());
      }
      state.managedLayerPaths = list;
    } else {
      state.managedLayerPaths = collectExpectedLayerPaths(state);
    }

    if (Array.isArray(raw?.requestCache)) {
      state.requestCache = raw.requestCache
        .filter((e) => e && typeof e.requestId === 'string' && e.result && typeof e.result === 'object')
        .slice(-MAX_REQUEST_CACHE);
    }

    return state;
  }

  function isValidStateData(data) {
    if (!isPlainObject(data)) return false;
    if (!Array.isArray(data.globalGroups)) return false;
    if (data.projects !== undefined && !isPlainObject(data.projects)) return false;
    return true;
  }

  function configSignature(state) {
    return JSON.stringify({
      tokenBudget: state.tokenBudget,
      globalGroups: state.globalGroups,
      globalEnabledGroupIds: state.globalEnabledGroupIds,
      projects: state.projects,
    });
  }

  function buildLayerData(presentSkills) {
    const clean = uniqueSorted(presentSkills);
    if (clean.length === 0) {
      return { entries: [] };
    }
    return {
      entries: [
        {
          path: sourceConfigPath,
          include_only: clean,
        },
      ],
    };
  }

  function computeGlobalManagedInherits(state, nameSet) {
    const inherits = [];
    const globalMap = new Map(state.globalGroups.map((g) => [g.id, g]));
    for (const gid of dedupePreserveOrder(state.globalEnabledGroupIds)) {
      const grp = globalMap.get(gid);
      if (!grp) continue;
      const present = uniqueSorted((grp.skills || []).filter((s) => nameSet.has(s)));
      if (present.length === 0) continue;
      inherits.push({ path: globalLayerConfigPath(gid) });
    }
    return inherits;
  }

  function computeProjectManagedNames(state, cfg, nameSet) {
    const names = new Set();
    const globalMap = new Map(state.globalGroups.map((g) => [g.id, g]));
    for (const gid of dedupePreserveOrder(cfg?.enabledGlobalGroupIds)) {
      const grp = globalMap.get(gid);
      if (!grp) continue;
      for (const s of grp.skills || []) {
        if (nameSet.has(s)) names.add(s);
      }
    }
    for (const grp of cfg?.exclusiveGroups || []) {
      if (grp.enabled === false) continue;
      for (const s of grp.skills || []) {
        if (nameSet.has(s)) names.add(s);
      }
    }
    return uniqueSorted(Array.from(names));
  }

  function computeProjectManagedPlan(state, cfg, nameSet) {
    const names = computeProjectManagedNames(state, cfg, nameSet);
    return {
      names,
      entries: names.length > 0 ? [{ path: PROJECT_MANAGED_ENTRY_PATH, include_only: names }] : [],
    };
  }

  function projectManagedEntryMatchers(normProjectPath) {
    const abs = normalizeSlashes(path.join(normProjectPath, '.agents', PROJECT_MANAGED_DIR_NAME));
    return [PROJECT_MANAGED_ENTRY_PATH, abs];
  }

  function normalizeEntryPathForCompare(rawPath) {
    let s = normalizeSlashes(String(rawPath || '').trim());
    if (!s) return '';
    while (s.startsWith('./')) s = s.slice(2);
    s = s.replace(/\/+$/, '');
    return isWindowsLike(s) ? s.toLowerCase() : s;
  }

  function isManagedProjectEntry(entryPath, matchers) {
    if (!entryPath || typeof entryPath !== 'string') return false;
    const norm = normalizeEntryPathForCompare(entryPath);
    if (!norm) return false;
    return (matchers || []).some((m) => normalizeEntryPathForCompare(m) === norm);
  }

  function removePathSafely(target) {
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

  function skillTreeSignature(rootDir) {
    const parts = [];
    const seenDirs = new Set();
    const walk = (absDir, relBase) => {
      let real = absDir;
      try {
        real = fs.realpathSync(absDir);
      } catch {
        real = absDir;
      }
      if (seenDirs.has(real)) {
        parts.push(`${relBase}|LOOP`);
        return;
      }
      seenDirs.add(real);
      let items = [];
      try {
        items = fs.readdirSync(absDir, { withFileTypes: true });
      } catch (err) {
        parts.push(`${relBase}|ERR|${err?.code || 'ERR'}`);
        seenDirs.delete(real);
        return;
      }
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        const childAbs = path.join(absDir, item.name);
        const childRel = relBase ? `${relBase}/${item.name}` : item.name;
        let lst = null;
        try {
          lst = fs.lstatSync(childAbs);
        } catch {
          parts.push(`${childRel}|ERR`);
          continue;
        }
        if (lst.isSymbolicLink()) {
          let linkTarget = '';
          try {
            linkTarget = fs.readlinkSync(childAbs);
          } catch {
            linkTarget = '';
          }
          parts.push(`${childRel}|L|${linkTarget}`);
        } else if (lst.isDirectory()) {
          parts.push(`${childRel}|D`);
          walk(childAbs, childRel);
        } else if (lst.isFile()) {
          parts.push(`${childRel}|F|${lst.size}|${Math.floor(lst.mtimeMs)}`);
        } else {
          parts.push(`${childRel}|O`);
        }
      }
      seenDirs.delete(real);
    };
    walk(rootDir, '');
    return crypto.createHash('sha1').update(parts.join('\n')).digest('hex');
  }

  function syncProjectManagedSkills(normProjectPath, names) {
    const managedDir = path.join(normProjectPath, '.agents', PROJECT_MANAGED_DIR_NAME);
    const desired = uniqueSorted(names);
    if (desired.length === 0) {
      if (fs.existsSync(managedDir)) {
        let lst = null;
        try {
          lst = fs.lstatSync(managedDir);
        } catch (err) {
          if (err?.code !== 'ENOENT') {
            throw new StoreError('WRITE_FAILED', `检查托管 Skill 目录失败: ${err?.message || err}`, {
              retryable: true,
            });
          }
          lst = null;
        }
        if (lst?.isSymbolicLink()) {
          throw new StoreError('WRITE_FAILED', '拒绝通过符号链接写入或清理托管 Skill 目录', {
            retryable: false,
          });
        }
        if (lst) removePathSafely(managedDir);
      }
      return;
    }

    try {
      const lst = fs.lstatSync(managedDir);
      if (lst.isSymbolicLink()) {
        throw new StoreError('WRITE_FAILED', '拒绝通过符号链接写入托管 Skill 目录', { retryable: false });
      }
      if (!lst.isDirectory()) {
        throw new StoreError('WRITE_FAILED', `托管 Skill 路径不是目录: ${managedDir}`, { retryable: false });
      }
    } catch (err) {
      if (err instanceof StoreError) throw err;
      if (err?.code !== 'ENOENT') {
        throw new StoreError('WRITE_FAILED', `检查托管 Skill 目录失败: ${err?.message || err}`, {
          retryable: true,
        });
      }
    }
    fs.mkdirSync(managedDir, { recursive: true });

    const manifestPath = path.join(managedDir, PROJECT_MANAGED_MANIFEST);
    const prevManifest = readJsonSafe(manifestPath, null);
    const prevSkills = isPlainObject(prevManifest?.skills) ? prevManifest.skills : {};
    const nextSkills = {};
    const desiredSet = new Set(desired);

    for (const name of desired) {
      if (
        typeof name !== 'string' ||
        !name ||
        name.startsWith('.') ||
        name.includes('/') ||
        name.includes('\\') ||
        name.includes(':') ||
        name.includes('\0')
      ) {
        throw new StoreError('VALIDATION', `非法 Skill 目录名: ${String(name)}`);
      }
      const srcDir = path.join(sourceSkillsDir, name);
      let srcStat = null;
      try {
        srcStat = fs.statSync(srcDir);
      } catch (err) {
        throw new StoreError('WRITE_FAILED', `源 Skill 目录不可访问: ${srcDir}: ${err?.message || err}`, {
          retryable: true,
        });
      }
      if (!srcStat.isDirectory()) {
        throw new StoreError('WRITE_FAILED', `源 Skill 路径不是目录: ${srcDir}`, { retryable: false });
      }
      let realSrc = srcDir;
      try {
        realSrc = fs.realpathSync(srcDir);
      } catch {
        realSrc = srcDir;
      }
      const signature = skillTreeSignature(realSrc);
      const destDir = path.join(managedDir, name);
      let destOk = false;
      try {
        const dst = fs.lstatSync(destDir);
        destOk = dst.isDirectory() && !dst.isSymbolicLink();
      } catch {
        destOk = false;
      }
      if (destOk && prevSkills[name]?.signature === signature) {
        nextSkills[name] = {
          signature,
          syncedAt: prevSkills[name]?.syncedAt || new Date().toISOString(),
        };
        continue;
      }
      const tmpDir = path.join(
        managedDir,
        `.sm-tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`
      );
      try {
        removePathSafely(tmpDir);
        fs.cpSync(realSrc, tmpDir, { recursive: true, preserveTimestamps: true });
        removePathSafely(destDir);
        fs.renameSync(tmpDir, destDir);
      } catch (err) {
        try {
          removePathSafely(tmpDir);
        } catch {
          // ignore cleanup failure
        }
        if (err instanceof StoreError) throw err;
        throw new StoreError('WRITE_FAILED', `同步托管 Skill 失败 (${name}): ${err?.message || err}`, {
          retryable: true,
        });
      }
      nextSkills[name] = { signature, syncedAt: new Date().toISOString() };
    }

    for (const entryName of fs.readdirSync(managedDir)) {
      if (entryName === PROJECT_MANAGED_MANIFEST) continue;
      if (!desiredSet.has(entryName)) {
        try {
          removePathSafely(path.join(managedDir, entryName));
        } catch {
          // ignore stale cleanup failure
        }
      }
    }
    writeJsonAtomic(manifestPath, {
      version: 1,
      sourceSkillsDir: normalizeSlashes(sourceSkillsDir),
      skills: nextSkills,
    });
  }

  function mergePreservedSkillsJson(existingJson, managedInherits, manifest, options = {}) {
    const existing = isPlainObject(existingJson) ? existingJson : {};
    const existingInherits = Array.isArray(existing.inherits) ? existing.inherits : [];
    const preservedInherits = existingInherits.filter(
      (item) => item && typeof item === 'object' && !isManagedLayerPath(item.path, manifest)
    );
    const managedEntries = Array.isArray(options.managedEntries) ? options.managedEntries : [];
    const managedEntryMatchers = Array.isArray(options.managedEntryMatchers) ? options.managedEntryMatchers : [];
    const existingEntries = Array.isArray(existing.entries) ? existing.entries : [];
    const preservedEntries = existingEntries.filter(
      (item) =>
        !(
          item &&
          typeof item === 'object' &&
          isManagedProjectEntry(item.path, managedEntryMatchers)
        )
    );
    const managed = [];
    const seenManaged = new Set();
    for (const item of managedInherits || []) {
      if (!item || typeof item !== 'object' || typeof item.path !== 'string') continue;
      const key = canonicalConfigKey(item.path);
      if (!key || seenManaged.has(key)) continue;
      seenManaged.add(key);
      managed.push(item);
    }
    const combinedManagedEntries = [];
    for (const item of managedEntries) {
      if (!item || typeof item !== 'object' || typeof item.path !== 'string') continue;
      combinedManagedEntries.push(item);
    }
    const next = {};
    for (const [k, v] of Object.entries(existing)) {
      if (k === 'inherits' || k === 'entries') continue;
      next[k] = v;
    }
    const combined = [...preservedInherits, ...managed];
    const combinedEntries = [...preservedEntries, ...combinedManagedEntries];
    if (combined.length > 0) next.inherits = combined;
    if (combinedEntries.length > 0) next.entries = combinedEntries;
    return {
      json: next,
      hasContent: combined.length > 0 || combinedEntries.length > 0,
      hasPreserved: preservedInherits.length > 0 || preservedEntries.length > 0,
      preservedInherits,
      preservedEntries,
      managedInherits: managed,
      managedEntries: combinedManagedEntries,
    };
  }

  function readExistingObjectStrict(filePath, { backup = true } = {}) {
    const res = readJsonStrict(filePath);
    if (res.status === 'missing') return { data: {}, existed: false };
    if (res.status === 'ok') {
      if (!isPlainObject(res.data)) {
        const backupPath = backup ? backupCorruptFile(filePath) : '';
        throw new StoreError('PARSE_ERROR', `JSON 内容结构无效（需要对象）: ${filePath}`, {
          backupPath,
          retryable: false,
        });
      }
      return { data: res.data, existed: true };
    }
    const backupPath = backup ? backupCorruptFile(filePath) : '';
    const detail =
      res.status === 'empty'
        ? '文件为空'
        : res.status === 'corrupt'
          ? res.reason || 'JSON 解析失败'
          : res.reason || '读取失败';
    throw new StoreError('PARSE_ERROR', `无法读取 JSON 文件 ${filePath}: ${detail}（原文件已保留）`, {
      backupPath,
      retryable: false,
    });
  }

  function readExistingObjectStrictPreview(filePath) {
    const res = readJsonStrict(filePath);
    if (res.status === 'missing') return { data: {}, existed: false };
    if (res.status === 'ok' && isPlainObject(res.data)) return { data: res.data, existed: true };
    const detail =
      res.status === 'ok' ? '内容不是 JSON 对象' : res.status === 'empty' ? '文件为空' : res.reason || '读取失败';
    throw new StoreError('PARSE_ERROR', `无法解析 ${filePath}: ${detail}`, {
      backupPath: null,
      retryable: false,
    });
  }

  function compileGlobal(state, { existingData, nameSet }) {
    const manifest = Array.isArray(state.managedLayerPaths) ? state.managedLayerPaths : [];
    const prevManifestKeys = new Set(manifest.map(canonicalConfigKey).filter(Boolean));
    const expected = new Map();
    for (const grp of state.globalGroups) {
      const layerPath = globalLayerPath(grp.id);
      const raw = layerConfigPath(layerPath);
      expected.set(canonicalConfigKey(raw), { raw, layerPath, grp });
    }
    fs.mkdirSync(layersDir, { recursive: true });
    try {
      for (const entry of fs.readdirSync(layersDir, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const filePath = path.join(layersDir, entry.name);
        const raw = layerConfigPath(filePath);
        const key = canonicalConfigKey(raw);
        if (!expected.has(key) && prevManifestKeys.has(key)) {
          try {
            fs.unlinkSync(filePath);
          } catch {
            // ignore orphan cleanup failure
          }
        }
      }
    } catch {
      // ignore directory scan failure
    }
    for (const { layerPath, grp } of expected.values()) {
      const present = uniqueSorted((grp.skills || []).filter((s) => nameSet.has(s)));
      writeJsonAtomic(layerPath, buildLayerData(present));
    }
    const managedInherits = computeGlobalManagedInherits(state, nameSet);
    const merged = mergePreservedSkillsJson(existingData, managedInherits, manifest);
    writeJsonAtomic(globalSkillsJsonPath, merged.json);
  }

  function compileProject(state, stateKey, { existingData, nameSet }) {
    const key = findStateProjectKey(state, stateKey) || stateKey;
    const cfg = state.projects[key];
    if (!cfg) return;
    const normPath = normalizeFsPath(key);
    const manifest = Array.from(
      new Set([
        ...(Array.isArray(state.managedLayerPaths) ? state.managedLayerPaths : []),
        ...collectExpectedLayerPaths(state),
      ])
    );
    const prevManifestKeys = new Set(manifest.map(canonicalConfigKey).filter(Boolean));
    const projDir = projectLayersDir(normPath);
    const expected = new Map();
    for (const grp of cfg.exclusiveGroups || []) {
      const layerPath = projectLayerPath(normPath, grp.id);
      const raw = layerConfigPath(layerPath);
      expected.set(canonicalConfigKey(raw), { raw, layerPath, grp });
    }
    if (expected.size > 0) fs.mkdirSync(projDir, { recursive: true });
    if (fs.existsSync(projDir)) {
      try {
        for (const entry of fs.readdirSync(projDir, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
          const filePath = path.join(projDir, entry.name);
          const raw = layerConfigPath(filePath);
          const ck = canonicalConfigKey(raw);
          if (!expected.has(ck) && prevManifestKeys.has(ck)) {
            try {
              fs.unlinkSync(filePath);
            } catch {
              // ignore
            }
          }
        }
        if (expected.size === 0) {
          try {
            if (fs.readdirSync(projDir).length === 0) fs.rmdirSync(projDir);
          } catch {
            // ignore
          }
        }
      } catch {
        // ignore scan failure
      }
    }
    for (const { layerPath, grp } of expected.values()) {
      const present = uniqueSorted((grp.skills || []).filter((s) => nameSet.has(s)));
      writeJsonAtomic(layerPath, buildLayerData(present));
    }

    let projStat = null;
    try {
      projStat = fs.statSync(normPath);
    } catch {
      projStat = null;
    }
    if (!projStat || !projStat.isDirectory()) return;

    const agentsDir = path.join(normPath, '.agents');
    const skillsJsonPath = path.join(agentsDir, 'skills.json');
    const managedDir = path.join(agentsDir, PROJECT_MANAGED_DIR_NAME);
    for (const candidate of [agentsDir, skillsJsonPath, managedDir]) {
      try {
        if (fs.lstatSync(candidate).isSymbolicLink()) {
          throw new StoreError('WRITE_FAILED', '拒绝通过符号链接写入或删除 .agents/skills.json 或托管目录', {
            retryable: false,
          });
        }
      } catch (err) {
        if (err instanceof StoreError) throw err;
        if (err?.code !== 'ENOENT') {
          throw new StoreError('WRITE_FAILED', `检查 ${candidate} 失败: ${err?.message || err}`, {
            retryable: true,
          });
        }
      }
    }
    const managedPlan = computeProjectManagedPlan(state, cfg, nameSet);
    syncProjectManagedSkills(normPath, managedPlan.names);
    const merged = mergePreservedSkillsJson(existingData, [], manifest, {
      managedEntries: managedPlan.entries,
      managedEntryMatchers: projectManagedEntryMatchers(normPath),
    });
    if (merged.hasContent) {
      writeJsonAtomic(skillsJsonPath, merged.json);
      syncGitExclude(normPath, cfg.gitExclude !== false);
    } else {
      if (fs.existsSync(skillsJsonPath)) {
        try {
          fs.unlinkSync(skillsJsonPath);
        } catch (err) {
          throw new StoreError('WRITE_FAILED', `删除 ${skillsJsonPath} 失败: ${err?.message || err}`, {
            retryable: true,
          });
        }
      }
      syncGitExclude(normPath, false);
    }
  }

  function finalizeManifest(state) {
    const expectedList = collectExpectedLayerPaths(state);
    const expectedMap = new Map();
    for (const raw of expectedList) {
      const key = canonicalConfigKey(raw);
      if (key) expectedMap.set(key, raw);
    }
    const existing = Array.isArray(state.managedLayerPaths) ? state.managedLayerPaths : [];
    const out = [];
    const seen = new Set();
    for (const raw of existing) {
      const key = canonicalConfigKey(raw);
      if (!key || seen.has(key)) continue;
      if (expectedMap.has(key)) {
        out.push(expectedMap.get(key));
        seen.add(key);
        continue;
      }
      const abs = expandConfigPathToAbs(raw);
      if (abs && fs.existsSync(abs)) {
        out.push(raw);
        seen.add(key);
      }
    }
    for (const [key, raw] of expectedMap.entries()) {
      if (!seen.has(key)) {
        out.push(raw);
        seen.add(key);
      }
    }
    state.managedLayerPaths = out;
  }

  function checkSourceConfigNotBypass() {
    // Reserved hook: external bypass entries are reported, never silently rewritten away.
  }

  function inspectExternalSkillsJson(targetPath, manifest, scope) {
    const parsed = readJsonSafe(targetPath, null);
    const inherits = Array.isArray(parsed?.inherits) ? parsed.inherits : [];
    const rawEntries = Array.isArray(parsed?.entries) ? parsed.entries : [];
    const managedMatchers =
      scope === 'project' ? projectManagedEntryMatchers(path.dirname(path.dirname(targetPath))) : [];
    const entries = rawEntries.filter(
      (item) => !(item && typeof item === 'object' && isManagedProjectEntry(item.path, managedMatchers))
    );
    const externalInherits = inherits.filter(
      (item) => item && typeof item === 'object' && !isManagedLayerPath(item.path, manifest)
    );
    const bypassEntries = [];
    const sourceKey = canonicalConfigKey(sourceSkillsDir);
    for (const item of externalInherits) {
      if (canonicalConfigKey(item.path) === sourceKey) {
        bypassEntries.push({ scope, targetPath, entryPath: item.path });
      }
    }
    for (const item of entries) {
      if (item && typeof item === 'object' && canonicalConfigKey(item.path) === sourceKey) {
        bypassEntries.push({ scope, targetPath, entryPath: item.path });
      }
    }
    return {
      externalInheritsCount: externalInherits.length,
      entriesCount: entries.length,
      bypassEntries,
    };
  }

  function listTrashItems({ cleanup = true } = {}) {
    let entries = [];
    try {
      entries = fs.readdirSync(trashDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const items = [];
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const id = entry.name;
      const dir = path.join(trashDir, id);
      const meta = readJsonSafe(path.join(dir, 'metadata.json'), null);
      if (!isPlainObject(meta)) continue;
      const expiresMs = Date.parse(meta.expiresAt || '');
      if (cleanup && Number.isFinite(expiresMs) && expiresMs <= now) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          // ignore
        }
        continue;
      }
      items.push({
        id,
        originalName: typeof meta.originalName === 'string' ? meta.originalName : id,
        trashedAt: typeof meta.trashedAt === 'string' ? meta.trashedAt : '',
        expiresAt: typeof meta.expiresAt === 'string' ? meta.expiresAt : '',
        originalPath: typeof meta.originalPath === 'string' ? meta.originalPath : '',
      });
    }
    items.sort((a, b) => (Date.parse(b.trashedAt || 0) || 0) - (Date.parse(a.trashedAt || 0) || 0));
    return items;
  }

  function listUndoFiles() {
    let names = [];
    try {
      names = fs.readdirSync(undoDir).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const entries = [];
    for (const name of names) {
      const filePath = path.join(undoDir, name);
      const res = readJsonStrict(filePath);
      if (res.status !== 'ok' || !isPlainObject(res.data)) continue;
      entries.push({ filePath, data: res.data });
    }
    entries.sort((a, b) => {
      const ta = Date.parse(a.data.createdAt || 0) || 0;
      const tb = Date.parse(b.data.createdAt || 0) || 0;
      return tb - ta;
    });
    return entries;
  }

  function getUndoAvailable() {
    const entries = listUndoFiles();
    const now = Date.now();
    for (const entry of entries) {
      const d = entry.data;
      if (!d.token || !d.expiresAt || !d.state) continue;
      const exp = Date.parse(d.expiresAt);
      if (Number.isFinite(exp) && exp <= now) continue;
      return {
        token: d.token,
        label: typeof d.label === 'string' && d.label ? d.label : '修改配置',
        expiresAt: d.expiresAt,
        baseRevision: Number.isInteger(d.baseRevision) ? d.baseRevision : 1,
      };
    }
    return null;
  }

  function pruneUndoFiles() {
    const entries = listUndoFiles();
    const now = Date.now();
    const kept = [];
    for (const entry of entries) {
      const exp = Date.parse(entry.data.expiresAt || 0);
      if (Number.isFinite(exp) && exp <= now) {
        try {
          fs.unlinkSync(entry.filePath);
        } catch {
          // ignore
        }
        continue;
      }
      kept.push(entry);
    }
    for (let i = MAX_UNDO_SNAPSHOTS; i < kept.length; i += 1) {
      try {
        fs.unlinkSync(kept[i].filePath);
      } catch {
        // ignore
      }
    }
  }

  function makeRecoveryInfo(strictResult) {
    let statKey = 'x';
    try {
      const st = fs.statSync(statePath);
      statKey = `${st.mtimeMs}:${st.size}`;
    } catch {
      statKey = 'x';
    }
    const cacheKey = `${statKey}|${strictResult.status}|${strictResult.reason || ''}`;
    if (recoveryCache.has(cacheKey)) return recoveryCache.get(cacheKey);
    const backupPath = backupCorruptFile(statePath);
    const info = {
      reason:
        strictResult.reason ||
        (strictResult.status === 'empty' ? 'state.json 为空文件' : 'state.json 已损坏'),
      backupPath,
      originalPath: statePath,
    };
    recoveryCache.set(cacheKey, info);
    return info;
  }

  function fallbackState() {
    const st = normalizeState({
      version: 1,
      seeded: false,
      revision: 1,
      tokenBudget: DEFAULT_TOKEN_BUDGET,
      globalGroups: [],
      globalEnabledGroupIds: [],
      projects: {},
      managedLayerPaths: [],
    });
    st.revision = 0;
    st.managedLayerPaths = [];
    return st;
  }

  function initializeStateLocked() {
    const sourceCtx = prepareSource(false);
    const seed = normalizeState(buildInitialSeedState(sourceCtx.scan.skills.map((s) => s.name)));
    seed.revision = 1;
    const existingGlobal = readExistingObjectStrict(globalSkillsJsonPath, { backup: true }).data;
    compileGlobal(seed, { existingData: existingGlobal, nameSet: sourceCtx.nameSet });
    finalizeManifest(seed);
    writeJsonAtomic(statePath, seed, { mode: 0o600 });
    lastState = seed;
    return seed;
  }

  function readStateForWriteLocked() {
    const res = readJsonStrict(statePath);
    if (res.status === 'missing') {
      return { initialized: true, state: initializeStateLocked() };
    }
    if (res.status !== 'ok' || !isValidStateData(res.data)) {
      const strict = res.status === 'ok' ? { status: 'corrupt', reason: 'state.json 结构无效' } : res;
      const info = makeRecoveryInfo(strict);
      throw new StoreError('STATE_CORRUPT', `state.json 已损坏，已进入只读恢复模式: ${info.reason}`, {
        backupPath: info.backupPath,
        retryable: false,
      });
    }
    const state = normalizeState(res.data);
    lastState = state;
    return { initialized: false, state };
  }

  function loadStateReadOnlyNoInit() {
    const res = readJsonStrict(statePath);
    if (res.status === 'missing') {
      const sourceCtx = prepareSource(false);
      return normalizeState(buildInitialSeedState(sourceCtx.scan.skills.map((s) => s.name)));
    }
    if (res.status !== 'ok' || !isValidStateData(res.data)) {
      const reason =
        res.status === 'ok' ? 'state.json 结构无效' : res.reason || 'state.json 已损坏';
      throw new StoreError('STATE_CORRUPT', `state.json 已损坏，无法执行操作: ${reason}`, {
        backupPath: null,
        retryable: false,
      });
    }
    return normalizeState(res.data);
  }

  function computeTokenSum(skillNames, tokenMap) {
    let total = 0;
    for (const name of skillNames) {
      total += tokenMap.get(name)?.tokens ?? tokenMap.get(name) ?? 0;
    }
    return total;
  }

  function buildResponseFromState(state, { refresh = false, mode = 'ready', recovery = null } = {}) {
    const sourceCtx = prepareSource(refresh);
    const { scan, nameSet, tokenMap } = sourceCtx;
    const { skills, sourceExists, sourceError } = scan;
    const legacySkills = scanLegacySkills(nameSet);
    const trashItems = listTrashItems({ cleanup: mode === 'ready' });
    const globalEnabledIdSet = new Set(state.globalEnabledGroupIds);
    const globalEnabledSkillSet = new Set();
    const skillGroupsMap = new Map();
    const usedByProjectCount = new Map();
    for (const cfg of Object.values(state.projects || {})) {
      for (const gid of dedupePreserveOrder(cfg?.enabledGlobalGroupIds)) {
        usedByProjectCount.set(gid, (usedByProjectCount.get(gid) || 0) + 1);
      }
    }
    const groupPresentMap = new Map();
    for (const grp of state.globalGroups) {
      const present = uniqueSorted((grp.skills || []).filter((s) => nameSet.has(s)));
      groupPresentMap.set(grp.id, present);
    }
    for (const grp of state.globalGroups) {
      const present = groupPresentMap.get(grp.id) || [];
      for (const s of present) {
        if (!skillGroupsMap.has(s)) skillGroupsMap.set(s, []);
        skillGroupsMap.get(s).push(grp.id);
        if (globalEnabledIdSet.has(grp.id)) globalEnabledSkillSet.add(s);
      }
    }
    const globalGroups = state.globalGroups.map((grp) => {
      const present = groupPresentMap.get(grp.id) || [];
      const missingSkills = (grp.skills || []).filter((s) => !nameSet.has(s));
      const enabled = globalEnabledIdSet.has(grp.id);
      // Net add = what this group contributes beyond the currently globally enabled skill set.
      // For an already-enabled group every present skill is covered, so netAdd is 0.
      const netAddSkills = present.filter((s) => !globalEnabledSkillSet.has(s));
      return {
        id: grp.id,
        name: grp.name,
        description: grp.description,
        color: grp.color,
        skills: (grp.skills || []).slice(),
        enabled,
        skillCount: present.length,
        missingCount: missingSkills.length,
        missingSkills,
        tokens: computeTokenSum(present, tokenMap),
        netAddCount: netAddSkills.length,
        netAddTokens: computeTokenSum(netAddSkills, tokenMap),
        usedByProjectCount: usedByProjectCount.get(grp.id) || 0,
        updatedAt: grp.updatedAt,
      };
    });

    const enrichedSkills = skills.map((s) => ({
      ...s,
      groupIds: (skillGroupsMap.get(s.name) || []).slice(),
      isGlobalEnabled: globalEnabledSkillSet.has(s.name),
    }));
    const ungroupedCount = enrichedSkills.filter((s) => s.groupIds.length === 0).length;
    const invalidCount = enrichedSkills.filter((s) => !s.valid).length;
    const globalEnabledCount = globalEnabledSkillSet.size;
    const globalEnabledTokens = computeTokenSum(globalEnabledSkillSet, tokenMap);

    let missingRefCount = globalGroups.reduce((acc, g) => acc + g.missingCount, 0);
    for (const cfg of Object.values(state.projects || {})) {
      for (const eg of cfg?.exclusiveGroups || []) {
        for (const s of eg.skills || []) {
          if (!nameSet.has(s)) missingRefCount += 1;
        }
      }
    }

    const extGlobal = inspectExternalSkillsJson(globalSkillsJsonPath, state.managedLayerPaths, 'global');
    const discovered = discoverProjects(state);
    const projects = discovered.map((proj) => {
      const key = findStateProjectKey(state, proj.path);
      const cfg = key ? state.projects[key] : null;
      const enabledGlobalGroupIds = cfg ? dedupePreserveOrder(cfg.enabledGlobalGroupIds) : [];
      const exclusiveGroups = (cfg ? cfg.exclusiveGroups || [] : []).map((eg) => {
        const present = uniqueSorted((eg.skills || []).filter((s) => nameSet.has(s)));
        const missingSkills = (eg.skills || []).filter((s) => !nameSet.has(s));
        return {
          id: eg.id,
          name: eg.name,
          description: eg.description,
          color: eg.color,
          enabled: eg.enabled !== false,
          skills: (eg.skills || []).slice(),
          skillCount: present.length,
          missingCount: missingSkills.length,
          missingSkills,
          tokens: computeTokenSum(present, tokenMap),
          updatedAt: eg.updatedAt,
        };
      });

      const overlaySet = new Set();
      for (const gid of enabledGlobalGroupIds) {
        for (const s of groupPresentMap.get(gid) || []) overlaySet.add(s);
      }
      const overlayOnly = new Set();
      const overlayOverlap = new Set();
      for (const s of overlaySet) {
        if (globalEnabledSkillSet.has(s)) overlayOverlap.add(s);
        else overlayOnly.add(s);
      }
      const s1 = new Set([...globalEnabledSkillSet, ...overlaySet]);
      const exclusiveSet = new Set();
      for (const eg of exclusiveGroups) {
        if (!eg.enabled) continue;
        for (const s of eg.skills || []) {
          if (nameSet.has(s)) exclusiveSet.add(s);
        }
      }
      const exclusiveOnly = new Set();
      const exclusiveOverlap = new Set();
      for (const s of exclusiveSet) {
        if (s1.has(s)) exclusiveOverlap.add(s);
        else exclusiveOnly.add(s);
      }
      const s2 = new Set([...s1, ...exclusiveSet]);
      const projectAddedSet = new Set([...overlaySet, ...exclusiveSet]);
      const extProj = inspectExternalSkillsJson(proj.skillsJsonPath, state.managedLayerPaths, 'project');

      return {
        path: proj.path,
        pathKey: proj.pathKey || pathKey(proj.path),
        name: proj.name,
        antigravityProjectName: proj.antigravityProjectName || '',
        discovered: Boolean(proj.discovered),
        manual: Boolean(proj.manual),
        exists: Boolean(proj.exists),
        isGitRepo: Boolean(proj.isGitRepo),
        gitExclude: cfg ? cfg.gitExclude !== false : true,
        gitExcluded: Boolean(proj.gitExcluded),
        skillsJsonPath: proj.skillsJsonPath,
        hasSkillsJson: Boolean(proj.hasSkillsJson),
        enabledGlobalGroupIds,
        exclusiveGroups,
        external: {
          inheritsCount: extProj.externalInheritsCount,
          entriesCount: extProj.entriesCount,
          bypassEntries: extProj.bypassEntries,
        },
        stats: {
          globalCount: globalEnabledSkillSet.size,
          globalTokens: globalEnabledTokens,
          overlayOnlyCount: overlayOnly.size,
          overlayOverlapCount: overlayOverlap.size,
          overlayTokensDelta: computeTokenSum(overlayOnly, tokenMap),
          exclusiveOnlyCount: exclusiveOnly.size,
          exclusiveOverlapCount: exclusiveOverlap.size,
          exclusiveTokensDelta: computeTokenSum(exclusiveOnly, tokenMap),
          overlayCount: projectAddedSet.size,
          mergedCount: s2.size,
          mergedTokens: computeTokenSum(s2, tokenMap),
        },
      };
    });

    return {
      ok: true,
      revision: state.revision,
      mode,
      recovery,
      tokenBudget: state.tokenBudget,
      undoAvailable: mode === 'ready' ? getUndoAvailable() : null,
      paths: {
        sourceSkillsDir,
        sourceConfigPath,
        geminiConfigDir,
        legacySkillsDir,
        layersDir,
        globalSkillsJsonPath,
        statePath,
        trashDir,
      },
      sourceStatus: {
        exists: sourceExists,
        error: sourceError,
        totalSkills: enrichedSkills.length,
        ungroupedCount,
        invalidCount,
        missingRefCount,
        globalEnabledCount,
        globalEnabledTokens,
        externalGlobalInherits: extGlobal.externalInheritsCount,
        externalGlobalEntries: extGlobal.entriesCount,
        bypassEntries: [
          ...extGlobal.bypassEntries,
          ...projects.flatMap((p) => p.external.bypassEntries || []),
        ],
      },
      legacySkills,
      trashItems,
      globalGroups,
      globalEnabledGroupIds: state.globalEnabledGroupIds.slice(),
      projects,
      skills: enrichedSkills,
    };
  }

  function getStateInternal(args = {}) {
    const refresh = Boolean(args?.refresh);
    let res = readJsonStrict(statePath);
    if (res.status === 'missing') {
      const release = acquireLock();
      try {
        res = readJsonStrict(statePath);
        if (res.status === 'missing') {
          const st = initializeStateLocked();
          return buildResponseFromState(st, { refresh });
        }
        if (res.status === 'ok' && isValidStateData(res.data)) {
          const st = normalizeState(res.data);
          lastState = st;
          return buildResponseFromState(st, { refresh });
        }
        const strict = res.status === 'ok' ? { status: 'corrupt', reason: 'state.json 结构无效' } : res;
        const info = makeRecoveryInfo(strict);
        return buildResponseFromState(fallbackState(), {
          refresh,
          mode: 'readonly-recovery',
          recovery: info,
        });
      } finally {
        release();
      }
    }
    if (res.status === 'ok' && isValidStateData(res.data)) {
      const st = normalizeState(res.data);
      lastState = st;
      return buildResponseFromState(st, { refresh });
    }
    const strict = res.status === 'ok' ? { status: 'corrupt', reason: 'state.json 结构无效' } : res;
    const info = makeRecoveryInfo(strict);
    return buildResponseFromState(fallbackState(), {
      refresh,
      mode: 'readonly-recovery',
      recovery: info,
    });
  }

  function loadStateResponseLocked() {
    const res = readJsonStrict(statePath);
    if (res.status === 'missing') {
      return buildResponseFromState(initializeStateLocked());
    }
    if (res.status === 'ok' && isValidStateData(res.data)) {
      const st = normalizeState(res.data);
      lastState = st;
      return buildResponseFromState(st);
    }
    const strict = res.status === 'ok' ? { status: 'corrupt', reason: 'state.json 结构无效' } : res;
    const info = makeRecoveryInfo(strict);
    return buildResponseFromState(fallbackState(), {
      mode: 'readonly-recovery',
      recovery: info,
    });
  }

  function emptyEffects() {
    return { added: [], removed: [], tokensDelta: 0, created: [] };
  }

  function presentSetOf(skills, nameSet) {
    return new Set((skills || []).filter((s) => nameSet.has(s)));
  }

  function globalEnabledSkillSetOf(state, nameSet) {
    const set = new Set();
    const enabledIdSet = new Set(state.globalEnabledGroupIds || []);
    for (const grp of state.globalGroups || []) {
      if (!enabledIdSet.has(grp.id)) continue;
      for (const s of grp.skills || []) {
        if (nameSet.has(s)) set.add(s);
      }
    }
    return set;
  }

  function projectMergedSkillSetOf(state, cfg, nameSet) {
    const set = globalEnabledSkillSetOf(state, nameSet);
    if (!cfg) return set;
    const globalMap = new Map((state.globalGroups || []).map((g) => [g.id, g]));
    for (const gid of dedupePreserveOrder(cfg.enabledGlobalGroupIds)) {
      const grp = globalMap.get(gid);
      if (!grp) continue;
      for (const s of grp.skills || []) {
        if (nameSet.has(s)) set.add(s);
      }
    }
    for (const eg of cfg.exclusiveGroups || []) {
      if (eg.enabled === false) continue;
      for (const s of eg.skills || []) {
        if (nameSet.has(s)) set.add(s);
      }
    }
    return set;
  }

  function createTransactionContext(prevState, nextState, sourceCtx) {
    return {
      prevState,
      nextState,
      sourceCtx,
      warnings: [],
      created: [],
      affectedGroups: new Set(),
      affectedProjects: new Set(),
      compileGlobal: false,
      compileProjects: new Set(),
      afterCompileActions: [],
      netSkillDelta: new Map(),
      defaultLabel: '修改配置',
      forceChanged: false,
      addWarning(message) {
        if (message && !this.warnings.includes(message)) this.warnings.push(message);
      },
      noteSkillDelta(name, delta) {
        this.netSkillDelta.set(name, (this.netSkillDelta.get(name) || 0) + delta);
      },
      noteSetDiff(beforeSet, afterSet) {
        for (const name of afterSet) {
          if (!beforeSet.has(name)) this.noteSkillDelta(name, 1);
        }
        for (const name of beforeSet) {
          if (!afterSet.has(name)) this.noteSkillDelta(name, -1);
        }
      },
      noteMembershipDiff(beforeSkills, afterSkills) {
        const nameSet = this.sourceCtx.nameSet;
        this.noteSetDiff(presentSetOf(beforeSkills, nameSet), presentSetOf(afterSkills, nameSet));
      },
      markProjectCompile(key) {
        if (!key) return;
        this.compileProjects.add(key);
        this.affectedProjects.add(normalizeFsPath(key));
      },
      buildEffects() {
        const tokenMap = this.sourceCtx.tokenMap;
        const added = [];
        const removed = [];
        let tokensDelta = 0;
        for (const [name, delta] of this.netSkillDelta.entries()) {
          if (delta > 0) {
            added.push(name);
            tokensDelta += tokenMap.get(name) || 0;
          } else if (delta < 0) {
            removed.push(name);
            tokensDelta -= tokenMap.get(name) || 0;
          }
        }
        added.sort((a, b) => a.localeCompare(b));
        removed.sort((a, b) => a.localeCompare(b));
        return { added, removed, tokensDelta, created: this.created.slice() };
      },
    };
  }

  function assertIdField(id, label = '分组 ID') {
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      throw new StoreError('VALIDATION', `非法${label}: ${String(id)}`);
    }
    return id;
  }

  function assertHexColor(color) {
    if (typeof color !== 'string' || !HEX_COLOR_RE.test(color.trim())) {
      throw new StoreError('VALIDATION', `非法颜色值（需为 #RRGGBB）: ${String(color)}`);
    }
    return color.trim();
  }

  function assertSkillName(skill) {
    if (typeof skill !== 'string' || !skill.trim()) {
      throw new StoreError('VALIDATION', `非法 Skill 名称: ${String(skill)}`);
    }
    return skill.trim();
  }

  function assertBoolean(value, label) {
    if (typeof value !== 'boolean') {
      throw new StoreError('VALIDATION', `${label} 必须为布尔值`);
    }
    return value;
  }

  function cleanRequiredName(value, label = '分组名称') {
    if (typeof value !== 'string' || !value.trim()) {
      throw new StoreError('VALIDATION', `${label}不能为空`);
    }
    return value.trim();
  }

  function resolveProjectEntry(state, projectPath, { createIfMissing = false } = {}) {
    if (typeof projectPath !== 'string' || !projectPath.trim()) {
      throw new StoreError('VALIDATION', '项目路径不能为空');
    }
    const normPath = normalizeFsPath(projectPath);
    if (!normPath) throw new StoreError('VALIDATION', '无效的项目路径');
    const existingKey = findStateProjectKey(state, normPath);
    if (existingKey) {
      return { key: existingKey, cfg: state.projects[existingKey], created: false, normPath: normalizeFsPath(existingKey) };
    }
    let stat = null;
    try {
      stat = fs.statSync(normPath);
    } catch {
      stat = null;
    }
    if (!createIfMissing) {
      if (!stat || !stat.isDirectory()) {
        throw new StoreError('PROJECT_MISSING', `项目目录不存在: ${normPath}`, { retryable: false });
      }
      return null;
    }
    if (!stat || !stat.isDirectory()) {
      throw new StoreError('PROJECT_MISSING', `项目目录不存在: ${normPath}`, { retryable: false });
    }
    const cfg = {
      name: path.basename(normPath) || normPath,
      manual: false,
      enabledGlobalGroupIds: [],
      gitExclude: true,
      exclusiveGroups: [],
    };
    state.projects[normPath] = cfg;
    return { key: normPath, cfg, created: true, normPath };
  }

  function buildWarningsForSkills(skills, nameSet, ctx) {
    for (const s of skills) {
      if (!nameSet.has(s)) ctx.addWarning(`Skill 不存在于源目录: ${s}`);
    }
  }

  function applySingleOp(state, op, opIndex, ctx, sourceCtx) {
    if (!isPlainObject(op) || typeof op.op !== 'string') {
      throw new StoreError('VALIDATION', `第 ${opIndex} 个操作缺少 op 字段`);
    }
    const { nameSet } = sourceCtx;
    const now = new Date().toISOString();

    switch (op.op) {
      case 'member.set': {
        const scope = op.scope;
        if (scope !== 'global' && scope !== 'project') {
          throw new StoreError('VALIDATION', `member.set 的 scope 非法: ${String(scope)}`);
        }
        assertBoolean(op.present, 'present');
        assertIdField(op.groupId);
        const skill = assertSkillName(op.skill);
        let group;
        let projKey = null;
        if (scope === 'project') {
          const proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
          if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
          projKey = proj.key;
          group = proj.cfg.exclusiveGroups.find((g) => g.id === op.groupId);
          if (!group) throw new StoreError('NOT_FOUND', '未找到该专属分组');
        } else {
          group = state.globalGroups.find((g) => g.id === op.groupId);
          if (!group) throw new StoreError('NOT_FOUND', '未找到该全局分组');
        }
        const has = group.skills.includes(skill);
        if (op.present === has) return;
        const beforeSkills = group.skills.slice();
        const beforePresent = presentSetOf(group.skills, nameSet);
        if (op.present) {
          group.skills = uniqueSorted([...group.skills, skill]);
          buildWarningsForSkills([skill], nameSet, ctx);
        } else {
          group.skills = group.skills.filter((s) => s !== skill);
        }
        group.updatedAt = now;
        const afterPresent = presentSetOf(group.skills, nameSet);
        const presentChanged = !setEquals(beforePresent, afterPresent);
        ctx.noteMembershipDiff(beforeSkills, group.skills);
        ctx.affectedGroups.add(group.id);
        if (scope === 'global') {
          if (presentChanged) {
            ctx.compileGlobal = true;
            for (const [key, cfg] of Object.entries(state.projects || {})) {
              if (dedupePreserveOrder(cfg.enabledGlobalGroupIds).includes(group.id)) {
                ctx.markProjectCompile(key);
              }
            }
          }
        } else {
          ctx.affectedProjects.add(normalizeFsPath(projKey));
          if (presentChanged) ctx.markProjectCompile(projKey);
        }
        return;
      }

      case 'member.bulk': {
        const scope = op.scope;
        if (scope !== 'global' && scope !== 'project') {
          throw new StoreError('VALIDATION', `member.bulk 的 scope 非法: ${String(scope)}`);
        }
        assertIdField(op.groupId);
        if (op.add !== undefined && !Array.isArray(op.add)) {
          throw new StoreError('VALIDATION', 'member.bulk 的 add 必须为数组');
        }
        if (op.remove !== undefined && !Array.isArray(op.remove)) {
          throw new StoreError('VALIDATION', 'member.bulk 的 remove 必须为数组');
        }
        const addSkills = (op.add || []).map(assertSkillName);
        const removeSkills = (op.remove || []).map(assertSkillName);
        let group;
        let projKey = null;
        if (scope === 'project') {
          const proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
          if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
          projKey = proj.key;
          group = proj.cfg.exclusiveGroups.find((g) => g.id === op.groupId);
          if (!group) throw new StoreError('NOT_FOUND', '未找到该专属分组');
        } else {
          group = state.globalGroups.find((g) => g.id === op.groupId);
          if (!group) throw new StoreError('NOT_FOUND', '未找到该全局分组');
        }
        const nextSet = new Set(group.skills);
        for (const s of removeSkills) nextSet.delete(s);
        for (const s of addSkills) nextSet.add(s);
        const nextSkills = uniqueSorted(Array.from(nextSet));
        if (arraysEqual(nextSkills, group.skills)) return;
        const beforeSkills = group.skills.slice();
        const beforePresent = presentSetOf(group.skills, nameSet);
        group.skills = nextSkills;
        group.updatedAt = now;
        for (const s of addSkills) buildWarningsForSkills([s], nameSet, ctx);
        const afterPresent = presentSetOf(group.skills, nameSet);
        const presentChanged = !setEquals(beforePresent, afterPresent);
        ctx.noteMembershipDiff(beforeSkills, group.skills);
        ctx.affectedGroups.add(group.id);
        if (scope === 'global') {
          if (presentChanged) {
            ctx.compileGlobal = true;
            for (const [key, cfg] of Object.entries(state.projects || {})) {
              if (dedupePreserveOrder(cfg.enabledGlobalGroupIds).includes(group.id)) {
                ctx.markProjectCompile(key);
              }
            }
          }
        } else {
          ctx.affectedProjects.add(normalizeFsPath(projKey));
          if (presentChanged) ctx.markProjectCompile(projKey);
        }
        return;
      }

      case 'globalGroup.toggle': {
        assertIdField(op.groupId);
        assertBoolean(op.enabled, 'enabled');
        const group = state.globalGroups.find((g) => g.id === op.groupId);
        if (!group) throw new StoreError('NOT_FOUND', '未找到该全局分组');
        const has = state.globalEnabledGroupIds.includes(op.groupId);
        if (has === op.enabled) return;
        const beforeSet = globalEnabledSkillSetOf(state, nameSet);
        if (op.enabled) {
          state.globalEnabledGroupIds = [...state.globalEnabledGroupIds, op.groupId];
          if (presentSetOf(group.skills, nameSet).size === 0) {
            ctx.addWarning(`分组为空，不会写入 inherits: ${group.name}`);
          }
        } else {
          state.globalEnabledGroupIds = state.globalEnabledGroupIds.filter((id) => id !== op.groupId);
        }
        const afterSet = globalEnabledSkillSetOf(state, nameSet);
        ctx.noteSetDiff(beforeSet, afterSet);
        ctx.affectedGroups.add(op.groupId);
        ctx.compileGlobal = true;
        return;
      }

      case 'globalGroup.reorder': {
        if (!Array.isArray(op.groupIds)) {
          throw new StoreError('VALIDATION', 'globalGroup.reorder 的 groupIds 必须为数组');
        }
        const seen = new Set();
        for (const id of op.groupIds) {
          assertIdField(id);
          if (seen.has(id)) throw new StoreError('VALIDATION', `groupIds 包含重复项: ${id}`);
          seen.add(id);
        }
        const existingIds = state.globalGroups.map((g) => g.id);
        if (seen.size !== existingIds.length || existingIds.some((id) => !seen.has(id))) {
          throw new StoreError('VALIDATION', 'groupIds 必须恰好包含全部现有全局分组 ID');
        }
        const byId = new Map(state.globalGroups.map((g) => [g.id, g]));
        const newGroups = op.groupIds.map((id) => byId.get(id));
        const enabledSet = new Set(state.globalEnabledGroupIds);
        const newEnabledOrder = op.groupIds.filter((id) => enabledSet.has(id));
        const changed =
          !arraysEqual(existingIds, op.groupIds) ||
          !arraysEqual(state.globalEnabledGroupIds, newEnabledOrder);
        if (!changed) return;
        state.globalGroups = newGroups;
        state.globalEnabledGroupIds = newEnabledOrder;
        for (const id of op.groupIds) ctx.affectedGroups.add(id);
        ctx.compileGlobal = true;
        return;
      }

      case 'projectGroup.toggle': {
        const kind = op.kind;
        if (kind !== 'global' && kind !== 'exclusive') {
          throw new StoreError('VALIDATION', `projectGroup.toggle 的 kind 非法: ${String(kind)}`);
        }
        assertIdField(op.groupId);
        assertBoolean(op.enabled, 'enabled');
        let proj;
        if (kind === 'global') {
          const group = state.globalGroups.find((g) => g.id === op.groupId);
          if (!group) throw new StoreError('NOT_FOUND', '未找到该全局分组');
          proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
          if (!proj) {
            if (!op.enabled) return; // already disabled; do not create empty project config
            proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: true });
          }
          const cfg = proj.cfg;
          const has = cfg.enabledGlobalGroupIds.includes(op.groupId);
          if (has === op.enabled) return;
          const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
          if (op.enabled) {
            cfg.enabledGlobalGroupIds = [...cfg.enabledGlobalGroupIds, op.groupId];
            if (presentSetOf(group.skills, nameSet).size === 0) {
              ctx.addWarning(`分组为空，不会生效: ${group.name}`);
            }
          } else {
            cfg.enabledGlobalGroupIds = cfg.enabledGlobalGroupIds.filter((id) => id !== op.groupId);
          }
          const afterMerged = projectMergedSkillSetOf(state, cfg, nameSet);
          ctx.noteSetDiff(beforeMerged, afterMerged);
          ctx.affectedGroups.add(op.groupId);
          ctx.affectedProjects.add(normalizeFsPath(proj.key));
          ctx.compileProjects.add(proj.key);
          return;
        }
        proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
        if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
        const cfg = proj.cfg;
        const grp = cfg.exclusiveGroups.find((g) => g.id === op.groupId);
        if (!grp) throw new StoreError('NOT_FOUND', '未找到该专属分组');
        const current = grp.enabled !== false;
        if (current === op.enabled) return;
        const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
        grp.enabled = op.enabled;
        grp.updatedAt = now;
        if (op.enabled && presentSetOf(grp.skills, nameSet).size === 0) {
          ctx.addWarning(`分组为空，不会生效: ${grp.name}`);
        }
        const afterMerged = projectMergedSkillSetOf(state, cfg, nameSet);
        ctx.noteSetDiff(beforeMerged, afterMerged);
        ctx.affectedGroups.add(op.groupId);
        ctx.affectedProjects.add(normalizeFsPath(proj.key));
        ctx.compileProjects.add(proj.key);
        return;
      }

      case 'group.create': {
        const scope = op.scope;
        if (scope !== 'global' && scope !== 'project') {
          throw new StoreError('VALIDATION', `group.create 的 scope 非法: ${String(scope)}`);
        }
        const name = cleanRequiredName(op.name);
        const description =
          op.description === undefined
            ? ''
            : typeof op.description === 'string'
              ? op.description
              : (() => {
                  throw new StoreError('VALIDATION', 'description 必须为字符串');
                })();
        const color =
          op.color === undefined || op.color === null
            ? null
            : assertHexColor(op.color);
        if (op.skills !== undefined && !Array.isArray(op.skills)) {
          throw new StoreError('VALIDATION', 'skills 必须为字符串数组');
        }
        const inputSkills = (op.skills || []).map(assertSkillName);
        const skills = uniqueSorted(inputSkills);
        buildWarningsForSkills(skills, nameSet, ctx);

        if (scope === 'project') {
          const proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: true });
          const cfg = proj.cfg;
          const list = cfg.exclusiveGroups;
          const usedIds = new Set(list.map((g) => g.id));
          const id = generateUniqueGroupId(name, 'pgrp', usedIds);
          const chosenColor = color || pickDefaultColor(list.length, 2);
          const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
          const newGroup = {
            id,
            name,
            description,
            color: chosenColor,
            enabled: true,
            skills,
            updatedAt: now,
          };
          list.push(newGroup);
          const afterMerged = projectMergedSkillSetOf(state, cfg, nameSet);
          ctx.noteSetDiff(beforeMerged, afterMerged);
          ctx.affectedGroups.add(id);
          ctx.created.push({
            opIndex,
            groupId: id,
            scope,
            projectPath: normalizeFsPath(proj.key),
          });
          ctx.markProjectCompile(proj.key);
          return;
        }

        const list = state.globalGroups;
        const usedIds = new Set(list.map((g) => g.id));
        const id = generateUniqueGroupId(name, 'grp', usedIds);
        const chosenColor = color || pickDefaultColor(list.length, 0);
        const newGroup = {
          id,
          name,
          description,
          color: chosenColor,
          skills,
          updatedAt: now,
        };
        list.push(newGroup);
        ctx.noteSetDiff(new Set(), presentSetOf(skills, nameSet));
        ctx.affectedGroups.add(id);
        ctx.compileGlobal = true;
        ctx.created.push({
          opIndex,
          groupId: id,
          scope,
          projectPath: null,
        });
        return;
      }

      case 'group.update': {
        const scope = op.scope;
        if (scope !== 'global' && scope !== 'project') {
          throw new StoreError('VALIDATION', `group.update 的 scope 非法: ${String(scope)}`);
        }
        assertIdField(op.groupId);
        let group;
        let projKey = null;
        if (scope === 'project') {
          const proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
          if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
          projKey = proj.key;
          group = proj.cfg.exclusiveGroups.find((g) => g.id === op.groupId);
          if (!group) throw new StoreError('NOT_FOUND', '未找到该专属分组');
        } else {
          group = state.globalGroups.find((g) => g.id === op.groupId);
          if (!group) throw new StoreError('NOT_FOUND', '未找到该全局分组');
        }
        let changed = false;
        if (op.name !== undefined) {
          const cleanName = cleanRequiredName(op.name);
          if (group.name !== cleanName) {
            group.name = cleanName;
            changed = true;
          }
        }
        if (op.description !== undefined) {
          if (typeof op.description !== 'string') {
            throw new StoreError('VALIDATION', 'description 必须为字符串');
          }
          if (group.description !== op.description) {
            group.description = op.description;
            changed = true;
          }
        }
        if (op.color !== undefined) {
          const cleanColor = assertHexColor(op.color);
          if (group.color !== cleanColor) {
            group.color = cleanColor;
            changed = true;
          }
        }
        if (!changed) return;
        group.updatedAt = now;
        ctx.affectedGroups.add(group.id);
        if (scope === 'project' && projKey) ctx.affectedProjects.add(normalizeFsPath(projKey));
        return;
      }

      case 'group.delete': {
        const scope = op.scope;
        if (scope !== 'global' && scope !== 'project') {
          throw new StoreError('VALIDATION', `group.delete 的 scope 非法: ${String(scope)}`);
        }
        assertIdField(op.groupId);
        if (scope === 'project') {
          const proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
          if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
          const cfg = proj.cfg;
          const idx = cfg.exclusiveGroups.findIndex((g) => g.id === op.groupId);
          if (idx < 0) throw new StoreError('NOT_FOUND', '未找到该专属分组');
          const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
          const [removedGroup] = cfg.exclusiveGroups.splice(idx, 1);
          const afterMerged = projectMergedSkillSetOf(state, cfg, nameSet);
          ctx.noteSetDiff(beforeMerged, afterMerged);
          ctx.affectedGroups.add(removedGroup.id);
          ctx.affectedProjects.add(normalizeFsPath(proj.key));
          ctx.markProjectCompile(proj.key);
          return;
        }
        const idx = state.globalGroups.findIndex((g) => g.id === op.groupId);
        if (idx < 0) throw new StoreError('NOT_FOUND', '未找到该全局分组');
        const referencingKeys = [];
        for (const [key, cfg] of Object.entries(state.projects || {})) {
          if (dedupePreserveOrder(cfg.enabledGlobalGroupIds).includes(op.groupId)) referencingKeys.push(key);
        }
        const beforeGlobal = globalEnabledSkillSetOf(state, nameSet);
        const beforeProjSets = new Map();
        for (const key of referencingKeys) {
          beforeProjSets.set(key, projectMergedSkillSetOf(state, state.projects[key], nameSet));
        }
        state.globalGroups.splice(idx, 1);
        state.globalEnabledGroupIds = state.globalEnabledGroupIds.filter((id) => id !== op.groupId);
        for (const cfg of Object.values(state.projects || {})) {
          if (dedupePreserveOrder(cfg.enabledGlobalGroupIds).includes(op.groupId)) {
            cfg.enabledGlobalGroupIds = cfg.enabledGlobalGroupIds.filter((id) => id !== op.groupId);
          }
        }
        const afterGlobal = globalEnabledSkillSetOf(state, nameSet);
        ctx.noteSetDiff(beforeGlobal, afterGlobal);
        for (const key of referencingKeys) {
          const afterProj = projectMergedSkillSetOf(state, state.projects[key], nameSet);
          ctx.noteSetDiff(beforeProjSets.get(key), afterProj);
          ctx.markProjectCompile(key);
        }
        ctx.affectedGroups.add(op.groupId);
        ctx.compileGlobal = true;
        return;
      }

      case 'group.duplicate': {
        const scope = op.scope;
        if (scope !== 'global' && scope !== 'project') {
          throw new StoreError('VALIDATION', `group.duplicate 的 scope 非法: ${String(scope)}`);
        }
        assertIdField(op.groupId);
        let source;
        let projKey = null;
        let list;
        if (scope === 'project') {
          const proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
          if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
          projKey = proj.key;
          list = proj.cfg.exclusiveGroups;
          source = list.find((g) => g.id === op.groupId);
          if (!source) throw new StoreError('NOT_FOUND', '未找到该专属分组');
        } else {
          list = state.globalGroups;
          source = list.find((g) => g.id === op.groupId);
          if (!source) throw new StoreError('NOT_FOUND', '未找到该全局分组');
        }
        const newName =
          op.name === undefined ? `${source.name} 副本` : cleanRequiredName(op.name);
        const usedIds = new Set(list.map((g) => g.id));
        const id = generateUniqueGroupId(newName, scope === 'project' ? 'pgrp' : 'grp', usedIds);
        if (scope === 'project') {
          const cfg = state.projects[projKey];
          const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
          const newGroup = {
            id,
            name: newName,
            description: source.description,
            color: source.color,
            enabled: source.enabled !== false,
            skills: source.skills.slice(),
            updatedAt: now,
          };
          list.push(newGroup);
          const afterMerged = projectMergedSkillSetOf(state, cfg, nameSet);
          ctx.noteSetDiff(beforeMerged, afterMerged);
          ctx.affectedGroups.add(id);
          ctx.created.push({ opIndex, groupId: id, scope, projectPath: normalizeFsPath(projKey) });
          ctx.markProjectCompile(projKey);
          return;
        }
        const newGroup = {
          id,
          name: newName,
          description: source.description,
          color: source.color,
          skills: source.skills.slice(),
          updatedAt: now,
        };
        list.push(newGroup);
        ctx.noteSetDiff(new Set(), presentSetOf(newGroup.skills, nameSet));
        ctx.affectedGroups.add(id);
        ctx.compileGlobal = true;
        ctx.created.push({ opIndex, groupId: id, scope, projectPath: null });
        return;
      }

      case 'group.merge': {
        const scope = op.scope;
        if (scope !== 'global' && scope !== 'project') {
          throw new StoreError('VALIDATION', `group.merge 的 scope 非法: ${String(scope)}`);
        }
        assertIdField(op.sourceGroupId, '源分组 ID');
        assertIdField(op.targetGroupId, '目标分组 ID');
        if (op.sourceGroupId === op.targetGroupId) {
          throw new StoreError('VALIDATION', '源分组与目标分组不能相同');
        }
        if (scope === 'project') {
          const proj = resolveProjectEntry(state, op.projectPath, { createIfMissing: false });
          if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
          const cfg = proj.cfg;
          const srcIdx = cfg.exclusiveGroups.findIndex((g) => g.id === op.sourceGroupId);
          const tgtIdx = cfg.exclusiveGroups.findIndex((g) => g.id === op.targetGroupId);
          if (srcIdx < 0) throw new StoreError('NOT_FOUND', '未找到源分组');
          if (tgtIdx < 0) throw new StoreError('NOT_FOUND', '未找到目标分组');
          const src = cfg.exclusiveGroups[srcIdx];
          const tgt = cfg.exclusiveGroups[tgtIdx];
          const beforeMerged = projectMergedSkillSetOf(state, cfg, nameSet);
          tgt.skills = uniqueSorted([...(tgt.skills || []), ...(src.skills || [])]);
          tgt.enabled = tgt.enabled !== false || src.enabled !== false;
          tgt.updatedAt = now;
          cfg.exclusiveGroups = cfg.exclusiveGroups.filter((g) => g.id !== src.id);
          const afterMerged = projectMergedSkillSetOf(state, cfg, nameSet);
          ctx.noteSetDiff(beforeMerged, afterMerged);
          ctx.affectedGroups.add(src.id);
          ctx.affectedGroups.add(tgt.id);
          ctx.markProjectCompile(proj.key);
          return;
        }
        const srcIdx = state.globalGroups.findIndex((g) => g.id === op.sourceGroupId);
        const tgtIdx = state.globalGroups.findIndex((g) => g.id === op.targetGroupId);
        if (srcIdx < 0) throw new StoreError('NOT_FOUND', '未找到源分组');
        if (tgtIdx < 0) throw new StoreError('NOT_FOUND', '未找到目标分组');
        const src = state.globalGroups[srcIdx];
        const tgt = state.globalGroups[tgtIdx];
        const srcWasEnabled = state.globalEnabledGroupIds.includes(src.id);
        const tgtPresentBefore = presentSetOf(tgt.skills, nameSet);
        const mergedTargetSkills = uniqueSorted([...(tgt.skills || []), ...(src.skills || [])]);
        const tgtPresentAfterMerge = presentSetOf(mergedTargetSkills, nameSet);
        const targetNonEmptyBefore = tgtPresentBefore.size > 0;
        const targetNonEmptyAfter = tgtPresentAfterMerge.size > 0;

        const beforeGlobal = globalEnabledSkillSetOf(state, nameSet);
        const referencingSourceKeys = [];
        const overlayTargetKeys = [];
        for (const [key, cfg] of Object.entries(state.projects || {})) {
          const ids = dedupePreserveOrder(cfg.enabledGlobalGroupIds);
          if (ids.includes(src.id)) referencingSourceKeys.push(key);
          if (ids.includes(tgt.id)) overlayTargetKeys.push(key);
        }
        const affectedKeys = new Set([...referencingSourceKeys, ...overlayTargetKeys]);
        const beforeProjSets = new Map();
        for (const key of affectedKeys) {
          beforeProjSets.set(key, projectMergedSkillSetOf(state, state.projects[key], nameSet));
        }
        tgt.skills = mergedTargetSkills;
        tgt.updatedAt = now;
        state.globalGroups = state.globalGroups.filter((g) => g.id !== src.id);
        const newEnabled = state.globalEnabledGroupIds.filter((id) => id !== src.id);
        if (srcWasEnabled && !newEnabled.includes(tgt.id)) {
          newEnabled.push(tgt.id);
        }
        state.globalEnabledGroupIds = newEnabled;
        for (const key of referencingSourceKeys) {
          const cfg = state.projects[key];
          const ids = dedupePreserveOrder(cfg.enabledGlobalGroupIds);
          cfg.enabledGlobalGroupIds = dedupePreserveOrder(ids.map((id) => (id === src.id ? tgt.id : id)));
        }
        const afterGlobal = globalEnabledSkillSetOf(state, nameSet);
        ctx.noteSetDiff(beforeGlobal, afterGlobal);
        ctx.noteSetDiff(tgtPresentBefore, tgtPresentAfterMerge);
        for (const key of affectedKeys) {
          const cfg = state.projects[key];
          if (!cfg) continue;
          const afterProj = projectMergedSkillSetOf(state, cfg, nameSet);
          ctx.noteSetDiff(beforeProjSets.get(key) || new Set(), afterProj);
          ctx.markProjectCompile(key);
        }
        ctx.affectedGroups.add(src.id);
        ctx.affectedGroups.add(tgt.id);
        ctx.compileGlobal = true;
        return;
      }

      case 'settings.tokenBudget': {
        const n = op.tokenBudget;
        if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) {
          throw new StoreError('VALIDATION', `tokenBudget 必须为正数: ${String(op.tokenBudget)}`);
        }
        const clean = Math.floor(n);
        if (clean <= 0) throw new StoreError('VALIDATION', `tokenBudget 必须为正数: ${String(op.tokenBudget)}`);
        if (state.tokenBudget === clean) return;
        state.tokenBudget = clean;
        ctx.defaultLabel = '更新 Token 预算';
        return;
      }

      default:
        throw new StoreError('VALIDATION', `未知操作: ${op.op}`);
    }
  }

  function applyOpsOnState(state, ops, ctx) {
    if (!Array.isArray(ops)) throw new StoreError('VALIDATION', 'ops 必须是数组');
    for (let i = 0; i < ops.length; i += 1) {
      applySingleOp(state, ops[i], i, ctx, ctx.sourceCtx);
    }
  }

  function commitCompiledState(prevState, nextState, ctx, { undoMeta = null } = {}) {
    const sourceCtx = ctx.sourceCtx || prepareSource(false);
    const { nameSet } = sourceCtx;
    let preGlobal;
    if (ctx.compileGlobal) {
      preGlobal = readExistingObjectStrict(globalSkillsJsonPath, { backup: true }).data;
    }
    const preProjects = new Map();
    for (const rawKey of ctx.compileProjects) {
      const key = findStateProjectKey(nextState, rawKey);
      if (!key) continue;
      const normPath = normalizeFsPath(key);
      let stat = null;
      try {
        stat = fs.statSync(normPath);
      } catch {
        stat = null;
      }
      if (!stat || !stat.isDirectory()) continue;
      const sjPath = path.join(normPath, '.agents', 'skills.json');
      preProjects.set(key, readExistingObjectStrict(sjPath, { backup: true }).data);
    }
    let undoFilePath = null;
    if (undoMeta) {
      fs.mkdirSync(undoDir, { recursive: true, mode: 0o700 });
      undoFilePath = path.join(undoDir, `${undoMeta.token}.json`);
      writeJsonAtomic(undoFilePath, undoMeta, { mode: 0o600 });
    }
    try {
      if (ctx.compileGlobal) {
        compileGlobal(nextState, { existingData: preGlobal, nameSet });
      }
      for (const rawKey of ctx.compileProjects) {
        const key = findStateProjectKey(nextState, rawKey);
        if (!key) continue;
        compileProject(nextState, key, { existingData: preProjects.get(key), nameSet });
      }
      while (ctx.afterCompileActions.length > 0) {
        const action = ctx.afterCompileActions.shift();
        try {
          action();
        } catch (err) {
          throw new StoreError('WRITE_FAILED', `事务收尾失败: ${err?.message || err}`, { retryable: true });
        }
      }
      finalizeManifest(nextState);
      writeJsonAtomic(statePath, nextState, { mode: 0o600 });
    } catch (err) {
      if (undoFilePath) {
        try {
          fs.unlinkSync(undoFilePath);
        } catch {
          // ignore
        }
      }
      if (err instanceof StoreError) throw err;
      throw new StoreError('WRITE_FAILED', `提交事务失败: ${err?.message || err}`, { retryable: true });
    }
    if (undoMeta) pruneUndoFiles();
    lastState = nextState;
    return undoMeta ? { token: undoMeta.token, label: undoMeta.label, expiresAt: undoMeta.expiresAt } : null;
  }

  function buildCachedResult(state, cached) {
    const r = isPlainObject(cached?.result) ? cached.result : {};
    return {
      ok: true,
      dryRun: false,
      revision: Number.isInteger(r.revision)
        ? r.revision
        : Number.isInteger(cached?.revision)
          ? cached.revision
          : state.revision,
      noOp: Boolean(r.noOp),
      effects: isPlainObject(r.effects) ? r.effects : emptyEffects(),
      undo: r.undo || null,
      warnings: Array.isArray(r.warnings) ? r.warnings : [],
      state: buildResponseFromState(state),
    };
  }

  function sanitizeSnapshot(state) {
    const clone = deepClone(state);
    clone.requestCache = [];
    return clone;
  }

  function runWriteTransaction({ label = '', requestId, expectedRevision, mutate }) {
    const release = acquireLock();
    try {
      const { state: prevState } = readStateForWriteLocked();
      if (typeof requestId === 'string' && requestId) {
        const cached = (prevState.requestCache || []).find((e) => e.requestId === requestId);
        if (cached) return buildCachedResult(prevState, cached);
      }
      if (expectedRevision !== undefined && expectedRevision !== null) {
        const exp = Number(expectedRevision);
        if (!Number.isFinite(exp) || exp !== prevState.revision) {
          throw new StoreError(
            'REVISION_CONFLICT',
            `版本冲突：期望版本 ${expectedRevision}，当前版本 ${prevState.revision}`,
            { currentRevision: prevState.revision, retryable: true }
          );
        }
      }
      const sourceCtx = prepareSource(false);
      const nextState = deepClone(prevState);
      const ctx = createTransactionContext(prevState, nextState, sourceCtx);
      mutate(nextState, ctx, prevState);
      const changed = Boolean(ctx.forceChanged) || configSignature(prevState) !== configSignature(nextState);
      if (!changed) {
        return {
          ok: true,
          dryRun: false,
          revision: prevState.revision,
          noOp: true,
          effects: emptyEffects(),
          undo: null,
          warnings: ctx.warnings,
          state: buildResponseFromState(prevState),
        };
      }
      nextState.revision = prevState.revision + 1;
      const effects = ctx.buildEffects();
      const now = new Date();
      const token = crypto.randomBytes(12).toString('hex');
      const expiresAt = new Date(now.getTime() + UNDO_TTL_MS).toISOString();
      const undoLabel = label || ctx.defaultLabel || '修改配置';
      const undoMeta = {
        token,
        label: undoLabel,
        createdAt: now.toISOString(),
        expiresAt,
        baseRevision: prevState.revision,
        resultingRevision: nextState.revision,
        affectedProjects: Array.from(ctx.affectedProjects),
        state: sanitizeSnapshot(prevState),
      };
      const undoInfo = { token, label: undoLabel, expiresAt };
      if (typeof requestId === 'string' && requestId) {
        const cacheEntry = {
          requestId,
          revision: nextState.revision,
          result: {
            revision: nextState.revision,
            noOp: false,
            effects,
            undo: undoInfo,
            warnings: ctx.warnings,
          },
        };
        nextState.requestCache = [...(prevState.requestCache || []), cacheEntry].slice(-MAX_REQUEST_CACHE);
      }
      commitCompiledState(prevState, nextState, ctx, { undoMeta });
      return {
        ok: true,
        dryRun: false,
        revision: nextState.revision,
        noOp: false,
        effects,
        undo: undoInfo,
        warnings: ctx.warnings,
        state: buildResponseFromState(nextState),
      };
    } finally {
      release();
    }
  }

  function runApplyOpsDry(args) {
    const state = loadStateReadOnlyNoInit();
    if (
      args.expectedRevision !== undefined &&
      args.expectedRevision !== null &&
      Number(args.expectedRevision) !== state.revision
    ) {
      throw new StoreError(
        'REVISION_CONFLICT',
        `版本冲突：期望版本 ${args.expectedRevision}，当前版本 ${state.revision}`,
        { currentRevision: state.revision, retryable: true }
      );
    }
    const sourceCtx = prepareSource(false);
    const working = deepClone(state);
    const ctx = createTransactionContext(state, working, sourceCtx);
    applyOpsOnState(working, args.ops, ctx);
    const effects = ctx.buildEffects();
    return {
      ok: true,
      dryRun: true,
      baseRevision: state.revision,
      preview: {
        added: effects.added,
        removed: effects.removed,
        tokensDelta: effects.tokensDelta,
        affectedGroups: Array.from(ctx.affectedGroups).sort((a, b) => a.localeCompare(b)),
        affectedProjects: Array.from(ctx.affectedProjects)
          .map((p) => normalizeFsPath(p))
          .sort((a, b) => a.localeCompare(b)),
        warnings: ctx.warnings,
      },
    };
  }

  function applyOps(args = {}) {
    if (!Array.isArray(args.ops)) {
      throw new StoreError('VALIDATION', 'ops 必须是数组');
    }
    if (args.dryRun) {
      return runApplyOpsDry(args);
    }
    return runWriteTransaction({
      label: typeof args.label === 'string' ? args.label : '',
      requestId: args.requestId,
      expectedRevision: args.expectedRevision,
      mutate: (state, ctx) => applyOpsOnState(state, args.ops, ctx),
    });
  }

  function computeUndoAffectedProjectKeys(curState, restoredState) {
    const keys = new Set();
    const allKeys = new Set([
      ...Object.keys(curState.projects || {}),
      ...Object.keys(restoredState.projects || {}),
    ]);
    const changedGlobalIds = new Set();
    const curG = new Map((curState.globalGroups || []).map((g) => [g.id, g]));
    const resG = new Map((restoredState.globalGroups || []).map((g) => [g.id, g]));
    for (const id of new Set([...curG.keys(), ...resG.keys()])) {
      const a = curG.get(id);
      const b = resG.get(id);
      if (!a || !b || JSON.stringify(a.skills) !== JSON.stringify(b.skills)) changedGlobalIds.add(id);
    }
    for (const key of allKeys) {
      const rKey = findStateProjectKey(restoredState, key);
      if (!rKey) continue;
      const cKey = findStateProjectKey(curState, key);
      const curCfg = cKey ? curState.projects[cKey] : null;
      const resCfg = restoredState.projects[rKey];
      if (!curCfg || JSON.stringify(curCfg) !== JSON.stringify(resCfg)) {
        keys.add(rKey);
        continue;
      }
      const ids = dedupePreserveOrder(resCfg.enabledGlobalGroupIds);
      if (ids.some((id) => changedGlobalIds.has(id))) keys.add(rKey);
    }
    return keys;
  }

  function undo(args = {}) {
    const release = acquireLock();
    try {
      const res = readJsonStrict(statePath);
      if (res.status === 'missing') {
        throw new StoreError('NOT_FOUND', '当前没有可撤销的操作');
      }
      if (res.status !== 'ok' || !isValidStateData(res.data)) {
        const strict = res.status === 'ok' ? { status: 'corrupt', reason: 'state.json 结构无效' } : res;
        const info = makeRecoveryInfo(strict);
        throw new StoreError('STATE_CORRUPT', `state.json 已损坏，无法撤销: ${info.reason}`, {
          backupPath: info.backupPath,
          retryable: false,
        });
      }
      const state = normalizeState(res.data);
      lastState = state;
      const files = listUndoFiles();
      let target = null;
      if (args.token !== undefined && args.token !== null && String(args.token).trim() !== '') {
        const t = String(args.token).trim();
        if (!/^[a-fA-F0-9]{4,128}$/.test(t)) {
          throw new StoreError('NOT_FOUND', '未找到对应的撤销快照');
        }
        target = files.find((f) => f.data.token === t || path.basename(f.filePath) === `${t}.json`) || null;
        if (!target) throw new StoreError('NOT_FOUND', '未找到对应的撤销快照');
      } else {
        target = files.find((f) => f.data.token && f.data.state) || null;
        if (!target) throw new StoreError('NOT_FOUND', '当前没有可撤销的操作');
      }
      const meta = target.data;
      if (!isPlainObject(meta) || !meta.state || !isPlainObject(meta.state)) {
        throw new StoreError('NOT_FOUND', '撤销快照无效');
      }
      const exp = Date.parse(meta.expiresAt || '');
      if (!Number.isFinite(exp) || exp <= Date.now()) {
        try {
          fs.unlinkSync(target.filePath);
        } catch {
          // ignore
        }
        throw new StoreError('UNDO_EXPIRED', '撤销快照已过期', { retryable: false });
      }
      if (args.expectedRevision !== undefined && args.expectedRevision !== null) {
        const expRev = Number(args.expectedRevision);
        if (!Number.isFinite(expRev) || expRev !== state.revision) {
          throw new StoreError(
            'UNDO_CONFLICT',
            `撤销冲突：期望版本 ${args.expectedRevision}，当前版本 ${state.revision}`,
            { currentRevision: state.revision, retryable: true }
          );
        }
      }
      if (meta.resultingRevision !== state.revision) {
        throw new StoreError(
          'UNDO_CONFLICT',
          `撤销冲突：快照之后状态已变更（当前版本 ${state.revision}）`,
          { currentRevision: state.revision, retryable: true }
        );
      }

      const restored = normalizeState(meta.state);
      restored.revision = state.revision + 1;
      restored.requestCache = [];
      // Union manifest so layer files created by the undone transaction get orphan-cleaned.
      const mergedManifest = [];
      const seenManifest = new Set();
      for (const p of [...(restored.managedLayerPaths || []), ...(state.managedLayerPaths || [])]) {
        if (typeof p !== 'string' || !p.trim()) continue;
        const key = canonicalConfigKey(p);
        if (!key || seenManifest.has(key)) continue;
        seenManifest.add(key);
        mergedManifest.push(p);
      }
      restored.managedLayerPaths = mergedManifest;

      const sourceCtx = prepareSource(false);
      const ctx = createTransactionContext(state, restored, sourceCtx);
      ctx.compileGlobal = true;
      const affectedKeys = computeUndoAffectedProjectKeys(state, restored);
      for (const key of affectedKeys) {
        const rKey = findStateProjectKey(restored, key);
        if (rKey) ctx.markProjectCompile(rKey);
      }
      commitCompiledState(state, restored, ctx, { undoMeta: null });
      try {
        fs.unlinkSync(target.filePath);
      } catch {
        // ignore
      }
      const nextUndo = getUndoAvailable();
      return {
        ok: true,
        revision: restored.revision,
        restoredLabel: typeof meta.label === 'string' && meta.label ? meta.label : '撤销操作',
        undo: nextUndo,
        state: buildResponseFromState(restored),
      };
    } finally {
      release();
    }
  }

  function computeAutoClassifyPlan(state, sourceCtx, assignments, { forWrite = false } = {}) {
    const { scan, nameSet } = sourceCtx;
    const assigned = new Set();
    for (const g of state.globalGroups) {
      for (const s of g.skills || []) assigned.add(s);
    }
    const groupMap = new Map(state.globalGroups.map((g) => [g.id, g]));
    const groupIds = new Set(groupMap.keys());
    const ungrouped = scan.skills.filter((s) => !assigned.has(s.name));
    const ungroupedValid = ungrouped.filter((s) => s.valid === true);
    const skippedInvalid = ungrouped
      .filter((s) => s.valid !== true)
      .map((s) => ({ name: s.name, issue: s.issue || '无效 Skill' }));
    const suggestions = ungroupedValid.map((s) => {
      const sug = suggestCategoryForSkill(s.name, s.description, groupIds);
      return {
        name: s.name,
        suggestedGroupId: sug.suggestedGroupId,
        confidence: sug.confidence,
        reason: sug.reason,
      };
    });
    const suggestedCount = suggestions.filter(
      (item) => item.suggestedGroupId && groupIds.has(item.suggestedGroupId)
    ).length;
    const unmatchedCount = ungroupedValid.length - suggestedCount;
    const summary = {
      totalUngrouped: ungrouped.length,
      suggestedCount,
      unmatchedCount,
      invalidCount: skippedInvalid.length,
    };
    if (!forWrite) {
      return { suggestions, skippedInvalid, summary };
    }
    const targetMap = new Map();
    const validUngroupedSet = new Set(ungroupedValid.map((s) => s.name));
    if (Array.isArray(assignments)) {
      for (const assignment of assignments) {
        if (!isPlainObject(assignment)) continue;
        const name = typeof assignment.name === 'string' ? assignment.name.trim() : '';
        const gid = typeof assignment.groupId === 'string' ? assignment.groupId.trim() : '';
        if (!name || !ID_RE.test(gid) || !groupMap.has(gid) || !nameSet.has(name)) continue;
        if (!validUngroupedSet.has(name)) continue;
        targetMap.set(name, gid);
      }
    } else {
      for (const item of suggestions) {
        if (
          item.suggestedGroupId &&
          groupMap.has(item.suggestedGroupId) &&
          item.confidence >= AUTO_CLASSIFY_MIN_CONFIDENCE
        ) {
          targetMap.set(item.name, item.suggestedGroupId);
        }
      }
    }
    return { ungrouped, targetMap, groupMap, skippedInvalid, summary, totalUngrouped: ungrouped.length };
  }

  function autoClassifyUngrouped(args = {}) {
    if (args?.assignments !== undefined && args?.assignments !== null && !Array.isArray(args.assignments)) {
      throw new StoreError('VALIDATION', 'assignments 必须为数组');
    }
    if (args?.dryRun) {
      const state = loadStateReadOnlyNoInit();
      const sourceCtx = prepareSource(false);
      const plan = computeAutoClassifyPlan(state, sourceCtx, args.assignments, { forWrite: false });
      return {
        ok: true,
        dryRun: true,
        suggestions: plan.suggestions,
        skippedInvalid: plan.skippedInvalid,
        summary: plan.summary,
      };
    }
    let classifiedOut = 0;
    let skippedOut = 0;
    const res = runWriteTransaction({
      label: '自动归类未分组 Skill',
      mutate: (state, ctx) => {
        const sourceCtx = ctx.sourceCtx;
        const plan = computeAutoClassifyPlan(state, sourceCtx, args?.assignments, { forWrite: true });
        const now = new Date().toISOString();
        let classified = 0;
        const groupBeforePresent = new Map();
        for (const [name, gid] of plan.targetMap.entries()) {
          const grp = plan.groupMap.get(gid);
          if (!grp || grp.skills.includes(name)) continue;
          if (!groupBeforePresent.has(gid)) {
            groupBeforePresent.set(gid, presentSetOf(grp.skills, sourceCtx.nameSet));
          }
          const beforeSkills = grp.skills.slice();
          grp.skills = uniqueSorted([...grp.skills, name]);
          grp.updatedAt = now;
          classified += 1;
          ctx.noteMembershipDiff(beforeSkills, grp.skills);
          ctx.affectedGroups.add(gid);
        }
        classifiedOut = classified;
        skippedOut = Math.max(0, plan.totalUngrouped - classified);
        if (classified === 0) return;
        ctx.compileGlobal = true;
        for (const gid of groupBeforePresent.keys()) {
          for (const [key, cfg] of Object.entries(state.projects || {})) {
            if (dedupePreserveOrder(cfg.enabledGlobalGroupIds).includes(gid)) {
              ctx.markProjectCompile(key);
            }
          }
        }
      },
    });
    return {
      ok: true,
      dryRun: false,
      classifiedCount: res.noOp ? 0 : classifiedOut,
      skippedCount: res.noOp ? skippedOut : skippedOut,
      undo: res.undo,
      state: res.state,
    };
  }

  function previewCompiledConfig(args = {}) {
    const scope = args.scope;
    if (scope !== 'global' && scope !== 'project') {
      throw new StoreError('VALIDATION', 'scope 必须为 global 或 project');
    }
    const state = loadStateReadOnlyNoInit();
    const sourceCtx = prepareSource(false);
    if (scope === 'global') {
      const targetPath = globalSkillsJsonPath;
      const existing = readExistingObjectStrictPreview(targetPath);
      const managedInherits = computeGlobalManagedInherits(state, sourceCtx.nameSet);
      const merged = mergePreservedSkillsJson(existing.data, managedInherits, state.managedLayerPaths);
      return {
        ok: true,
        targetPath,
        currentJson: existing.existed ? existing.data : null,
        plannedJson: merged.json,
        externalInheritsCount: merged.preservedInherits.length,
        externalEntriesCount: merged.preservedEntries.length,
      };
    }
    if (typeof args.projectPath !== 'string' || !args.projectPath.trim()) {
      throw new StoreError('VALIDATION', '项目预览必须指定 projectPath');
    }
    const normPath = normalizeFsPath(args.projectPath);
    let stat = null;
    try {
      stat = fs.statSync(normPath);
    } catch {
      stat = null;
    }
    if (!stat || !stat.isDirectory()) {
      throw new StoreError('PROJECT_MISSING', `项目目录不存在: ${normPath}`, { retryable: false });
    }
    const key = findStateProjectKey(state, normPath);
    const cfg = key ? state.projects[key] : null;
    const targetPath = path.join(normPath, '.agents', 'skills.json');
    const existing = readExistingObjectStrictPreview(targetPath);
    const managedPlan = cfg
      ? computeProjectManagedPlan(state, cfg, sourceCtx.nameSet)
      : { names: [], entries: [] };
    const manifest = Array.from(
      new Set([
        ...(Array.isArray(state.managedLayerPaths) ? state.managedLayerPaths : []),
        ...collectExpectedLayerPaths(state),
      ])
    );
    const merged = mergePreservedSkillsJson(existing.data, [], manifest, {
      managedEntries: managedPlan.entries,
      managedEntryMatchers: projectManagedEntryMatchers(normPath),
    });
    return {
      ok: true,
      targetPath,
      currentJson: existing.existed ? existing.data : null,
      plannedJson: merged.json,
      externalInheritsCount: merged.preservedInherits.length,
      externalEntriesCount: merged.preservedEntries.length,
      managedSkillCount: managedPlan.names.length,
    };
  }

  function removeLegacyEntry(target, lstat) {
    if (lstat.isSymbolicLink()) {
      try {
        fs.unlinkSync(target);
        return;
      } catch (err) {
        if (err?.code === 'EPERM' || err?.code === 'EISDIR') {
          try {
            fs.rmdirSync(target);
            return;
          } catch (err2) {
            throw err2;
          }
        }
        throw err;
      }
    }
    if (lstat.isDirectory()) {
      fs.rmSync(target, { recursive: true, force: true });
      return;
    }
    fs.unlinkSync(target);
  }

  function movePathSync(src, dest, lst) {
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

  function makeTrashId(name) {
    const safe = String(name).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 64) || 'skill';
    const stamp = Date.now();
    let id = `${stamp}_${safe}`;
    let n = 1;
    while (fs.existsSync(path.join(trashDir, id))) {
      id = `${stamp}_${n}_${safe}`;
      n += 1;
    }
    return id;
  }

  function cleanupLegacySkills(args = {}) {
    const names = Array.isArray(args?.names) ? args.names : [];
    const release = acquireLock();
    try {
      const sourceCtx = prepareSource(false);
      const lowerSource = new Set(Array.from(sourceCtx.nameSet, (s) => s.toLowerCase()));
      listTrashItems({ cleanup: true });
      const removed = [];
      const trashed = [];
      const errors = [];
      const rootResolved = normalizeFsPath(legacySkillsDir);
      const rootCmp = isWindowsLike(rootResolved) ? rootResolved.toLowerCase() : rootResolved;
      const rootPrefix = rootCmp.endsWith(path.sep) ? rootCmp : rootCmp + path.sep;
      for (const rawName of names) {
        let seg;
        try {
          seg = assertSingleSegmentName(rawName);
        } catch (err) {
          errors.push({ name: String(rawName), error: String(err?.message || err) });
          continue;
        }
        const target = normalizeFsPath(path.join(rootResolved, seg));
        const targetCmp = isWindowsLike(target) ? target.toLowerCase() : target;
        if (targetCmp === rootCmp || !targetCmp.startsWith(rootPrefix)) {
          errors.push({ name: seg, error: '路径越界，已拒绝删除' });
          continue;
        }
        let lst = null;
        try {
          lst = fs.lstatSync(target);
        } catch (err) {
          if (err?.code === 'ENOENT') continue;
          errors.push({ name: seg, error: String(err?.message || err) });
          continue;
        }
        const isTemp = /^\.cc-switch-toggle-/i.test(seg);
        const isDup = lowerSource.has(seg.toLowerCase());
        const kind = isTemp ? 'temp' : isDup ? 'duplicate' : 'local-only';
        try {
          if (kind === 'local-only') {
            const now = new Date();
            const trashedAt = now.toISOString();
            const expiresAt = new Date(now.getTime() + TRASH_TTL_MS).toISOString();
            const id = makeTrashId(seg);
            const groupDir = path.join(trashDir, id);
            fs.mkdirSync(groupDir, { recursive: true, mode: 0o700 });
            const payloadPath = path.join(groupDir, 'skill');
            try {
              movePathSync(target, payloadPath, lst);
              writeJsonAtomic(path.join(groupDir, 'metadata.json'), {
                id,
                originalName: seg,
                originalPath: target,
                trashedAt,
                expiresAt,
                kind: 'local-only',
              });
            } catch (err) {
              try {
                fs.rmSync(groupDir, { recursive: true, force: true });
              } catch {
                // ignore
              }
              throw err;
            }
            trashed.push({ name: seg, trashId: id });
          } else {
            removeLegacyEntry(target, lst);
            removed.push(seg);
          }
        } catch (err) {
          errors.push({ name: seg, error: String(err?.message || err) });
        }
      }
      const state = loadStateResponseLocked();
      return { ok: true, removed, trashed, errors, state };
    } finally {
      release();
    }
  }

  function restoreLegacyTrash(args = {}) {
    const release = acquireLock();
    try {
      let id;
      try {
        id = assertSingleSegmentName(args?.id);
      } catch {
        throw new StoreError('NOT_FOUND', '未找到对应的回收站项');
      }
      const groupDir = path.join(trashDir, id);
      const meta = readJsonSafe(path.join(groupDir, 'metadata.json'), null);
      if (!isPlainObject(meta)) throw new StoreError('NOT_FOUND', `未找到回收站项: ${id}`);
      let originalName;
      try {
        originalName = assertSingleSegmentName(meta.originalName);
      } catch {
        throw new StoreError('NOT_FOUND', '回收站元数据无效');
      }
      const payloadPath = path.join(groupDir, 'skill');
      let payloadLstat = null;
      try {
        payloadLstat = fs.lstatSync(payloadPath);
      } catch {
        throw new StoreError('NOT_FOUND', `回收站内容不存在: ${id}`);
      }
      const legacyRoot = normalizeFsPath(legacySkillsDir);
      const destPath = path.join(legacyRoot, originalName);
      let destLstat = null;
      try {
        destLstat = fs.lstatSync(destPath);
      } catch {
        destLstat = null;
      }
      if (destLstat) {
        throw new StoreError('VALIDATION', `目标位置已存在同名项: ${originalName}`, { retryable: false });
      }
      fs.mkdirSync(legacyRoot, { recursive: true });
      movePathSync(payloadPath, destPath, payloadLstat);
      try {
        fs.rmSync(groupDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
      const state = loadStateResponseLocked();
      return { ok: true, restoredName: originalName, state };
    } finally {
      release();
    }
  }

  function previewSkill(args = {}) {
    const seg = assertSingleSegmentName(args?.name);
    const skillMdPath = path.join(sourceSkillsDir, seg, 'SKILL.md');
    let exists = false;
    try {
      exists = fs.statSync(skillMdPath).isFile();
    } catch {
      exists = false;
    }
    if (!exists) {
      return { ok: true, name: seg, exists: false, path: skillMdPath, content: '', truncated: false };
    }
    const raw = fs.readFileSync(skillMdPath, 'utf8');
    const requested = Number(args?.maxChars);
    const maxChars =
      Number.isFinite(requested) && requested > 0
        ? Math.min(PREVIEW_MAX_MAX_CHARS, Math.max(1, Math.floor(requested)))
        : PREVIEW_DEFAULT_MAX_CHARS;
    const truncated = raw.length > maxChars;
    const suffix = '\n\n...(内容过长已截断)';
    let content = raw;
    if (truncated) {
      if (maxChars <= suffix.length) content = raw.slice(0, maxChars);
      else content = raw.slice(0, maxChars - suffix.length) + suffix;
    }
    return { ok: true, name: seg, exists: true, path: skillMdPath, content, truncated };
  }

  function legacyResponseFromResult(res) {
    return { ...res.state, ok: true, revision: res.revision, state: res.state };
  }

  function legacyApplyOps(ops, label) {
    const res = runWriteTransaction({
      label,
      mutate: (state, ctx) => applyOpsOnState(state, ops, ctx),
    });
    return legacyResponseFromResult(res);
  }

  function createGroup(args = {}) {
    const scope = args.scope || 'global';
    const op = {
      op: 'group.create',
      scope,
      projectPath: args.projectPath,
      name: args.name,
      description: args.description === undefined ? '' : args.description,
      color: args.color,
      skills: args.skills || [],
    };
    return legacyApplyOps([op], '新建分组');
  }

  function updateGroup(args = {}) {
    const res = runWriteTransaction({
      label: '更新分组',
      mutate: (state, ctx) => {
        const scope = args.scope || 'global';
        const ops = [];
        const metaOp = { op: 'group.update', scope, projectPath: args.projectPath, groupId: args.groupId };
        if (args.name !== undefined) metaOp.name = args.name;
        if (args.description !== undefined) metaOp.description = args.description;
        if (args.color !== undefined) metaOp.color = args.color;
        ops.push(metaOp);
        if (args.skills !== undefined) {
          if (!Array.isArray(args.skills)) {
            throw new StoreError('VALIDATION', 'skills 必须为字符串数组');
          }
          const nextSkills = args.skills.map(assertSkillName);
          let group = null;
          if (scope === 'project') {
            const proj = resolveProjectEntry(state, args.projectPath, { createIfMissing: false });
            if (!proj) throw new StoreError('NOT_FOUND', '未找到该项目配置');
            assertIdField(args.groupId);
            group = proj.cfg.exclusiveGroups.find((g) => g.id === args.groupId);
            if (!group) throw new StoreError('NOT_FOUND', '未找到该专属分组');
          } else if (scope === 'global') {
            assertIdField(args.groupId);
            group = state.globalGroups.find((g) => g.id === args.groupId);
            if (!group) throw new StoreError('NOT_FOUND', '未找到该全局分组');
          } else {
            throw new StoreError('VALIDATION', `非法 scope: ${String(scope)}`);
          }
          const current = new Set(group.skills);
          const desired = new Set(nextSkills);
          const add = Array.from(desired).filter((s) => !current.has(s));
          const remove = Array.from(current).filter((s) => !desired.has(s));
          if (add.length || remove.length) {
            ops.push({
              op: 'member.bulk',
              scope,
              projectPath: args.projectPath,
              groupId: args.groupId,
              add,
              remove,
            });
          }
        }
        applyOpsOnState(state, ops, ctx);
      },
    });
    return legacyResponseFromResult(res);
  }

  function deleteGroup(args = {}) {
    return legacyApplyOps(
      [{ op: 'group.delete', scope: args.scope || 'global', projectPath: args.projectPath, groupId: args.groupId }],
      '删除分组'
    );
  }

  function toggleGlobalGroup(args = {}) {
    return legacyApplyOps(
      [{ op: 'globalGroup.toggle', groupId: args.groupId, enabled: args.enabled }],
      '开关全局分组'
    );
  }

  function toggleProjectGroup(args = {}) {
    const rawType = args.groupType;
    if (rawType !== 'global' && rawType !== 'exclusive') {
      throw new StoreError('VALIDATION', `groupType 必须为 global 或 exclusive: ${String(rawType)}`);
    }
    return legacyApplyOps(
      [
        {
          op: 'projectGroup.toggle',
          projectPath: args.projectPath,
          kind: rawType,
          groupId: args.groupId,
          enabled: args.enabled,
        },
      ],
      '开关项目分组'
    );
  }

  function addProject(args = {}) {
    const res = runWriteTransaction({
      label: '添加项目',
      mutate: (state, ctx) => {
        if (typeof args.path !== 'string' || !args.path.trim()) {
          throw new StoreError('VALIDATION', '项目路径不能为空');
        }
        const normPath = normalizeFsPath(args.path);
        if (!normPath) throw new StoreError('VALIDATION', '无效的项目路径');
        let stat = null;
        try {
          stat = fs.statSync(normPath);
        } catch {
          stat = null;
        }
        if (!stat) throw new StoreError('PROJECT_MISSING', `目录不存在: ${normPath}`);
        if (!stat.isDirectory()) throw new StoreError('PROJECT_MISSING', `路径不是文件夹: ${normPath}`);
        const cleanName = typeof args.name === 'string' ? args.name.trim() : '';
        const existingKey = findStateProjectKey(state, normPath);
        if (existingKey) {
          const cfg = state.projects[existingKey];
          if (cleanName && cfg.name !== cleanName) cfg.name = cleanName;
          if (!cfg.manual) cfg.manual = true;
        } else {
          state.projects[normPath] = {
            name: cleanName || path.basename(normPath) || normPath,
            manual: true,
            enabledGlobalGroupIds: [],
            gitExclude: true,
            exclusiveGroups: [],
          };
        }
        ctx.affectedProjects.add(normPath);
      },
    });
    return legacyResponseFromResult(res);
  }

  function removeProject(args = {}) {
    const removeSkillsJson = args.removeSkillsJson !== false;
    const res = runWriteTransaction({
      label: removeSkillsJson ? '移除项目并清理配置' : '移除项目（保留图层配置）',
      mutate: (state, ctx) => {
        if (typeof args.path !== 'string' || !args.path.trim()) {
          throw new StoreError('VALIDATION', '项目路径不能为空');
        }
        const normInput = normalizeFsPath(args.path);
        const key = findStateProjectKey(state, normInput);
        if (!key) return;
        const normPath = normalizeFsPath(key);
        const cfg = state.projects[key];
        if (!removeSkillsJson) {
          delete state.projects[key];
          ctx.affectedProjects.add(normPath);
          return;
        }
        cfg.enabledGlobalGroupIds = [];
        cfg.exclusiveGroups = [];
        ctx.forceChanged = true;
        ctx.markProjectCompile(key);
        ctx.afterCompileActions.push(() => {
          delete state.projects[key];
          const projDir = projectLayersDir(normPath);
          if (fs.existsSync(projDir)) {
            try {
              fs.rmSync(projDir, { recursive: true, force: true });
            } catch {
              // ignore
            }
          }
        });
      },
    });
    return legacyResponseFromResult(res);
  }

  function setProjectGitExclude(args = {}) {
    const want = Boolean(args.gitExclude);
    const res = runWriteTransaction({
      label: want ? '开启项目 Git 排除' : '关闭项目 Git 排除',
      mutate: (state, ctx) => {
        if (typeof args.projectPath !== 'string' || !args.projectPath.trim()) {
          throw new StoreError('VALIDATION', '项目路径不能为空');
        }
        const normPath = normalizeFsPath(args.projectPath);
        let stat = null;
        try {
          stat = fs.statSync(normPath);
        } catch {
          stat = null;
        }
        const exists = Boolean(stat && stat.isDirectory());
        if (want && !exists) {
          throw new StoreError('PROJECT_MISSING', `项目目录不存在: ${normPath}`);
        }
        const existingKey = findStateProjectKey(state, normPath);
        if (!existingKey) {
          if (!exists) {
            if (!want) return;
            throw new StoreError('PROJECT_MISSING', `项目目录不存在: ${normPath}`);
          }
          state.projects[normPath] = {
            name: path.basename(normPath) || normPath,
            manual: false,
            enabledGlobalGroupIds: [],
            gitExclude: want,
            exclusiveGroups: [],
          };
          ctx.affectedProjects.add(normPath);
          if (want) ctx.markProjectCompile(normPath);
          return;
        }
        const cfg = state.projects[existingKey];
        const current = cfg.gitExclude !== false;
        if (current === want) return;
        cfg.gitExclude = want;
        if (exists) {
          ctx.markProjectCompile(existingKey);
        } else if (want) {
          throw new StoreError('PROJECT_MISSING', `项目目录不存在: ${normPath}`);
        }
      },
    });
    return legacyResponseFromResult(res);
  }

  function loadOrInitStateCompat() {
    const release = acquireLock();
    try {
      const { state } = readStateForWriteLocked();
      return state;
    } finally {
      release();
    }
  }

  return {
    getState(args = {}) {
      return getStateInternal(args);
    },

    applyOps(args = {}) {
      return applyOps(args);
    },

    undo(args = {}) {
      return undo(args);
    },

    autoClassifyUngrouped(args = {}) {
      return autoClassifyUngrouped(args);
    },

    cleanupLegacySkills(args = {}) {
      return cleanupLegacySkills(args);
    },

    restoreLegacyTrash(args = {}) {
      return restoreLegacyTrash(args);
    },

    previewCompiledConfig(args = {}) {
      return previewCompiledConfig(args);
    },

    previewSkill(args = {}) {
      return previewSkill(args);
    },

    createGroup(args = {}) {
      return createGroup(args);
    },

    updateGroup(args = {}) {
      return updateGroup(args);
    },

    deleteGroup(args = {}) {
      return deleteGroup(args);
    },

    toggleGlobalGroup(args = {}) {
      return toggleGlobalGroup(args);
    },

    addProject(args = {}) {
      return addProject(args);
    },

    removeProject(args = {}) {
      return removeProject(args);
    },

    toggleProjectGroup(args = {}) {
      return toggleProjectGroup(args);
    },

    setProjectGitExclude(args = {}) {
      return setProjectGitExclude(args);
    },

    _internal: {
      loadOrInitState: loadOrInitStateCompat,
      compileGlobal: (state, opts = {}) => {
        const sourceCtx = prepareSource(false);
        const existing = readExistingObjectStrict(globalSkillsJsonPath, { backup: true }).data;
        compileGlobal(state, { existingData: opts.existingData ?? existing, nameSet: sourceCtx.nameSet });
      },
      compileProject: (state, key, opts = {}) => {
        const sourceCtx = prepareSource(false);
        const resolvedKey = findStateProjectKey(state, key) || key;
        let existingData = opts.existingData;
        if (existingData === undefined) {
          const cfg = state.projects?.[resolvedKey];
          if (cfg) {
            const normPath = normalizeFsPath(resolvedKey);
            const sjPath = path.join(normPath, '.agents', 'skills.json');
            try {
              existingData = readExistingObjectStrict(sjPath, { backup: false }).data;
            } catch {
              existingData = {};
            }
          } else {
            existingData = {};
          }
        }
        compileProject(state, resolvedKey, { existingData, nameSet: sourceCtx.nameSet });
      },
      getLastState: () => lastState,
      isManagedLayerPath: (entryPath, manifest) => isManagedLayerPath(entryPath, manifest),
      isLegacyLayerPrefix,
      sourceSkillsDir,
      legacySkillsDir,
      layersDir,
      globalSkillsJsonPath,
      dataDir,
      statePath,
      trashDir,
      undoDir,
      checkSourceConfigNotBypass,
    },
  };
}
