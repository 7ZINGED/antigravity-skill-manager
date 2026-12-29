import fs from 'node:fs';
import path from 'node:path';
import { TRASH_TTL_MS } from './constants.mjs';
import {
  StoreError,
  assertSingleSegmentName,
  isPlainObject,
  isWindowsLike,
  movePathSync,
  normalizeFsPath,
  readJsonSafe,
  removePathSafely,
  writeJsonAtomic,
} from './fs-utils.mjs';

export function createLegacyManager({
  trashDir,
  legacySkillsDir,
  acquireLock,
  prepareSource,
  loadStateResponseLocked,
}) {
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
            removePathSafely(target);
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

  return { listTrashItems, cleanupLegacySkills, restoreLegacyTrash };
}
