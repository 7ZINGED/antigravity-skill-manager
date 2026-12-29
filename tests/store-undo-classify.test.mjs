import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  expectStoreError,
  makeStore,
  makeTempEnv,
  readJson,
  writeJson,
} from './helpers/store-test-env.mjs';

describe('undo snapshots', () => {
  it('undo restores snapshot, bumps revision monotonically, and rejects stale/expired/unknown tokens', () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      store.getState();
      const r1 = store.applyOps({
        expectedRevision: 1,
        label: 'add custom',
        ops: [{ op: 'member.set', scope: 'global', groupId: 'general', skill: 'custom-new-skill', present: true }],
      });
      assert.equal(r1.revision, 2);
      assert.ok(r1.undo.token);
      assert.equal(
        readJson(path.join(env.geminiConfigDir, 'skill-layers', 'general.json')).entries[0].include_only.includes(
          'custom-new-skill'
        ),
        true
      );

      const u1 = store.undo({ token: r1.undo.token, expectedRevision: 2 });
      assert.equal(u1.ok, true);
      assert.equal(u1.revision, 3);
      assert.equal(u1.restoredLabel, 'add custom');
      assert.equal(u1.undo, null);
      assert.equal(
        u1.state.globalGroups.find((g) => g.id === 'general').skills.includes('custom-new-skill'),
        false
      );
      assert.deepEqual(
        readJson(path.join(env.geminiConfigDir, 'skill-layers', 'general.json')).entries[0].include_only,
        ['pdf', 'tidy']
      );
      assert.equal(readJson(env.statePath).revision, 3);
      assert.equal(store.getState().revision, 3);
      expectStoreError(() => store.undo({ token: r1.undo.token, expectedRevision: 3 }), 'NOT_FOUND');

      // Two transactions; older snapshot conflicts once state advanced without expectedRevision.
      const r2 = store.applyOps({
        expectedRevision: 3,
        label: 'toggle academic',
        ops: [{ op: 'globalGroup.toggle', groupId: 'academic', enabled: true }],
      });
      assert.equal(r2.revision, 4);
      const r3 = store.applyOps({
        expectedRevision: 4,
        label: 'raise budget',
        ops: [{ op: 'settings.tokenBudget', tokenBudget: 18000 }],
      });
      assert.equal(r3.revision, 5);
      const conflictOld = expectStoreError(
        () => store.undo({ token: r2.undo.token, expectedRevision: 4 }),
        'UNDO_CONFLICT'
      );
      assert.equal(conflictOld.currentRevision, 5);
      // Even when expectedRevision matches latest revision, stale token must still conflict.
      const conflictStaleWithLatestRev = expectStoreError(
        () => store.undo({ token: r2.undo.token, expectedRevision: 5 }),
        'UNDO_CONFLICT'
      );
      assert.equal(conflictStaleWithLatestRev.currentRevision, 5);
      expectStoreError(
        () => store.undo({ token: r3.undo.token, expectedRevision: 4 }),
        'UNDO_CONFLICT'
      );
      // Latest snapshot still valid and restores budget change.
      const u3 = store.undo({ token: r3.undo.token, expectedRevision: 5 });
      assert.equal(u3.ok, true);
      assert.equal(u3.revision, 6);
      assert.equal(u3.state.tokenBudget, 10000);
      assert.equal(u3.undo && u3.undo.token, r2.undo.token);

      // Expired snapshot -> UNDO_EXPIRED.
      const tokenPath = path.join(env.undoDir, `${r2.undo.token}.json`);
      const meta = readJson(tokenPath);
      meta.expiresAt = new Date(Date.now() - 1000).toISOString();
      writeJson(tokenPath, meta);
      expectStoreError(() => store.undo({ token: r2.undo.token, expectedRevision: 6 }), 'UNDO_EXPIRED');
      expectStoreError(() => store.undo({ token: 'deadbeefdeadbeef' }), 'NOT_FOUND');
    } finally {
      env.cleanup();
    }
  });

  it('supports true multi-step sequential undo and allowJump rollback with stack re-anchoring', () => {
    const env = makeTempEnv();
    try {
      const store = makeStore(env);
      const init = store.getState();
      const baseBudget = init.tokenBudget;
      const s1 = store.applyOps({
        expectedRevision: 1,
        label: 'step 1',
        ops: [{ op: 'settings.tokenBudget', tokenBudget: 12000 }],
      });
      const s2 = store.applyOps({
        expectedRevision: s1.revision,
        label: 'step 2',
        ops: [{ op: 'settings.tokenBudget', tokenBudget: 15000 }],
      });
      const s3 = store.applyOps({
        expectedRevision: s2.revision,
        label: 'step 3',
        ops: [{ op: 'settings.tokenBudget', tokenBudget: 20000 }],
      });
      assert.equal(s3.state.undoHistory.length, 3);
      assert.equal(s3.state.undoHistory[0].token, s3.undo.token);
      assert.equal(s3.state.undoHistory[1].token, s2.undo.token);
      assert.equal(s3.state.undoHistory[2].token, s1.undo.token);

      // Step-by-step rollback through all 3 snapshots.
      const u3 = store.undo({ token: s3.undo.token, expectedRevision: s3.revision });
      assert.equal(u3.state.tokenBudget, 15000);
      assert.equal(u3.undoHistory.length, 2);
      assert.equal(u3.undo.token, s2.undo.token);

      const u2 = store.undo({ token: s2.undo.token, expectedRevision: u3.revision });
      assert.equal(u2.state.tokenBudget, 12000);
      assert.equal(u2.undoHistory.length, 1);
      assert.equal(u2.undo.token, s1.undo.token);

      const u1 = store.undo({ token: s1.undo.token, expectedRevision: u2.revision });
      assert.equal(u1.state.tokenBudget, baseBudget);
      assert.equal(u1.undoHistory.length, 0);
      assert.equal(u1.undo, null);

      // Jump rollback discards intermediate snapshots and re-anchors earlier ones.
      const j1 = store.applyOps({
        expectedRevision: u1.revision,
        label: 'jump 1',
        ops: [{ op: 'settings.tokenBudget', tokenBudget: 11000 }],
      });
      const j2 = store.applyOps({
        expectedRevision: j1.revision,
        label: 'jump 2',
        ops: [{ op: 'settings.tokenBudget', tokenBudget: 14000 }],
      });
      const j3 = store.applyOps({
        expectedRevision: j2.revision,
        label: 'jump 3',
        ops: [{ op: 'settings.tokenBudget', tokenBudget: 19000 }],
      });
      expectStoreError(
        () => store.undo({ token: j2.undo.token, expectedRevision: j3.revision - 1, allowJump: true }),
        'UNDO_CONFLICT'
      );
      const jumped = store.undo({ token: j2.undo.token, expectedRevision: j3.revision, allowJump: true });
      assert.equal(jumped.state.tokenBudget, 11000);
      assert.equal(jumped.undoHistory.length, 1);
      assert.equal(jumped.undo.token, j1.undo.token);
      const afterJump = store.undo({ token: j1.undo.token, expectedRevision: jumped.revision });
      assert.equal(afterJump.state.tokenBudget, baseBudget);
      assert.equal(afterJump.undoHistory.length, 0);
    } finally {
      env.cleanup();
    }
  });
});

