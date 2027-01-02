import fs from 'node:fs';
import path from 'node:path';
import {
  EXCLUDE_BLOCK_END,
  EXCLUDE_BLOCK_START,
  PROJECT_MANAGED_DIR_NAME,
  PROJECT_MANAGED_MANIFEST,
} from './constants.mjs';
import {
  normalizeFsPath,
  pathKey,
  toAntigravityConfigPath,
  writeJsonAtomic,
} from './fs-utils.mjs';
import { resolveGitExcludeFile, syncGitExclude } from './git-exclude.mjs';
import {
  projectManagedEntryMatchers,
  syncProjectManagedSkills,
} from './project-sync.mjs';

function hasManagedGitExcludeBlock(projectPath) {
  const excludeFile = resolveGitExcludeFile(projectPath);
  if (!excludeFile) return false;
  let content = '';
  try {
    content = fs.readFileSync(excludeFile, 'utf8');
  } catch {
    return false;
  }
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === EXCLUDE_BLOCK_START) {
      for (let j = i + 1; j < lines.length; j += 1) {
        if (lines[j].trim() === EXCLUDE_BLOCK_END) return true;
      }
    }
  }
  return false;
}

function collectAllProjectEntries(state, discoveredProjects = []) {
  const byKey = new Map();
  const add = (rawPath, name = '') => {
    const norm = normalizeFsPath(rawPath);
    if (!norm) return;
    const pk = pathKey(norm);
    if (!pk || byKey.has(pk)) return;
    byKey.set(pk, { path: norm, name: name || path.basename(norm) || norm });
  };
  for (const proj of discoveredProjects) {
    add(proj?.path, proj?.name);
  }
  for (const [projPath, cfg] of Object.entries(state?.projects || {})) {
    add(projPath, cfg?.name);
  }
  return Array.from(byKey.values());
}

function collectManagedManifest(state, compiler) {
  return Array.from(
    new Set([
      ...(Array.isArray(state?.managedLayerPaths) ? state.managedLayerPaths : []),
      ...compiler.collectExpectedLayerPaths(state || { globalGroups: [], projects: {} }),
    ])
  );
}

function listManagedLayerFiles(layersDir, homeDir, compiler, manifest) {
  const files = [];
  const checkDir = (dir) => {
    if (!fs.existsSync(dir)) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const abs = path.join(dir, entry.name);
      const cfgPath = toAntigravityConfigPath(abs, homeDir);
      if (compiler.isManagedLayerPath(cfgPath, manifest)) {
        files.push(abs);
      }
    }
  };
  checkDir(layersDir);
  const projectsRoot = path.join(layersDir, 'projects');
  if (fs.existsSync(projectsRoot)) {
    let subdirs = [];
    try {
      subdirs = fs.readdirSync(projectsRoot, { withFileTypes: true });
    } catch {
      subdirs = [];
    }
    for (const sub of subdirs) {
      if (!sub.isDirectory()) continue;
      checkDir(path.join(projectsRoot, sub.name));
    }
  }
  return files;
}

function countManagedSkillCopies(managedDir) {
  if (!fs.existsSync(managedDir)) return { exists: false, count: 0 };
  try {
    const lst = fs.lstatSync(managedDir);
    if (lst.isSymbolicLink() || !lst.isDirectory()) return { exists: true, count: 0 };
    const count = fs
      .readdirSync(managedDir)
      .filter((name) => name !== PROJECT_MANAGED_MANIFEST && !name.startsWith('.sm-tmp-')).length;
    return { exists: true, count };
  } catch {
    return { exists: false, count: 0 };
  }
}

function hasSymlinkHazard(normPath) {
  const agentsDir = path.join(normPath, '.agents');
  for (const candidate of [
    agentsDir,
    path.join(agentsDir, 'skills.json'),
    path.join(agentsDir, PROJECT_MANAGED_DIR_NAME),
  ]) {
    try {
      if (fs.lstatSync(candidate).isSymbolicLink()) return candidate;
    } catch (err) {
      if (err?.code !== 'ENOENT') return candidate;
    }
  }
  return null;
}

function tryRmdirIfEmpty(dirPath) {
  try {
    if (fs.existsSync(dirPath) && fs.readdirSync(dirPath).length === 0) {
      fs.rmdirSync(dirPath);
    }
  } catch {
    // Keep non-empty or busy directories untouched.
  }
}

