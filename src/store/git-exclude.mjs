import fs from 'node:fs';
import path from 'node:path';
import {
  EXCLUDE_BLOCK_END,
  EXCLUDE_BLOCK_START,
  EXCLUDE_MANAGED_DIR_MARKER,
  EXCLUDE_MARKER,
} from './constants.mjs';
import { StoreError, normalizeFsPath, writeTextAtomic } from './fs-utils.mjs';

function isExcludeMarkerLine(rawLine, marker) {
  const t = String(rawLine || '').trim();
  const bare = marker.replace(/\/+$/, '');
  return t === marker || t === bare || t === `/${bare}` || t === `/${marker}`;
}

export function isGitExcludedContent(content) {
  const lines = String(content || '').split(/\r?\n/);
  let hasSkillsJson = false;
  let hasManagedDir = false;
  for (const line of lines) {
    if (isExcludeMarkerLine(line, EXCLUDE_MARKER)) hasSkillsJson = true;
    if (isExcludeMarkerLine(line, EXCLUDE_MANAGED_DIR_MARKER)) hasManagedDir = true;
  }
  return hasSkillsJson && hasManagedDir;
}

export function isGitExcludedFromFile(excludeFile) {
  if (!excludeFile) return false;
  try {
    return isGitExcludedContent(fs.readFileSync(excludeFile, 'utf8'));
  } catch {
    return false;
  }
}

export async function isGitExcludedFromFileAsync(excludeFile) {
  if (!excludeFile) return false;
  try {
    return isGitExcludedContent(await fs.promises.readFile(excludeFile, 'utf8'));
  } catch {
    return false;
  }
}

function parseGitDirPointer(normPath, content) {
  const m = content.match(/^gitdir:\s*(.+)$/im);
  return m ? path.resolve(normPath, m[1].trim()) : null;
}

function resolveCommonDirTarget(gitDir, rawCommon) {
  const rel = String(rawCommon || '').trim();
  return rel ? path.resolve(gitDir, rel) : null;
}

export async function resolveGitExcludeFileAsync(projectPath) {
  const normPath = normalizeFsPath(projectPath);
  if (!normPath) return null;
  const dotGit = path.join(normPath, '.git');
  let stat;
  try {
    stat = await fs.promises.stat(dotGit);
  } catch {
    return null;
  }
  if (stat.isDirectory()) {
    return path.join(dotGit, 'info', 'exclude');
  }
  if (stat.isFile()) {
    try {
      const content = await fs.promises.readFile(dotGit, 'utf8');
      const gitDir = parseGitDirPointer(normPath, content);
      if (!gitDir) return null;
      let gitStat;
      try {
        gitStat = await fs.promises.stat(gitDir);
      } catch {
        return null;
      }
      if (!gitStat.isDirectory()) return null;
      let commonDir = gitDir;
      const commonDirFile = path.join(gitDir, 'commondir');
      try {
        const resolvedCommon = resolveCommonDirTarget(gitDir, await fs.promises.readFile(commonDirFile, 'utf8'));
        if (resolvedCommon) {
          const commonStat = await fs.promises.stat(resolvedCommon);
          if (commonStat.isDirectory()) commonDir = resolvedCommon;
          else return null;
        }
      } catch {
        // No commondir or unreadable: fall back to gitDir
      }
      return path.join(commonDir, 'info', 'exclude');
    } catch {
      return null;
    }
  }
  return null;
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
      const gitDir = parseGitDirPointer(normPath, content);
      if (!gitDir) return null;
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
        const resolvedCommon = resolveCommonDirTarget(gitDir, fs.readFileSync(commonDirFile, 'utf8'));
        if (resolvedCommon) {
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

export function isGitExcluded(projectPath) {
  return isGitExcludedFromFile(resolveGitExcludeFile(projectPath));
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
