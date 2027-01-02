import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ARTIFACTS = ['dist/app.html', 'dist/server.mjs', 'dist/uninstall.mjs', 'assets/logo.svg'];
const TRIGGER_FILES = new Set(['package.json', 'package-lock.json', 'assets/logo.svg']);

function hashFile(absPath) {
  if (!fs.existsSync(absPath)) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function snapshotHashes(cwd) {
  const map = new Map();
  for (const rel of ARTIFACTS) {
    map.set(rel, hashFile(path.join(cwd, rel)));
  }
  return map;
}

function runBuilds(cwd) {
  execFileSync(process.execPath, [path.join(cwd, 'src', 'build-ui.mjs')], { cwd, stdio: 'inherit' });
  execFileSync(process.execPath, [path.join(cwd, 'src', 'build-server.mjs')], { cwd, stdio: 'inherit' });
}

function listStagedFiles(cwd) {
  const out = execFileSync('git', ['diff', '--cached', '--name-only'], { cwd, encoding: 'utf8' });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\\/g, '/'))
    .filter(Boolean);
}

export function shouldCheckStagedPaths(stagedPaths) {
  return (stagedPaths || []).some(
    (raw) => {
      const p = String(raw || '').replace(/\\/g, '/');
      return p.startsWith('src/') || p.startsWith('dist/') || TRIGGER_FILES.has(p);
    },
  );
}

export function findUnstagedArtifactsFromPorcelain(porcelainOutput, artifacts = ARTIFACTS) {
  const wanted = new Set(artifacts.map((a) => a.replace(/\\/g, '/')));
  const flagged = [];
  for (const rawLine of String(porcelainOutput || '').split(/\r?\n/)) {
    if (rawLine.length < 4) continue;
    const x = rawLine[0];
    const y = rawLine[1];
    let filePart = rawLine.slice(3).trim().replace(/\\/g, '/');
    const arrowIdx = filePart.indexOf(' -> ');
    if (arrowIdx !== -1) filePart = filePart.slice(arrowIdx + 4).trim();
    if (!wanted.has(filePart)) continue;
    if ((x === '?' && y === '?') || y !== ' ') {
      flagged.push(filePart);
    }
  }
  return flagged;
}

function listUnstagedArtifacts(cwd) {
  const out = execFileSync('git', ['status', '--porcelain', '--', ...ARTIFACTS], {
    cwd,
    encoding: 'utf8',
  });
  return findUnstagedArtifactsFromPorcelain(out, ARTIFACTS);
}

function main(argv) {
  const cwd = process.cwd();
  const isStaged = argv.includes('--staged');

  if (isStaged) {
    const staged = listStagedFiles(cwd);
    if (!shouldCheckStagedPaths(staged)) {
      console.log('[check-dist-sync] No staged src/dist/dependency changes; skipped.');
      return 0;
    }
  }

  const before = snapshotHashes(cwd);
  runBuilds(cwd);
  const after = snapshotHashes(cwd);

  const drifted = [];
  for (const rel of ARTIFACTS) {
    if (before.get(rel) !== after.get(rel)) drifted.push(rel);
  }

  if (drifted.length > 0) {
    console.error(
      `[check-dist-sync] Prebuilt artifact(s) out of sync: ${drifted.join(', ')}.\n` +
        'Run `npm run build` and stage updated dist/ and assets/logo.svg files.',
    );
    return 1;
  }

  if (isStaged) {
    const unstaged = listUnstagedArtifacts(cwd);
    if (unstaged.length > 0) {
      console.error(
        `[check-dist-sync] Artifact(s) modified or untracked in working tree: ${unstaged.join(', ')}.\n` +
          'Stage updated prebuilt artifacts before committing.',
      );
      return 1;
    }
  }

  console.log('[check-dist-sync] OK (prebuilt artifacts match src/).');
  return 0;
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  process.exitCode = main(process.argv.slice(2));
}
