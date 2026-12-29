import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { StoreError } from './fs-utils.mjs';

function cleanGitError(err) {
  const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : '';
  const stdout = typeof err?.stdout === 'string' ? err.stdout.trim() : '';
  const msg = stderr || stdout || String(err?.message || err);
  return msg.replace(/\r?\n/g, ' ').trim();
}

export function createPluginUpdater({ pluginDir, timeoutMs = 15000 }) {
  function runGit(args) {
    return execFileSync('git', args, {
      cwd: pluginDir,
      encoding: 'utf8',
      timeout: timeoutMs,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  }

  function readLocalVersion() {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(pluginDir, 'package.json'), 'utf8'));
      return typeof pkg?.version === 'string' && pkg.version ? pkg.version : '0.0.0';
    } catch {
      return '0.0.0';
    }
  }

  function readRemoteVersion(upstream, fallback) {
    try {
      const raw = runGit(['show', `${upstream}:package.json`]);
      const pkg = JSON.parse(raw);
      return typeof pkg?.version === 'string' && pkg.version ? pkg.version : fallback;
    } catch {
      return fallback;
    }
  }

  function resolveUpstream() {
    try {
      const sym = runGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
      if (sym) return sym;
    } catch {
      // No tracking upstream configured; fall back to origin/main if present.
    }
    try {
      runGit(['rev-parse', '--verify', 'origin/main']);
      return 'origin/main';
    } catch {
      throw new StoreError('VALIDATION', '未配置远程跟踪分支（origin/main）', { retryable: false });
    }
  }

  function inspectGitState({ fetch = false } = {}) {
    const currentVersion = readLocalVersion();
    let isWorkTree = false;
    try {
      isWorkTree = runGit(['rev-parse', '--is-inside-work-tree']) === 'true';
    } catch {
      isWorkTree = false;
    }
    if (!isWorkTree) {
      return {
        ok: true,
        supported: false,
        pluginDir,
        currentVersion,
        reason: '当前插件目录不是 Git 仓库（可能为压缩包或手动拷贝安装），无法自动检查或更新。',
        checkedAt: new Date().toISOString(),
      };
    }

    const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD']);
    const currentCommit = runGit(['rev-parse', 'HEAD']);
    const currentShortCommit = runGit(['rev-parse', '--short', 'HEAD']);
    const dirty = Boolean(runGit(['status', '--porcelain']));
    let remoteUrl = '';
    try {
      remoteUrl = runGit(['config', '--get', 'remote.origin.url']);
    } catch {
      remoteUrl = '';
    }

    if (fetch) {
      try {
        runGit(['fetch', 'origin', '--prune']);
      } catch (err) {
        throw new StoreError(
          'NETWORK_ERROR',
          `检查更新失败，无法连接远程仓库：${cleanGitError(err)}`,
          { retryable: true }
        );
      }
    }

    const upstream = resolveUpstream();
    const remoteCommit = runGit(['rev-parse', upstream]);
    const remoteShortCommit = runGit(['rev-parse', '--short', upstream]);
    const countsRaw = runGit(['rev-list', '--left-right', '--count', `HEAD...${upstream}`]);
    const [aheadStr = '0', behindStr = '0'] = countsRaw.split(/\s+/);
    const aheadCount = Number.parseInt(aheadStr, 10) || 0;
    const behindCount = Number.parseInt(behindStr, 10) || 0;
    const remoteVersion = readRemoteVersion(upstream, currentVersion);

    let recentCommits = [];
    if (behindCount > 0) {
      try {
        const logOut = runGit(['log', '--format=%h%x09%s', '-n', '10', `HEAD..${upstream}`]);
        if (logOut) {
          recentCommits = logOut
            .split(/\r?\n/)
            .filter(Boolean)
            .map((line) => {
              const tabIdx = line.indexOf('\t');
              return tabIdx >= 0
                ? { sha: line.slice(0, tabIdx), subject: line.slice(tabIdx + 1) }
                : { sha: line.slice(0, 7), subject: line };
            });
        }
      } catch {
        recentCommits = [];
      }
    }

    return {
      ok: true,
      supported: true,
      pluginDir,
      branch,
      upstream,
      remoteUrl,
      currentVersion,
      remoteVersion,
      currentCommit,
      currentShortCommit,
      remoteCommit,
      remoteShortCommit,
      aheadCount,
      behindCount,
      dirty,
      hasUpdate: behindCount > 0,
      diverged: aheadCount > 0 && behindCount > 0,
      canFastForward: behindCount > 0 && aheadCount === 0 && !dirty,
      recentCommits,
      checkedAt: new Date().toISOString(),
    };
  }

  function checkUpdate() {
    return inspectGitState({ fetch: true });
  }

  function applyUpdate({ forceReset = false } = {}) {
    const info = inspectGitState({ fetch: true });
    if (!info.supported) {
      throw new StoreError('VALIDATION', info.reason || '当前插件目录不支持自动更新', { retryable: false });
    }
    if (info.dirty) {
      throw new StoreError('VALIDATION', '当前插件目录存在未提交的本地修改，已阻止更新以保护本地改动', {
        retryable: false,
      });
    }
    if (!info.hasUpdate && !(forceReset && info.aheadCount > 0)) {
      return {
        ...info,
        updated: false,
        needsRestart: false,
        previousCommit: info.currentCommit,
        previousShortCommit: info.currentShortCommit,
        message: '当前已是最新版本',
      };
    }
    if (info.branch === 'HEAD') {
      throw new StoreError('VALIDATION', '当前处于分离头指针状态，请先切回 main 分支后再更新', {
        retryable: false,
      });
    }
    const useReset = Boolean(forceReset && info.aheadCount > 0);
    if (info.aheadCount > 0 && !forceReset) {
      throw new StoreError(
        'VALIDATION',
        '本地提交历史与远程分叉（可能因远程重写历史或存在本地提交），请确认后使用「强制对齐远程」',
        { retryable: false }
      );
    }
    try {
      if (useReset) {
        runGit(['reset', '--hard', info.upstream]);
      } else {
        runGit(['merge', '--ff-only', info.upstream]);
      }
    } catch (err) {
      throw new StoreError('WRITE_FAILED', `更新失败：${cleanGitError(err)}`, { retryable: false });
    }

    const after = inspectGitState({ fetch: false });
    return {
      ...after,
      updated: true,
      needsRestart: true,
      method: useReset ? 'reset' : 'ff-only',
      previousCommit: info.currentCommit,
      previousShortCommit: info.currentShortCommit,
      message: useReset
        ? `已强制对齐远程 ${after.currentShortCommit}`
        : `已更新至 ${after.currentShortCommit}`,
    };
  }

  return { checkUpdate, applyUpdate };
}