export function planManagedRollback({ state, paths, compiler, discoveredProjects = [] }) {
  const warnings = [];
  const manifest = collectManagedManifest(state, compiler);
  const managedLayerFiles = listManagedLayerFiles(paths.layersDir, paths.homeDir, compiler, manifest);

  let globalInfo = {
    skillsJsonPath: paths.globalSkillsJsonPath,
    existed: false,
    managedInheritsCount: 0,
    preservedInheritsCount: 0,
    preservedEntriesCount: 0,
    willDeleteSkillsJson: false,
    willUpdateSkillsJson: false,
    managedLayerFilesCount: managedLayerFiles.length,
    parseError: '',
  };
  try {
    const existing = compiler.readExistingObjectStrict(paths.globalSkillsJsonPath, { backup: false });
    const merged = compiler.mergePreservedSkillsJson(existing.data, [], manifest);
    const prevInheritsLen = Array.isArray(existing.data?.inherits) ? existing.data.inherits.length : 0;
    const removedInherits = Math.max(0, prevInheritsLen - merged.preservedInherits.length);
    const hasRemainingKeys = Object.keys(merged.json).length > 0;
    globalInfo = {
      ...globalInfo,
      existed: existing.existed,
      managedInheritsCount: removedInherits,
      preservedInheritsCount: merged.preservedInherits.length,
      preservedEntriesCount: merged.preservedEntries.length,
      willDeleteSkillsJson: existing.existed && removedInherits > 0 && !hasRemainingKeys,
      willUpdateSkillsJson: existing.existed && removedInherits > 0 && hasRemainingKeys,
    };
  } catch (err) {
    globalInfo.parseError = String(err?.message || err);
    warnings.push(`全局 skills.json 解析异常，跳过自动改写：${globalInfo.parseError}`);
  }

  const projects = [];
  let managedSkillCopies = 0;
  let gitExcludeBlocks = 0;
  let projectSkillsJsonTouched = 0;

  for (const proj of collectAllProjectEntries(state, discoveredProjects)) {
    let exists = false;
    try {
      exists = fs.statSync(proj.path).isDirectory();
    } catch {
      exists = false;
    }
    if (!exists) continue;
    const hazard = hasSymlinkHazard(proj.path);
    if (hazard) {
      warnings.push(`项目「${proj.name}」存在符号链接风险（${hazard}），已跳过自动清理`);
      projects.push({
        path: proj.path,
        name: proj.name,
        unsafeSymlink: true,
        hasManagedDir: false,
        managedSkillCopies: 0,
        willDeleteSkillsJson: false,
        willUpdateSkillsJson: false,
        preservedExternalCount: 0,
        hasGitExcludeBlock: false,
      });
      continue;
    }
    const agentsDir = path.join(proj.path, '.agents');
    const managedDir = path.join(agentsDir, PROJECT_MANAGED_DIR_NAME);
    const skillsJsonPath = path.join(agentsDir, 'skills.json');
    const copies = countManagedSkillCopies(managedDir);
    const hasGitBlock = hasManagedGitExcludeBlock(proj.path);

    let willDeleteSkillsJson = false;
    let willUpdateSkillsJson = false;
    let preservedExternalCount = 0;
    try {
      const existing = compiler.readExistingObjectStrict(skillsJsonPath, { backup: false });
      const merged = compiler.mergePreservedSkillsJson(existing.data, [], manifest, {
        managedEntryMatchers: projectManagedEntryMatchers(proj.path),
      });
      const prevInherits = Array.isArray(existing.data?.inherits) ? existing.data.inherits.length : 0;
      const prevEntries = Array.isArray(existing.data?.entries) ? existing.data.entries.length : 0;
      const removed =
        Math.max(0, prevInherits - merged.preservedInherits.length) +
        Math.max(0, prevEntries - merged.preservedEntries.length);
      preservedExternalCount = merged.preservedInherits.length + merged.preservedEntries.length;
      const hasRemaining = Object.keys(merged.json).length > 0;
      willDeleteSkillsJson = existing.existed && removed > 0 && !hasRemaining;
      willUpdateSkillsJson = existing.existed && removed > 0 && hasRemaining;
    } catch (err) {
      warnings.push(`项目「${proj.name}」skills.json 解析异常，跳过改写：${err?.message || err}`);
    }

    const touched = copies.exists || willDeleteSkillsJson || willUpdateSkillsJson || hasGitBlock;
    if (!touched) continue;
    managedSkillCopies += copies.count;
    if (hasGitBlock) gitExcludeBlocks += 1;
    if (willDeleteSkillsJson || willUpdateSkillsJson) projectSkillsJsonTouched += 1;
    projects.push({
      path: proj.path,
      name: proj.name,
      unsafeSymlink: false,
      hasManagedDir: copies.exists,
      managedSkillCopies: copies.count,
      willDeleteSkillsJson,
      willUpdateSkillsJson,
      preservedExternalCount,
      hasGitExcludeBlock: hasGitBlock,
    });
  }

  const hasChanges =
    globalInfo.willDeleteSkillsJson ||
    globalInfo.willUpdateSkillsJson ||
    managedLayerFiles.length > 0 ||
    projects.some((p) => !p.unsafeSymlink);

  return {
    ok: true,
    dryRun: true,
    hasChanges,
    global: globalInfo,
    projects,
    totals: {
      projectsAffected: projects.filter((p) => !p.unsafeSymlink).length,
      managedSkillCopies,
      managedLayerFiles: managedLayerFiles.length,
      gitExcludeBlocks,
      projectSkillsJsonTouched,
    },
    warnings,
  };
}

