import fs from 'node:fs';
import path from 'node:path';
import { MAX_UNDO_SNAPSHOTS } from './constants.mjs';
import { dedupePreserveOrder, deepClone, isPlainObject, readJsonStrict } from './fs-utils.mjs';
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

  return {
    listUndoFiles,
    getUndoAvailable,
    pruneUndoFiles,
    sanitizeSnapshot,
    computeUndoAffectedProjectKeys,
  };
}
