import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { startMcpClient } from './helpers/mcp-client.mjs';
import { makeTempEnv, serverPath } from './helpers/store-test-env.mjs';

describe('MCP stdio server', () => {
  it('runs handshake, metadata visibility, UI resource, all new/legacy tools and structured errors', async () => {
    const env = makeTempEnv();
    const client = startMcpClient({
      scriptPath: serverPath,
      dataDir: env.dataDir,
      env: {
        SKILL_MANAGER_HOME_DIR: env.homeDir,
        SKILL_MANAGER_SOURCE_DIR: env.sourceSkillsDir,
        SKILL_MANAGER_GEMINI_CONFIG_DIR: env.geminiConfigDir,
      },
    });
    const sendReq = (method, params) => client.sendReq(method, params);
    const callTool = (name, args = {}) => sendReq('tools/call', { name, arguments: args });

    try {
      const initRes = await sendReq('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test-client', version: '1.0.0' },
      });
      assert.ok(initRes.capabilities?.tools);
      assert.ok(initRes.capabilities?.resources);
      client.sendNotification('notifications/initialized', {});

      const toolsRes = await sendReq('tools/list', {});
      const tools = toolsRes.tools || [];
      const opener = tools.find((t) => t.name === 'skill_manager_panel');
      assert.ok(opener, 'skill_manager_panel should be listed');
      assert.equal(opener._meta?.ui?.resourceUri, 'ui://skill-manager/app.html');
      const entrypoints = opener._meta?.['com.google.antigravity/ui']?.entrypoints || [];
      assert.ok(entrypoints.some((e) => e.type === 'global'));
      assert.ok(entrypoints.some((e) => e.type === 'aux_pane'));

      const appTools = tools.filter((t) => t.name.startsWith('sm_'));
      const expectedNames = [
        'sm_get_state',
        'sm_apply_ops',
        'sm_undo',
        'sm_auto_classify_ungrouped',
        'sm_cleanup_legacy_skills',
        'sm_restore_legacy_trash',
        'sm_preview_compiled_config',
        'sm_preview_skill',
        'sm_add_project',
        'sm_remove_project',
        'sm_set_project_git_exclude',
        'sm_rollback_managed_files',
        'sm_check_update',
        'sm_apply_update',
      ];
      assert.equal(appTools.length, expectedNames.length);
      for (const name of expectedNames) {
        assert.ok(appTools.some((t) => t.name === name), `missing tool ${name}`);
      }
      for (const removed of [
        'sm_create_group',
        'sm_update_group',
        'sm_delete_group',
        'sm_toggle_global_group',
        'sm_toggle_project_group',
      ]) {
        assert.equal(appTools.some((t) => t.name === removed), false, `${removed} should be removed`);
      }
      // Default visibility mode is 'off': all sm_* tools start app-only.
      for (const tool of appTools) {
        assert.deepEqual(
          tool._meta?.ui?.visibility,
          ['app'],
          `Default off mode must keep ${tool.name} app-only`
        );
      }

      const readonlySet = new Set(['sm_get_state', 'sm_preview_compiled_config', 'sm_preview_skill']);
      const forcedAppOnly = new Set([
        'sm_cleanup_legacy_skills',
        'sm_restore_legacy_trash',
        'sm_rollback_managed_files',
        'sm_check_update',
        'sm_apply_update',
      ]);

      const assertVisibilityMode = async (mode) => {
        const listRes = await sendReq('tools/list', {});
        for (const tool of listRes.tools.filter((t) => t.name.startsWith('sm_'))) {
          let expected = ['app'];
          if (!forcedAppOnly.has(tool.name)) {
            if (mode === 'all') expected = ['app', 'model'];
            else if (mode === 'readonly' && readonlySet.has(tool.name)) expected = ['app', 'model'];
          }
          assert.deepEqual(
            tool._meta?.ui?.visibility,
            expected,
            `${tool.name} visibility mismatch in mode=${mode}`
          );
        }
      };

      const resRead = await sendReq('resources/read', { uri: 'ui://skill-manager/app.html' });
      assert.equal(resRead.contents[0].mimeType, 'text/html;profile=mcp-app');
      assert.match(resRead.contents[0].text, /<!doctype html>/i);

      const stateCall = await callTool('sm_get_state', {});
      assert.equal(stateCall.isError, undefined);
      const st = stateCall.structuredContent;
      assert.equal(st.ok, true);
      assert.equal(st.revision, 1);
      assert.equal(st.mode, 'ready');
      assert.equal(st.recovery, null);
      assert.equal(st.tokenBudget, 10000);
      assert.equal(st.sourceStatus.totalSkills, 7);
      assert.equal(typeof st.sourceStatus.externalGlobalInherits, 'number');
      assert.ok(st.paths.trashDir);
      assert.ok(Array.isArray(st.trashItems));
      assert.ok(st.skills.some((s) => s.name === 'akquant'));
      const modelSummary = JSON.parse(stateCall.content[0].text);
      assert.ok(Array.isArray(modelSummary.globalGroups));
      assert.equal(modelSummary.sourceStatus.totalSkills, 7);
      assert.ok(modelSummary.availableSkillNames.includes('akquant'));
      assert.equal(modelSummary.globalGroups[0].skills, undefined);

      const call1 = await callTool('sm_apply_ops', {
        requestId: 'mcp-1',
        expectedRevision: 1,
        label: 'mcp add',
        ops: [{ op: 'member.set', scope: 'global', groupId: 'general', skill: 'custom-new-skill', present: true }],
      });
      assert.equal(call1.isError, undefined);
      assert.equal(call1.structuredContent.ok, true);
      assert.equal(call1.structuredContent.revision, 2);
      assert.deepEqual(call1.structuredContent.effects.added, ['custom-new-skill']);
      assert.ok(call1.structuredContent.undo.token);
      const undoToken = call1.structuredContent.undo.token;
      const call1Summary = JSON.parse(call1.content[0].text);
      assert.equal(call1Summary.revision, 2);
      assert.equal(call1Summary.state.globalGroups[0].skills, undefined);

      // Business error: CAS conflict -> isError true + structuredContent.error
      const conflict = await callTool('sm_apply_ops', {
        expectedRevision: 1,
        ops: [{ op: 'globalGroup.toggle', groupId: 'academic', enabled: true }],
      });
      assert.equal(conflict.isError, true);
      assert.equal(conflict.structuredContent.ok, false);
      assert.equal(conflict.structuredContent.error.code, 'REVISION_CONFLICT');
      assert.equal(conflict.structuredContent.error.currentRevision, 2);
      assert.equal(conflict.content[0].text, conflict.structuredContent.error.message);

      // Business error: validation
      const invalid = await callTool('sm_apply_ops', {
        expectedRevision: 2,
        ops: [{ op: 'group.create', scope: 'global', name: 'Bad', color: 'red' }],
      });
      assert.equal(invalid.isError, true);
      assert.equal(invalid.structuredContent.error.code, 'VALIDATION');
      assert.equal(invalid.content[0].text, invalid.structuredContent.error.message);

      const undoCall = await callTool('sm_undo', { token: undoToken, expectedRevision: 2 });
      assert.equal(undoCall.isError, undefined);
      assert.equal(undoCall.structuredContent.ok, true);
      assert.equal(undoCall.structuredContent.revision, 3);
      assert.equal(undoCall.structuredContent.restoredLabel, 'mcp add');
      assert.equal(undoCall.structuredContent.undo, null);
      assert.equal(
        undoCall.structuredContent.state.globalGroups
          .find((g) => g.id === 'general')
          .skills.includes('custom-new-skill'),
        false
      );

      const previewCfg = await callTool('sm_preview_compiled_config', { scope: 'global' });
      assert.equal(previewCfg.isError, undefined);
      assert.equal(previewCfg.structuredContent.ok, true);
      assert.ok(previewCfg.structuredContent.targetPath.endsWith('skills.json'));
      assert.ok(previewCfg.structuredContent.plannedJson.inherits.length >= 1);
      assert.equal(previewCfg.structuredContent.externalInheritsCount, 0);

      const autoDry = await callTool('sm_auto_classify_ungrouped', { dryRun: true });
      assert.equal(autoDry.isError, undefined);
      assert.equal(autoDry.structuredContent.dryRun, true);
      assert.ok(Array.isArray(autoDry.structuredContent.suggestions));
      assert.ok(Array.isArray(autoDry.structuredContent.skippedInvalid));

      // Large preview skill: structuredContent up to 65536, model text <= 4096.
      env.writeSkill('big-skill', '---\nname: big-skill\ndescription: big\n---\n' + 'b'.repeat(70000));
      const previewBig = await callTool('sm_preview_skill', { name: 'big-skill', maxChars: 65536 });
      assert.equal(previewBig.isError, undefined);
      assert.equal(previewBig.structuredContent.ok, true);
      assert.equal(previewBig.structuredContent.truncated, true);
      assert.equal(previewBig.structuredContent.content.length, 65536);
      assert.ok(previewBig.content[0].text.length <= 4096);
      assert.match(previewBig.content[0].text, /^Path: /);

      // Legacy cleanup + restore trash (app-only tools are still callable through stdio).
      fs.mkdirSync(path.join(env.legacySkillsDir, 'pdf'), { recursive: true });
      fs.mkdirSync(path.join(env.legacySkillsDir, 'my-local'), { recursive: true });
      fs.writeFileSync(path.join(env.legacySkillsDir, 'my-local', 'SKILL.md'), 'local', 'utf8');
      const cleanupCall = await callTool('sm_cleanup_legacy_skills', { names: ['pdf', 'my-local'] });
      assert.equal(cleanupCall.isError, undefined);
      assert.equal(cleanupCall.structuredContent.ok, true);
      assert.deepEqual(cleanupCall.structuredContent.removed, ['pdf']);
      assert.equal(cleanupCall.structuredContent.trashed.length, 1);
      const trashId = cleanupCall.structuredContent.trashed[0].trashId;

      const restoreCall = await callTool('sm_restore_legacy_trash', { id: trashId });
      assert.equal(restoreCall.isError, undefined);
      assert.equal(restoreCall.structuredContent.ok, true);
      assert.equal(restoreCall.structuredContent.restoredName, 'my-local');
      assert.ok(
        restoreCall.structuredContent.state.legacySkills.some((l) => l.name === 'my-local' && l.kind === 'local-only')
      );
      const restoreMissing = await callTool('sm_restore_legacy_trash', { id: trashId });
      assert.equal(restoreMissing.isError, true);
      assert.equal(restoreMissing.structuredContent.ok, false);
      assert.equal(restoreMissing.structuredContent.error.code, 'NOT_FOUND');

      // Dynamic model tool visibility transitions via settings.modelToolVisibility.
      const toReadonly = await callTool('sm_apply_ops', {
        ops: [{ op: 'settings.modelToolVisibility', visibility: 'readonly' }],
      });
      assert.equal(toReadonly.isError, undefined);
      assert.equal(toReadonly.structuredContent.state.effectiveModelToolVisibility, 'readonly');
      await assertVisibilityMode('readonly');

      const toAll = await callTool('sm_apply_ops', {
        ops: [{ op: 'settings.modelToolVisibility', visibility: 'all' }],
      });
      assert.equal(toAll.isError, undefined);
      assert.equal(toAll.structuredContent.state.effectiveModelToolVisibility, 'all');
      await assertVisibilityMode('all');

      const toOff = await callTool('sm_apply_ops', {
        ops: [{ op: 'settings.modelToolVisibility', visibility: 'off' }],
      });
      assert.equal(toOff.isError, undefined);
      await assertVisibilityMode('off');

      const badVis = await callTool('sm_apply_ops', {
        ops: [{ op: 'settings.modelToolVisibility', visibility: 'bogus' }],
      });
      assert.equal(badVis.isError, true);
      assert.equal(badVis.structuredContent.error.code, 'VALIDATION');

      const rollbackDry = await callTool('sm_rollback_managed_files', { dryRun: true });
      assert.equal(rollbackDry.isError, undefined);
      assert.equal(rollbackDry.structuredContent.ok, true);
      assert.equal(rollbackDry.structuredContent.dryRun, true);
      assert.equal(typeof rollbackDry.structuredContent.hasChanges, 'boolean');

      const missingProjectErr = await callTool('sm_set_project_git_exclude', {
        projectPath: path.join(env.root, 'nope'),
        gitExclude: true,
      });
      assert.equal(missingProjectErr.isError, true);
      assert.equal(missingProjectErr.structuredContent.ok, false);
      assert.equal(missingProjectErr.structuredContent.error.code, 'PROJECT_MISSING');
    } finally {
      client.close();
      env.cleanup();
    }
  });

  it('respects SKILL_MANAGER_MODEL_TOOLS env override on startup', async () => {
    const env = makeTempEnv();
    const client = startMcpClient({
      scriptPath: serverPath,
      dataDir: env.dataDir,
      env: {
        SKILL_MANAGER_HOME_DIR: env.homeDir,
        SKILL_MANAGER_SOURCE_DIR: env.sourceSkillsDir,
        SKILL_MANAGER_GEMINI_CONFIG_DIR: env.geminiConfigDir,
        SKILL_MANAGER_MODEL_TOOLS: 'readonly',
      },
    });
    try {
      await client.sendReq('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'env-vis-test', version: '1.0.0' },
      });
      client.sendNotification('notifications/initialized', {});
      const listRes = await client.sendReq('tools/list', {});
      const getStateTool = listRes.tools.find((t) => t.name === 'sm_get_state');
      const applyTool = listRes.tools.find((t) => t.name === 'sm_apply_ops');
      assert.deepEqual(getStateTool._meta?.ui?.visibility, ['app', 'model']);
      assert.deepEqual(applyTool._meta?.ui?.visibility, ['app']);
    } finally {
      client.close();
      env.cleanup();
    }
  });
});