export function executeManagedRollback({ state, paths, compiler, discoveredProjects = [] }) {
  const plan = planManagedRollback({ state, paths, compiler, discoveredProjects });
  const warnings = [...plan.warnings];
  const manifest = collectManagedManifest(state, compiler);
  const summary = {
    projectsCleaned: 0,
    managedSkillCopiesRemoved: 0,
    managedLayerFilesRemoved: 0,
    gitExcludeBlocksRemoved: 0,
    globalSkillsJsonAction: 'none',
    projectSkillsJsonUpdated: 0,
    projectSkillsJsonDeleted: 0,
  };

  // 1. Global skills.json (preserve any external inherits/entries/extra keys).
  if (plan.global.willDeleteSkillsJson || plan.global.willUpdateSkillsJson) {
    try {
      const existing = compiler.readExistingObjectStrict(paths.globalSkillsJsonPath, { backup: true });
      const merged = compiler.mergePreservedSkillsJson(existing.data, [], manifest);
      if (Object.keys(merged.json).length > 0) {
        writeJsonAtomic(paths.globalSkillsJsonPath, merged.json);
        summary.globalSkillsJsonAction = 'updated';
      } else if (existing.existed) {
        fs.unlinkSync(paths.globalSkillsJsonPath);
        summary.globalSkillsJsonAction = 'deleted';
      }
    } catch (err) {
      warnings.push(`全局 skills.json 回滚失败：${err?.message || err}`);
    }
  }

  // 2. Managed layer files only (never touch user-authored files like team.json).
  const layerFiles = listManagedLayerFiles(paths.layersDir, paths.homeDir, compiler, manifest);
  for (const filePath of layerFiles) {
    try {
      fs.unlinkSync(filePath);
      summary.managedLayerFilesRemoved += 1;
    } catch (err) {
      warnings.push(`删除分层文件失败 (${filePath})：${err?.message || err}`);
    }
  }
  const projectsRoot = path.join(paths.layersDir, 'projects');
  if (fs.existsSync(projectsRoot)) {
    try {
      for (const sub of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
        if (sub.isDirectory()) tryRmdirIfEmpty(path.join(projectsRoot, sub.name));
      }
    } catch {
      // ignore
    }
    tryRmdirIfEmpty(projectsRoot);
  }
  tryRmdirIfEmpty(paths.layersDir);

  // 3. Projects: .agents/.sm-skills/, .agents/skills.json managed entries, .git/info/exclude block.
  for (const proj of plan.projects) {
    if (proj.unsafeSymlink) continue;
    const agentsDir = path.join(proj.path, '.agents');
    const skillsJsonPath = path.join(agentsDir, 'skills.json');
    let touched = false;

    if (proj.hasManagedDir) {
      try {
        syncProjectManagedSkills(paths.sourceSkillsDir, proj.path, []);
        summary.managedSkillCopiesRemoved += proj.managedSkillCopies;
        touched = true;
      } catch (err) {
        warnings.push(`清理项目托管副本失败 (${proj.name})：${err?.message || err}`);
      }
    }

    if (proj.willDeleteSkillsJson || proj.willUpdateSkillsJson) {
      try {
        const existing = compiler.readExistingObjectStrict(skillsJsonPath, { backup: true });
        const merged = compiler.mergePreservedSkillsJson(existing.data, [], manifest, {
          managedEntryMatchers: projectManagedEntryMatchers(proj.path),
        });
        if (Object.keys(merged.json).length > 0) {
          writeJsonAtomic(skillsJsonPath, merged.json);
          summary.projectSkillsJsonUpdated += 1;
        } else if (existing.existed) {
          fs.unlinkSync(skillsJsonPath);
          summary.projectSkillsJsonDeleted += 1;
        }
        touched = true;
      } catch (err) {
        warnings.push(`清理项目 skills.json 失败 (${proj.name})：${err?.message || err}`);
      }
    }

    if (proj.hasGitExcludeBlock) {
      try {
        syncGitExclude(proj.path, false);
        summary.gitExcludeBlocksRemoved += 1;
        touched = true;
      } catch (err) {
        warnings.push(`移除项目 .git/info/exclude 注释块失败 (${proj.name})：${err?.message || err}`);
      }
    }

    tryRmdirIfEmpty(agentsDir);
    if (touched) summary.projectsCleaned += 1;
  }

  return {
    ok: true,
    dryRun: false,
    summary,
    warnings,
  };
}
