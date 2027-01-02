import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConfigCompiler } from './store/compiler.mjs';
import { normalizeFsPath, readJsonStrict, removePathSafely, toAntigravityConfigPath } from './store/fs-utils.mjs';
import { PLUGIN_DIR_NAME, readInstallManifest } from './store/install-manifest.mjs';
import { createProjectDiscovery } from './store/project-discovery.mjs';
import { executeManagedRollback, planManagedRollback } from './store/rollback-managed.mjs';
import { createStateModel, isValidStateData } from './store/state-model.mjs';

function parseArgs(argv) {
  let homeDir = '';
  let explicitDataDir = '';
  let keepData = false;
  let dryRun = false;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--keep-data') keepData = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--json') json = true;
    else if (arg === '--home' && argv[i + 1]) {
      homeDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--home=')) {
      homeDir = arg.slice('--home='.length);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      explicitDataDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--data-dir=')) {
      explicitDataDir = arg.slice('--data-dir='.length);
    }
  }
  return { homeDir, explicitDataDir, keepData, dryRun, json };
}

function isOwnedPluginDir(pluginDir) {
  const pkg = readJsonStrict(path.join(pluginDir, 'plugin.json'));
  if (pkg.status === 'ok' && pkg.data?.name === PLUGIN_DIR_NAME) return true;
  const manifest = readInstallManifest(pluginDir);
  return Boolean(manifest && manifest.id === PLUGIN_DIR_NAME);
}

function removeDirWithRetry(targetDir, maxRetries = 6) {
  for (let i = 0; i < maxRetries; i += 1) {
    try {
      removePathSafely(targetDir);
      return true;
    } catch (err) {
      if (err?.code === 'ENOENT') return true;
      if (i === maxRetries - 1 || !['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY'].includes(err?.code)) {
        return false;
      }
      const end = Date.now() + 120;
      while (Date.now() < end) {
        // Brief sync wait for released file handles on Windows.
      }
    }
  }
  return false;
}

function removePluginInstallEntry(pluginDir) {
  let lst;
  try {
    lst = fs.lstatSync(pluginDir);
  } catch (err) {
    if (err?.code === 'ENOENT') return { action: 'missing', locked: false };
    return { action: 'error', locked: true, error: String(err?.message || err) };
  }
  if (lst.isSymbolicLink()) {
    try {
      fs.unlinkSync(pluginDir);
      return { action: 'unlinked', locked: false };
    } catch (err) {
      if (err?.code === 'EPERM' || err?.code === 'EISDIR') {
        try {
          fs.rmdirSync(pluginDir);
          return { action: 'unlinked', locked: false };
        } catch (err2) {
          return { action: 'error', locked: true, error: String(err2?.message || err2) };
        }
      }
      return { action: 'error', locked: true, error: String(err?.message || err) };
    }
  }
  if (!lst.isDirectory()) {
    return { action: 'skipped-not-dir', locked: false };
  }
  if (!isOwnedPluginDir(pluginDir)) {
    return { action: 'skipped-foreign', locked: false };
  }
  const ok = removeDirWithRetry(pluginDir);
  return ok ? { action: 'removed', locked: false } : { action: 'locked', locked: true };
}

function loadBestEffortState(dataDirs, stateModel) {
  for (const dataDir of dataDirs) {
    const statePath = path.join(dataDir, 'state.json');
    const res = readJsonStrict(statePath);
    if (res.status === 'ok' && isValidStateData(res.data)) {
      return stateModel.normalizeState(res.data);
    }
  }
  return stateModel.fallbackState();
}

