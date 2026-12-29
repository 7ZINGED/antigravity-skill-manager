import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PROJECT_MANAGED_DIR_NAME,
  PROJECT_MANAGED_ENTRY_PATH,
  PROJECT_MANAGED_MANIFEST,
} from './constants.mjs';
import {
  StoreError,
  assertSingleSegmentName,
  isPlainObject,
  isWindowsLike,
  normalizeSlashes,
  readJsonSafe,
  removePathSafely,
  uniqueSorted,
  writeJsonAtomic,
} from './fs-utils.mjs';

export function projectManagedEntryMatchers(normProjectPath) {
  const abs = normalizeSlashes(path.join(normProjectPath, '.agents', PROJECT_MANAGED_DIR_NAME));
  return [PROJECT_MANAGED_ENTRY_PATH, abs];
}

export function normalizeEntryPathForCompare(rawPath) {
  let s = normalizeSlashes(String(rawPath || '').trim());
  if (!s) return '';
  while (s.startsWith('./')) s = s.slice(2);
  s = s.replace(/\/+$/, '');
  return isWindowsLike(s) ? s.toLowerCase() : s;
}

export function isManagedProjectEntry(entryPath, matchers) {
  if (!entryPath || typeof entryPath !== 'string') return false;
  const norm = normalizeEntryPathForCompare(entryPath);
  if (!norm) return false;
  return (matchers || []).some((m) => normalizeEntryPathForCompare(m) === norm);
}

export function skillTreeSignature(rootDir) {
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

export function syncProjectManagedSkills(sourceSkillsDir, normProjectPath, names) {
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
    let cleanName;
    try {
      cleanName = assertSingleSegmentName(name);
    } catch {
      throw new StoreError('VALIDATION', `非法 Skill 目录名: ${String(name)}`);
    }
    if (cleanName !== name || cleanName.startsWith('.')) {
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
