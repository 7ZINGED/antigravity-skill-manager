import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  findUnstagedArtifactsFromPorcelain,
  shouldCheckStagedPaths,
} from '../scripts/check-dist-sync.mjs';
import { MAX_BYTES, checkFileSizes, isIgnoredPath } from '../scripts/check-file-sizes.mjs';
import {
  assertLfGitattributes,
  findCrlfArtifacts,
  findForbiddenLocalFiles,
  listTestFiles,
} from '../scripts/verify-ci.mjs';

const SIZE_SCRIPT = path.resolve('scripts/check-file-sizes.mjs');

describe('check-file-sizes gate', () => {
  it('skips generated, lockfile, vendor, and binary asset paths', () => {
    assert.equal(isIgnoredPath('dist/app.html'), true);
    assert.equal(isIgnoredPath('dist/server.mjs'), true);
    assert.equal(isIgnoredPath('assets/logo.svg'), true);
    assert.equal(isIgnoredPath('package-lock.json'), true);
    assert.equal(isIgnoredPath('node_modules/zod/index.js'), true);
    assert.equal(isIgnoredPath('.agents/.sm-skills/foo/SKILL.md'), true);
    assert.equal(isIgnoredPath('src/icons/icon.png'), true);
    assert.equal(isIgnoredPath('src/store.mjs'), false);
    assert.equal(isIgnoredPath('tests/hooks.test.mjs'), false);
  });

  it('rejects a file exceeding 20,480 bytes and accepts split files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-hook-test-'));
    try {
      const bigFile = path.join(dir, 'oversized.mjs');
      const partA = path.join(dir, 'part-a.mjs');
      const partB = path.join(dir, 'part-b.mjs');
      fs.writeFileSync(bigFile, 'x'.repeat(MAX_BYTES + 128), 'utf8');
      fs.writeFileSync(partA, 'x'.repeat(Math.floor(MAX_BYTES / 2)), 'utf8');
      fs.writeFileSync(partB, 'x'.repeat(Math.floor(MAX_BYTES / 2)), 'utf8');

      const direct = checkFileSizes([bigFile, partA, partB], { cwd: dir });
      assert.equal(direct.violations.length, 1);
      assert.equal(direct.violations[0].path, 'oversized.mjs');

      let failed = null;
      try {
        execFileSync(process.execPath, [SIZE_SCRIPT, '--files', bigFile], {
          cwd: dir,
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (err) {
        failed = err;
      }
      assert.ok(failed, 'expected oversized file check to exit non-zero');
      assert.equal(failed.status, 1);
      assert.match(failed.stderr, /20608 B/);
      assert.match(failed.stderr, /tokens/i);
      assert.match(failed.stderr, /split/i);

      const okOut = execFileSync(process.execPath, [SIZE_SCRIPT, '--files', partA, partB], {
        cwd: dir,
        encoding: 'utf8',
        stdio: 'pipe',
      });
      assert.match(okOut, /OK/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces --strict even without --all and checks --staged inside a git repo', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-hook-git-'));
    try {
      fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
      const bigSrc = path.join(dir, 'src', 'big.mjs');
      fs.writeFileSync(bigSrc, 'x'.repeat(MAX_BYTES + 10), 'utf8');

      let strictFail = null;
      try {
        execFileSync(process.execPath, [SIZE_SCRIPT, '--strict'], {
          cwd: dir,
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (err) {
        strictFail = err;
      }
      assert.ok(strictFail, '--strict without --all must scan src/ and fail');
      assert.equal(strictFail.status, 1);

      execFileSync('git', ['init'], { cwd: dir, stdio: 'pipe' });
      execFileSync('git', ['add', 'src/big.mjs'], { cwd: dir, stdio: 'pipe' });

      let stagedFail = null;
      try {
        execFileSync(process.execPath, [SIZE_SCRIPT, '--staged'], {
          cwd: dir,
          encoding: 'utf8',
          stdio: 'pipe',
        });
      } catch (err) {
        stagedFail = err;
      }
      assert.ok(stagedFail, '--staged must block oversized staged file');
      assert.equal(stagedFail.status, 1);

      fs.rmSync(bigSrc);
      fs.writeFileSync(path.join(dir, 'src', 'small-a.mjs'), 'x'.repeat(500), 'utf8');
      fs.writeFileSync(path.join(dir, 'src', 'small-b.mjs'), 'x'.repeat(500), 'utf8');
      execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'pipe' });

      const okStaged = execFileSync(process.execPath, [SIZE_SCRIPT, '--staged'], {
        cwd: dir,
        encoding: 'utf8',
        stdio: 'pipe',
      });
      assert.match(okStaged, /OK/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('check-dist-sync helpers', () => {
  it('flags untracked and unstaged prebuilt artifacts from git status --porcelain', () => {
    const sample = [
      '?? dist/server.mjs',
      ' M dist/app.html',
      'MM assets/logo.svg',
    ].join('\n');
    assert.deepEqual(findUnstagedArtifactsFromPorcelain(sample), [
      'dist/server.mjs',
      'dist/app.html',
      'assets/logo.svg',
    ]);

    const cleanStaged = ['A  dist/server.mjs', 'M  dist/app.html', 'M  assets/logo.svg'].join('\n');
    assert.deepEqual(findUnstagedArtifactsFromPorcelain(cleanStaged), []);
  });

  it('triggers on src/, dist/, package.json, package-lock.json, and assets/logo.svg', () => {
    assert.equal(shouldCheckStagedPaths(['README.md']), false);
    assert.equal(shouldCheckStagedPaths(['src/server.mjs']), true);
    assert.equal(shouldCheckStagedPaths(['dist/server.mjs']), true);
    assert.equal(shouldCheckStagedPaths(['package.json']), true);
    assert.equal(shouldCheckStagedPaths(['package-lock.json']), true);
    assert.equal(shouldCheckStagedPaths(['assets/logo.svg']), true);
  });

  it('locks repository text files to LF in .gitattributes for cross-OS check:dist', () => {
    assertLfGitattributes(process.cwd());
  });
});

describe('verify-ci unified gate helpers', () => {
  it('flags forbidden local-only guide files case-insensitively', () => {
    assert.deepEqual(
      findForbiddenLocalFiles(['README.md', 'AGENTS.md', 'glossary.md', 'docs/development.md', 'src/server.mjs']),
      ['AGENTS.md', 'glossary.md', 'docs/development.md'],
    );
    assert.deepEqual(findForbiddenLocalFiles(['README.md', 'docs/adr/0001.md']), []);
  });

  it('detects CRLF artifacts and validates .gitattributes LF rule', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-verify-ci-'));
    try {
      const crlfFile = path.join(dir, 'bad.html');
      const lfFile = path.join(dir, 'good.html');
      fs.writeFileSync(crlfFile, 'line1\r\nline2\r\n', 'utf8');
      fs.writeFileSync(lfFile, 'line1\nline2\n', 'utf8');
      assert.deepEqual(findCrlfArtifacts(dir, ['bad.html', 'good.html']), ['bad.html']);
      assert.throws(() => assertLfGitattributes(dir), /\.gitattributes/);
      fs.writeFileSync(path.join(dir, '.gitattributes'), '* text=auto eol=lf\n', 'utf8');
      assert.equal(assertLfGitattributes(dir), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('wires pre-commit, pre-push, and GitHub Actions CI to verify-ci', () => {
    const preCommit = fs.readFileSync(path.resolve('.githooks/pre-commit'), 'utf8');
    const prePush = fs.readFileSync(path.resolve('.githooks/pre-push'), 'utf8');
    const workflow = fs.readFileSync(path.resolve('.github/workflows/ci.yml'), 'utf8');
    assert.match(preCommit, /node scripts\/verify-ci\.mjs --staged/);
    assert.match(prePush, /node scripts\/verify-ci\.mjs/);
    assert.match(workflow, /npm run check:ci/);
    assert.ok(listTestFiles(process.cwd()).length >= 10);
  });
});
