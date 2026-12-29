import fs from 'node:fs';
import path from 'node:path';
import { MAX_UNDO_SNAPSHOTS } from './constants.mjs';
import { dedupePreserveOrder, deepClone, isPlainObject, readJsonStrict, writeJsonAtomic } from './fs-utils.mjs';
import { findStateProjectKey } from './state-model.mjs';

export function sanitizeSnapshot(state) {
  const clone = deepClone(state);
  clone.requestCache = [];
  return clone;
}

export function computeUndoAffectedProjectKeys(curState, restoredState) {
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

export function createUndoManager({ undoDir }) {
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
      const ra = Number.isInteger(a.data.resultingRevision) ? a.data.resultingRevision : 0;
      const rb = Number.isInteger(b.data.resultingRevision) ? b.data.resultingRevision : 0;
      if (rb !== ra) return rb - ra;
      const ta = Date.parse(a.data.createdAt || 0) || 0;
      const tb = Date.parse(b.data.createdAt || 0) || 0;
      return tb - ta;
    });
    return entries;
  }

  function listActiveUndoFiles() {
    const now = Date.now();
    return listUndoFiles().filter((entry) => {
      const d = entry.data;
      if (!d.token || !d.expiresAt || !d.state || !isPlainObject(d.state)) return false;
      const exp = Date.parse(d.expiresAt);
      return Number.isFinite(exp) && exp > now;
    });
  }

  function listUndoHistory() {
    return listActiveUndoFiles()
      .slice(0, MAX_UNDO_SNAPSHOTS)
      .map((entry) => {
        const d = entry.data;
        return {
          token: d.token,
          label: typeof d.label === 'string' && d.label ? d.label : '修改配置',
          createdAt: typeof d.createdAt === 'string' ? d.createdAt : '',
          expiresAt: d.expiresAt,
          baseRevision: Number.isInteger(d.baseRevision) ? d.baseRevision : 1,
          resultingRevision: Number.isInteger(d.resultingRevision) ? d.resultingRevision : 1,
          affectedProjectsCount: Array.isArray(d.affectedProjects) ? d.affectedProjects.length : 0,
        };
      });
  }

  function getUndoAvailable() {
    return listUndoHistory()[0] || null;
  }

  function reanchorSnapshotRevision(fileEntry, newRevision) {
    if (!fileEntry || !isPlainObject(fileEntry.data)) return;
    fileEntry.data.resultingRevision = newRevision;
    writeJsonAtomic(fileEntry.filePath, fileEntry.data, { mode: 0o600 });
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

  return {
    listUndoFiles,
    listActiveUndoFiles,
    listUndoHistory,
    getUndoAvailable,
    reanchorSnapshotRevision,
    pruneUndoFiles,
    sanitizeSnapshot,
    computeUndoAffectedProjectKeys,
  };
}