describe('autoClassify and previewSkill', () => {
  it('autoClassify dryRun skips invalid skills, never falls back to general, and applies tweaked assignments', () => {
    const env = makeTempEnv();
    try {
      env.writeSkill(
        'quant-strategy-extra',
        '---\nname: quant-strategy-extra\ndescription: 量化回测与交易策略分析\n---\n# q\n'
      );
      env.writeSkill(
        'plot-helper',
        '---\nname: plot-helper\ndescription: data visualization charts\n---\n# p\n'
      );
      env.writeSkill(
        'unrelated-xyz',
        '---\nname: unrelated-xyz\ndescription: nothing matches here at all\n---\n# u\n'
      );
      const store = makeStore(env);
      store.getState();
      const statePathBefore = fs.readFileSync(env.statePath, 'utf8');

      const dry = store.autoClassifyUngrouped({ dryRun: true });
      assert.equal(dry.ok, true);
      assert.equal(dry.dryRun, true);
      assert.equal(fs.readFileSync(env.statePath, 'utf8'), statePathBefore);
      assert.equal(dry.summary.totalUngrouped, 5);
      assert.equal(dry.summary.invalidCount, 1);
      assert.equal(dry.summary.suggestedCount, 2);
      assert.equal(dry.summary.unmatchedCount, 2);
      assert.equal(dry.skippedInvalid.length, 1);
      assert.equal(dry.skippedInvalid[0].name, 'broken-skill');
      assert.ok(dry.skippedInvalid[0].issue.length > 0);
      assert.equal(dry.suggestions.length, 4);
      const customSug = dry.suggestions.find((s) => s.name === 'custom-new-skill');
      assert.equal(customSug.suggestedGroupId, null);
      const quantSug = dry.suggestions.find((s) => s.name === 'quant-strategy-extra');
      assert.equal(quantSug.suggestedGroupId, 'quant-research');
      assert.ok(quantSug.confidence >= 0.5);
      const plotSug = dry.suggestions.find((s) => s.name === 'plot-helper');
      assert.equal(plotSug.suggestedGroupId, 'plotting');

      const res = store.autoClassifyUngrouped({
        dryRun: false,
        assignments: [
          { name: 'custom-new-skill', groupId: 'engineering' },
          { name: 'broken-skill', groupId: 'engineering' },
          { name: 'plot-helper', groupId: 'academic' },
          { name: 'quant-strategy-extra', groupId: 'quant-research' },
        ],
      });
      assert.equal(res.ok, true);
      assert.equal(res.dryRun, false);
      assert.equal(res.classifiedCount, 3);
      assert.equal(res.skippedCount, 2);
      assert.ok(res.undo && res.undo.token);
      const st = res.state;
      assert.ok(st.globalGroups.find((g) => g.id === 'engineering').skills.includes('custom-new-skill'));
      assert.ok(st.globalGroups.find((g) => g.id === 'academic').skills.includes('plot-helper'));
      assert.ok(st.globalGroups.find((g) => g.id === 'quant-research').skills.includes('quant-strategy-extra'));
      assert.equal(st.globalGroups.find((g) => g.id === 'general').skills.includes('custom-new-skill'), false);
      assert.equal(
        st.globalGroups.some((g) => g.skills.includes('broken-skill')),
        false
      );
      assert.equal(st.revision, 2);
      expectStoreError(
        () => store.autoClassifyUngrouped({ dryRun: false, assignments: 'bad' }),
        'VALIDATION'
      );
    } finally {
      env.cleanup();
    }
  });

  it('autoClassify without assignments applies only high-confidence suggestions', () => {
    const env = makeTempEnv();
    try {
      env.writeSkill(
        'quant-strategy-extra',
        '---\nname: quant-strategy-extra\ndescription: 量化回测与交易策略分析\n---\n# q\n'
      );
      env.writeSkill(
        'plot-helper',
        '---\nname: plot-helper\ndescription: data visualization charts\n---\n# p\n'
      );
      const store = makeStore(env);
      store.getState();
      const res = store.autoClassifyUngrouped({});
      assert.equal(res.ok, true);
      assert.equal(res.classifiedCount, 2);
      assert.equal(res.skippedCount, 2); // custom-new-skill + broken-skill
      const st = res.state;
      assert.ok(st.globalGroups.find((g) => g.id === 'quant-research').skills.includes('quant-strategy-extra'));
      assert.ok(st.globalGroups.find((g) => g.id === 'plotting').skills.includes('plot-helper'));
      assert.equal(st.globalGroups.find((g) => g.id === 'general').skills.includes('custom-new-skill'), false);
    } finally {
      env.cleanup();
    }
  });

  it('previewSkill supports up to 65536 chars with default 48000', () => {
    const env = makeTempEnv();
    try {
      env.writeSkill('big-skill', '---\nname: big-skill\ndescription: big\n---\n' + 'a'.repeat(70000));
      const store = makeStore(env);
      const def = store.previewSkill({ name: 'big-skill' });
      assert.equal(def.ok, true);
      assert.equal(def.exists, true);
      assert.equal(def.truncated, true);
      assert.equal(def.content.length, 48000);
      assert.match(def.content, /内容过长已截断/);

      const max = store.previewSkill({ name: 'big-skill', maxChars: 100000 });
      assert.equal(max.truncated, true);
      assert.equal(max.content.length, 65536);

      const small = store.previewSkill({ name: 'big-skill', maxChars: 1000 });
      assert.equal(small.content.length, 1000);

      const tiny = store.previewSkill({ name: 'big-skill', maxChars: 5 });
      assert.equal(tiny.content.length, 5);

      const missing = store.previewSkill({ name: 'not-there' });
      assert.equal(missing.exists, false);
      assert.equal(missing.content, '');
      assert.equal(missing.truncated, false);
      expectStoreError(() => store.previewSkill({ name: '../escape' }), 'VALIDATION');
    } finally {
      env.cleanup();
    }
  });
});
