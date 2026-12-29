import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_BYTES = 20480;
export const MAX_TOKENS = Math.ceil(MAX_BYTES / 4);

const IGNORED_PREFIXES = [
  'dist/',
  'assets/',
  'node_modules/',
  '.agents/',
  '.workbuddy/',
  '.git/',
];

const IGNORED_BASENAMES = new Set(['package-lock.json']);
const IGNORED_EXTENSIONS = new Set(['.svg', '.png', '.ico']);

function normalizeRelPath(filePath, cwd = process.cwd()) {
  const rel = path.isAbsolute(filePath) ? path.relative(cwd, filePath) : filePath;
  return rel.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function isIgnoredPath(filePath) {
  const norm = String(filePath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!norm) return true;
  if (IGNORED_PREFIXES.some((prefix) => norm.startsWith(prefix))) return true;
  const base = path.posix.basename(norm);
  if (IGNORED_BASENAMES.has(base)) return true;
  const ext = path.posix.extname(base).toLowerCase();
  if (IGNORED_EXTENSIONS.has(ext)) return true;
  return false;
}

export function checkFileSizes(filePaths, { cwd = process.cwd(), maxBytes = MAX_BYTES } = {}) {
  const violations = [];
  const checked = [];
  for (const raw of filePaths) {
    const rel = normalizeRelPath(raw, cwd);
    if (isIgnoredPath(rel)) continue;
    const abs = path.isAbsolute(raw) ? raw : path.resolve(cwd, raw);
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const tokens = Math.ceil(stat.size / 4);
    const entry = { path: rel, bytes: stat.size, tokens };
    checked.push(entry);
    if (stat.size > maxBytes) violations.push(entry);
  }
  violations.sort((a, b) => b.bytes - a.bytes);
  return { checked, violations };
}

function listStagedFiles(cwd) {
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR'], {
    cwd,
    encoding: 'utf8',
  });
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function formatViolation(v, maxBytes = MAX_BYTES) {
  const maxTok = Math.ceil(maxBytes / 4);
  return `  - ${v.path}: ${v.bytes} B (~${v.tokens} tokens, exceeds ${maxBytes} B / ~${maxTok} tokens) — split by responsibility into smaller modules.`;
}

function main(argv) {
  const cwd = process.cwd();
  const isStaged = argv.includes('--staged');
  const isAll = argv.includes('--all');
  const isStrict = argv.includes('--strict');
  const filesIdx = argv.indexOf('--files');

  let targets = [];
  if (filesIdx !== -1) {
    targets = argv.slice(filesIdx + 1).filter((arg) => !arg.startsWith('--'));
  } else if (isStaged) {
    targets = listStagedFiles(cwd);
  } else {
    targets = [
      ...walkFiles(path.join(cwd, 'src')),
      ...walkFiles(path.join(cwd, 'scripts')),
      ...walkFiles(path.join(cwd, 'tests')),
    ];
  }

  const { violations } = checkFileSizes(targets, { cwd, maxBytes: MAX_BYTES });
  if (violations.length === 0) {
    console.log(`[check-file-sizes] OK (all checked files <= ${MAX_BYTES} B / ${MAX_TOKENS} tokens).`);
    return 0;
  }

  const lines = [
    `[check-file-sizes] ${violations.length} file(s) exceed ${MAX_BYTES} B (~${MAX_TOKENS} tokens):`,
    ...violations.map((v) => formatViolation(v, MAX_BYTES)),
    'Please split oversized files by responsibility before committing.',
  ];
  const output = lines.join('\n');

  if (isStaged || isStrict || filesIdx !== -1) {
    console.error(output);
    return 1;
  }
  console.warn(output);
  return 0;
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  process.exitCode = main(process.argv.slice(2));
}
