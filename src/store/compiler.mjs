import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_MANAGED_DIR_NAME, PROJECT_MANAGED_ENTRY_PATH } from './constants.mjs';
import {
  StoreError,
  backupCorruptFile,
  dedupePreserveOrder,
  isPlainObject,
  normalizeFsPath,
  pathKey,
  projectHash,
  readJsonSafe,
  readJsonStrict,
  toAntigravityConfigPath,
  uniqueSorted,
  writeJsonAtomic,
} from './fs-utils.mjs';
import { syncGitExclude } from './git-exclude.mjs';
import {
  isManagedProjectEntry,
  projectManagedEntryMatchers,
  syncProjectManagedSkills,
} from './project-sync.mjs';
import { findStateProjectKey } from './state-model.mjs';

export function createConfigCompiler({
  homeDir,
  sourceSkillsDir,
  sourceConfigPath,
  layersDir,
  globalSkillsJsonPath,
}) {
  function canonicalConfigKey(entryPath) {
    return pathKey(expandConfigPathToAbs(entryPath));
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

  function buildLayerData(presentSkills) {
    const clean = uniqueSorted(presentSkills);
    if (clean.length === 0) return { entries: [] };
    return { entries: [{ path: sourceConfigPath, include_only: clean }] };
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
        !(item && typeof item === 'object' && isManagedProjectEntry(item.path, managedEntryMatchers))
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
    try {
      return readExistingObjectStrict(filePath, { backup: false });
    } catch (err) {
      if (err instanceof StoreError && err.code === 'PARSE_ERROR') {
        throw new StoreError('PARSE_ERROR', err.message, { backupPath: null, retryable: false });
      }
      throw err;
    }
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
    syncProjectManagedSkills(sourceSkillsDir, normPath, managedPlan.names);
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

  function inspectExternalSkillsJsonData(parsed, targetPath, manifest, scope) {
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

  function inspectExternalSkillsJson(targetPath, manifest, scope) {
    return inspectExternalSkillsJsonData(readJsonSafe(targetPath, null), targetPath, manifest, scope);
  }

  function previewCompiledConfig(args, { loadStateReadOnlyNoInit, prepareSource }) {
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

  return {
    canonicalConfigKey,
    expandConfigPathToAbs,
    isManagedLayerPath,
    projectLayersDir,
    collectExpectedLayerPaths,
    mergePreservedSkillsJson,
    readExistingObjectStrict,
    compileGlobal,
    compileProject,
    finalizeManifest,
    inspectExternalSkillsJsonData,
    inspectExternalSkillsJson,
    previewCompiledConfig,
  };
}
