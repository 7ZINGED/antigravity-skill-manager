import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSkillManagerStore } from '../../src/store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(__dirname, '..', '..');
export const serverPath = path.join(repoRoot, 'src', 'server.mjs');
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-mgr-test-'));
  const homeDir = path.join(root, 'home');
  const sourceSkillsDir = path.join(homeDir, '.cc-switch', 'skills');
  const geminiConfigDir = path.join(homeDir, '.gemini', 'config');
  const legacySkillsDir = path.join(geminiConfigDir, 'skills');
  const projectsIndexDir = path.join(geminiConfigDir, 'projects');
  const dataDir = path.join(root, 'data');

  fs.mkdirSync(sourceSkillsDir, { recursive: true });
  fs.mkdirSync(legacySkillsDir, { recursive: true });
  fs.mkdirSync(projectsIndexDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const writeSkill = (name, mdContent) => {
    const dir = path.join(sourceSkillsDir, name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), mdContent, 'utf8');
  };

  writeSkill(
    'tidy',
    '---\nname: tidy\ndescription: Clean up dead code and redundant rules in a project.\n---\n# tidy\n'
  );
  writeSkill(
    'pdf',
    '---\nname: pdf\ndescription: >-\n  Extract text and tables from PDF\n  documents and generate PDFs.\n---\n# pdf\n'
  );
  writeSkill(
    'academic-paper',
    '---\nname: academic-paper\ndescription: "Write academic papers with citations and LaTeX."\n---\n# paper\n'
  );
  writeSkill(
    'matplotlib',
    '---\nname: matplotlib\ndescription: Create publication quality plots in Python.\n---\n# matplotlib\n'
  );
  writeSkill(
    'akquant',
    '---\nname: akquant\ndescription: 生成 akquant 量化回测策略代码。\n---\n# akquant\n'
  );
  writeSkill(
    'custom-new-skill',
    '---\nname: custom-new-skill\ndescription: Brand new GitHub skill for testing ungrouped state.\n---\n# custom\n'
  );
  writeSkill('broken-skill', '# Missing frontmatter\nNo YAML here.\n');

  return {
    root,
    homeDir,
    sourceSkillsDir,
    geminiConfigDir,
    legacySkillsDir,
    projectsIndexDir,
    dataDir,
    statePath: path.join(dataDir, 'state.json'),
    trashDir: path.join(dataDir, 'trash'),
    undoDir: path.join(dataDir, 'undo'),
    lockDir: path.join(dataDir, '.state.lock'),
    writeSkill,
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

export function makeStore(env, options = {}) {
  return createSkillManagerStore({
    homeDir: env.homeDir,
    sourceSkillsDir: env.sourceSkillsDir,
    geminiConfigDir: env.geminiConfigDir,
    dataDir: env.dataDir,
    ...options,
  });
}

export function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

export function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

export function mtimeNs(filePath) {
  return fs.statSync(filePath, { bigint: true }).mtimeNs;
}

export function expectStoreError(fn, code) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `expected error with code ${code}`);
  assert.equal(caught.code, code, `expected ${code}, got ${caught.code}: ${caught.message}`);
  return caught;
}

export function findLegacyMarkers(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  return {
    content,
    startCount: (content.match(/# >>> skill-manager/g) || []).length,
    endCount: (content.match(/# <<< skill-manager/g) || []).length,
  };
}
