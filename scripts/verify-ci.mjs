import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ARTIFACTS } from './check-dist-sync.mjs';

export const FORBIDDEN_LOCAL_FILES = ['AGENTS.md', 'GLOSSARY.md', 'docs/DEVELOPMENT.md'];
const CRLF_BYTES = Buffer.from('\r\n');
const LF_ATTR_RE = /^\* text=auto eol=lf$/m;

export function findForbiddenLocalFiles(filePaths, forbidden = FORBIDDEN_LOCAL_FILES) {
  const blocked = new Set(forbidden.map((f) => String(f || '').replace(/\\/g, '/').toLowerCase()));
  const hits = [];
  const seen = new Set();
  for (const raw of filePaths || []) {
    const norm = String(raw || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!norm) continue;
    const key = norm.toLowerCase();
    if (blocked.has(key) && !seen.has(key)) {
      seen.add(key);
      hits.push(norm);
    }
  }
  return hits;
}

export function assertLfGitattributes(cwd = process.cwd()) {
  const attrPath = path.join(cwd, '.gitattributes');
  if (!fs.existsSync(attrPath)) {
    throw new Error('[verify-ci] Missing .gitattributes with "* text=auto eol=lf".');
  }
  const content = fs.readFileSync(attrPath, 'utf8');
  if (!LF_ATTR_RE.test(content)) {
    throw new Error('[verify-ci] .gitattributes must contain "* text=auto eol=lf".');
  }
  return true;
}

export function findCrlfArtifacts(cwd = process.cwd(), artifacts = ARTIFACTS) {
  const bad = [];
  for (const rel of artifacts) {
    const absPath = path.join(cwd, rel);
    if (!fs.existsSync(absPath)) continue;
    if (fs.readFileSync(absPath).includes(CRLF_BYTES)) {
      bad.push(rel);
    }
  }
  return bad;
}

export function listTestFiles(cwd = process.cwd()) {
  const testsDir = path.join(cwd, 'tests');
  if (!fs.existsSync(testsDir)) return [];
  return fs
    .readdirSync(testsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.test.mjs'))
    .map((entry) => path.join(testsDir, entry.name))
    .sort((a, b) => a.localeCompare(b));
}

function checkForbiddenInGit(cwd) {
  if (!fs.existsSync(path.join(cwd, '.git'))) return;
  const tracked = execFileSync('git', ['ls-files', '--', ...FORBIDDEN_LOCAL_FILES], {
    cwd,
    encoding: 'utf8',
  })
    .split(/\r?\n/)
    .filter(Boolean);
  const staged = execFileSync('git', ['diff', '--cached', '--name-only'], {
    cwd,
    encoding: 'utf8',
  })
    .split(/\r?\n/)
    .filter(Boolean);
  const hits = findForbiddenLocalFiles([...tracked, ...staged]);
  if (hits.length > 0) {
    throw new Error(
      `[verify-ci] Local-only guide file(s) must not be tracked or staged: ${hits.join(', ')}.`,
    );
  }
}

function runNodeScript(cwd, scriptRel, args = []) {
  execFileSync(process.execPath, [path.join(cwd, scriptRel), ...args], {
    cwd,
    stdio: 'inherit',
  });
}

function main(argv) {
  const cwd = process.cwd();
  const isStaged = argv.includes('--staged');
  const modeLabel = isStaged ? 'staged/pre-commit' : 'full/pre-push/ci';

  checkForbiddenInGit(cwd);
  assertLfGitattributes(cwd);
  const crlfArtifacts = findCrlfArtifacts(cwd);
  if (crlfArtifacts.length > 0) {
    throw new Error(
      `[verify-ci] Prebuilt artifact(s) contain CRLF line endings: ${crlfArtifacts.join(', ')}. ` +
        'Run `npm run build` and ensure LF checkout via .gitattributes.',
    );
  }

  runNodeScript(cwd, path.join('scripts', 'check-file-sizes.mjs'), isStaged ? ['--staged'] : ['--all', '--strict']);
  runNodeScript(cwd, path.join('scripts', 'check-dist-sync.mjs'), isStaged ? ['--staged'] : []);

  const testFiles = listTestFiles(cwd);
  if (testFiles.length === 0) {
    throw new Error('[verify-ci] No test files found under tests/*.test.mjs.');
  }
  execFileSync(process.execPath, ['--test', ...testFiles], {
    cwd,
    stdio: 'inherit',
  });

  console.log(`[verify-ci] OK (${modeLabel}).`);
  return 0;
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    console.error(err?.message || err);
    process.exitCode = 1;
  }
}
