import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLUGIN_DIR_NAME,
  RUNTIME_FILES,
  readInstallManifest,
  readPackageVersion,
  safeRelativePath,
  sha256File,
  writeInstallManifest,
} from '../src/store/install-manifest.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultSourceDir = path.resolve(__dirname, '..');

function parseArgs(argv) {
  let homeDir = '';
  let link = false;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--link') link = true;
    else if (arg === '--json') json = true;
    else if (arg === '--home' && argv[i + 1]) {
      homeDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--home=')) {
      homeDir = arg.slice('--home='.length);
    }
  }
  return { homeDir, link, json };
}

function assertNodeVersion() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 12)) {
    throw new Error(`需要 Node.js >= 22.12.0，当前为 ${process.versions.node}`);
  }
}

function isOwnedTargetDir(targetDir) {
  try {
    const pluginJson = JSON.parse(fs.readFileSync(path.join(targetDir, 'plugin.json'), 'utf8'));
    if (pluginJson?.name === PLUGIN_DIR_NAME) return true;
  } catch {
    // Fallback to install manifest.
  }
  return Boolean(readInstallManifest(targetDir));
}

function unlinkOrRmdir(linkPath) {
  try {
    fs.unlinkSync(linkPath);
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EISDIR') {
      fs.rmdirSync(linkPath);
    } else {
      throw err;
    }
  }
}

export function installPlugin({ sourceDir = defaultSourceDir, homeDir = '', link = false } = {}) {
  assertNodeVersion();
  const absSource = path.resolve(sourceDir);
  const absHome = path.resolve(homeDir || process.env.SKILL_MANAGER_HOME_DIR || os.homedir());
  const pluginsDir = path.join(absHome, '.gemini', 'config', 'plugins');
  const targetDir = path.join(pluginsDir, PLUGIN_DIR_NAME);

  if (absSource.toLowerCase() === targetDir.toLowerCase()) {
    throw new Error('安装源目录与目标插件目录相同，无需重复安装。');
  }

  for (const rel of RUNTIME_FILES) {
    const cleanRel = safeRelativePath(rel);
    const full = path.join(absSource, ...cleanRel.split('/'));
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Error(`缺少必需运行时文件：${cleanRel}（请先执行 npm run build）`);
    }
  }

  fs.mkdirSync(pluginsDir, { recursive: true });
  let prevStat = null;
  try {
    prevStat = fs.lstatSync(targetDir);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  if (prevStat && !prevStat.isSymbolicLink()) {
    if (!prevStat.isDirectory() || !isOwnedTargetDir(targetDir)) {
      throw new Error(`目标路径已存在且不是 ${PLUGIN_DIR_NAME} 插件：${targetDir}`);
    }
  }

  const version = readPackageVersion(absSource);

  if (link) {
    if (prevStat?.isSymbolicLink()) {
      unlinkOrRmdir(targetDir);
    } else if (prevStat) {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
    fs.symlinkSync(absSource, targetDir, process.platform === 'win32' ? 'junction' : 'dir');
    return {
      ok: true,
      mode: 'link',
      version,
      sourceRoot: absSource,
      installedDir: targetDir,
      fileCount: RUNTIME_FILES.length,
    };
  }

  const nonce = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  const stageDir = path.join(pluginsDir, `.skill-manager-install-${nonce}`);
  const backupDir = path.join(pluginsDir, `.skill-manager-prev-${nonce}`);
  const manifestFiles = [];

  try {
    fs.mkdirSync(stageDir, { recursive: true });
    for (const rel of RUNTIME_FILES) {
      const cleanRel = safeRelativePath(rel);
      const src = path.join(absSource, ...cleanRel.split('/'));
      const dst = path.join(stageDir, ...cleanRel.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      if (cleanRel.endsWith('.sh')) {
        try {
          fs.chmodSync(dst, 0o755);
        } catch {
          // Windows ignores POSIX exec mode bits.
        }
      }
      manifestFiles.push({ path: cleanRel, sha256: sha256File(dst) });
    }

    const nowIso = new Date().toISOString();
    writeInstallManifest(stageDir, {
      schemaVersion: 1,
      id: PLUGIN_DIR_NAME,
      version,
      mode: 'copy',
      sourceRoot: absSource,
      installedAt: nowIso,
      updatedAt: nowIso,
      files: manifestFiles,
    });

    if (prevStat?.isSymbolicLink()) {
      unlinkOrRmdir(targetDir);
      fs.renameSync(stageDir, targetDir);
    } else if (prevStat) {
      fs.renameSync(targetDir, backupDir);
      try {
        fs.renameSync(stageDir, targetDir);
      } catch (err) {
        fs.renameSync(backupDir, targetDir);
        throw err;
      }
      fs.rmSync(backupDir, { recursive: true, force: true });
    } else {
      fs.renameSync(stageDir, targetDir);
    }
  } catch (err) {
    fs.rmSync(stageDir, { recursive: true, force: true });
    if (fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
      try {
        fs.renameSync(backupDir, targetDir);
      } catch {
        // leave backup intact for manual recovery
      }
    }
    throw err;
  }

  return {
    ok: true,
    mode: 'copy',
    version,
    sourceRoot: absSource,
    installedDir: targetDir,
    fileCount: manifestFiles.length,
  };
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const res = installPlugin({ sourceDir: defaultSourceDir, homeDir: opts.homeDir, link: opts.link });
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      const modeLabel = res.mode === 'link' ? '开发联接 (--link)' : '正式副本';
      console.log(`已安装 skill-manager v${res.version}（${modeLabel}）`);
      console.log(`安装目录：${res.installedDir}`);
      console.log('请重启 Antigravity 或在 Plugins Manager 中重新加载 skill-manager 使变更生效。');
    }
  } catch (err) {
    console.error(`安装失败：${err?.message || err}`);
    process.exitCode = 1;
  }
}