export function runUninstallCli(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const homeDir = normalizeFsPath(opts.homeDir || process.env.SKILL_MANAGER_HOME_DIR || os.homedir());
  const geminiConfigDir = normalizeFsPath(path.join(homeDir, '.gemini', 'config'));
  const sourceSkillsDir = normalizeFsPath(
    process.env.SKILL_MANAGER_SOURCE_DIR || path.join(homeDir, '.cc-switch', 'skills')
  );
  const layersDir = normalizeFsPath(path.join(geminiConfigDir, 'skill-layers'));
  const globalSkillsJsonPath = normalizeFsPath(path.join(geminiConfigDir, 'skills.json'));
  const projectsIndexDir = normalizeFsPath(path.join(geminiConfigDir, 'projects'));
  const pluginDir = normalizeFsPath(path.join(geminiConfigDir, 'plugins', PLUGIN_DIR_NAME));
  const candidateDataDirs = Array.from(
    new Set(
      [
        opts.explicitDataDir ? normalizeFsPath(opts.explicitDataDir) : '',
        normalizeFsPath(path.join(homeDir, '.gemini', 'antigravity', 'plugin_data', PLUGIN_DIR_NAME)),
        normalizeFsPath(path.join(geminiConfigDir, 'skill-manager-data')),
      ].filter(Boolean)
    )
  );

  const sourceConfigPath = toAntigravityConfigPath(sourceSkillsDir, homeDir);
  const compiler = createConfigCompiler({
    homeDir,
    sourceSkillsDir,
    sourceConfigPath,
    layersDir,
    globalSkillsJsonPath,
  });
  const stateModel = createStateModel({
    paths: {
      sourceSkillsDir,
      sourceConfigPath,
      geminiConfigDir,
      legacySkillsDir: path.join(geminiConfigDir, 'skills'),
      layersDir,
      globalSkillsJsonPath,
      dataDir: candidateDataDirs[0],
      statePath: path.join(candidateDataDirs[0], 'state.json'),
      undoDir: path.join(candidateDataDirs[0], 'undo'),
      trashDir: path.join(candidateDataDirs[0], 'trash'),
    },
    compiler,
  });
  const discovery = createProjectDiscovery({
    projectsIndexDir,
    inspectExternalSkillsJsonData: compiler.inspectExternalSkillsJsonData,
  });

  const state = loadBestEffortState(candidateDataDirs, stateModel);
  const discoveredProjects = discovery.discoverProjects(state);
  const rollbackPaths = { homeDir, sourceSkillsDir, layersDir, globalSkillsJsonPath };

  if (opts.dryRun) {
    const plan = planManagedRollback({ state, paths: rollbackPaths, compiler, discoveredProjects });
    return {
      ok: true,
      dryRun: true,
      pluginDir,
      pluginExists: fs.existsSync(pluginDir),
      keepData: opts.keepData,
      dataDirs: candidateDataDirs.filter((d) => fs.existsSync(d)),
      rollback: plan,
    };
  }

  const rollback = executeManagedRollback({ state, paths: rollbackPaths, compiler, discoveredProjects });
  const lockedPaths = [];
  const pluginRes = removePluginInstallEntry(pluginDir);
  if (pluginRes.locked) lockedPaths.push(pluginDir);

  const removedDataDirs = [];
  if (!opts.keepData) {
    for (const d of candidateDataDirs) {
      if (!fs.existsSync(d)) continue;
      if (removeDirWithRetry(d)) removedDataDirs.push(d);
      else lockedPaths.push(d);
    }
  }

  return {
    ok: true,
    dryRun: false,
    pluginDir,
    pluginRemoval: pluginRes.action,
    keepData: opts.keepData,
    removedDataDirs,
    lockedPaths,
    rollback,
  };
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  try {
    const argv = process.argv.slice(2);
    const res = runUninstallCli(argv);
    if (argv.includes('--json')) {
      console.log(JSON.stringify(res, null, 2));
    } else if (res.dryRun) {
      console.log(`[dry-run] 托管文件回滚计划：${res.rollback.totals.projectsAffected} 个项目，${res.rollback.totals.managedSkillCopies} 个托管副本，${res.rollback.totals.managedLayerFiles} 个分层文件，${res.rollback.totals.gitExcludeBlocks} 个 Git 排除块。`);
      console.log(`[dry-run] 插件目录：${res.pluginDir}（${res.pluginExists ? '将移除/解除联接' : '不存在'}）`);
    } else {
      console.log(
        `已完成卸载回滚：清理 ${res.rollback.summary.projectsCleaned} 个项目、${res.rollback.summary.managedSkillCopiesRemoved} 个托管副本、${res.rollback.summary.managedLayerFilesRemoved} 个分层文件、${res.rollback.summary.gitExcludeBlocksRemoved} 个 Git 排除块。`
      );
      if (res.pluginRemoval === 'unlinked') {
        console.log(`已解除插件目录联接（源码仓库未受影响）：${res.pluginDir}`);
      } else if (res.pluginRemoval === 'removed') {
        console.log(`已移除插件安装目录：${res.pluginDir}`);
      } else if (res.pluginRemoval === 'skipped-foreign') {
        console.log(`插件目录归属不匹配，已跳过删除：${res.pluginDir}`);
      }
      if (res.keepData) console.log('已按 --keep-data 保留插件数据目录。');
      else if (res.removedDataDirs.length) console.log(`已移除数据目录：${res.removedDataDirs.join(', ')}`);
      if (res.lockedPaths.length) {
        console.log(
          `以下目录仍被运行中的进程占用，请先退出 Antigravity 后手动删除：\n- ${res.lockedPaths.join('\n- ')}`
        );
      }
    }
  } catch (err) {
    console.error(`卸载失败：${err?.message || err}`);
    process.exitCode = 1;
  }
}
