import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createSkillManagerStore } from '../src/store.mjs';
import { startMcpClient } from './helpers/mcp-client.mjs';
import { makeTempEnv, readJson, repoRoot, serverPath } from './helpers/store-test-env.mjs';

describe('startup performance caching, async state & bundled server', () => {
  it('getStateAsync matches getState output identically across skills, projects, and groups', async () => {
    const env = makeTempEnv();
    try {
      const projDir = path.join(env.root, 'async-proj');
      fs.mkdirSync(path.join(projDir, '.git', 'info'), { recursive: true });
      fs.writeFileSync(
        path.join(projDir, '.git', 'info', 'exclude'),
        '# >>> skill-manager\n.agents/skills.json\n.agents/.sm-skills/\n# <<< skill-manager\n',
        'utf8'
      );
      fs.mkdirSync(path.join(projDir, '.agents'), { recursive: true });
      fs.writeFileSync(
        path.join(projDir, '.agents', 'skills.json'),
        JSON.stringify({ inherits: [{ path: '~/external-shared.json' }], entries: [] }),
        'utf8'
      );
      fs.writeFileSync(
        path.join(env.projectsIndexDir, 'async-proj.json'),
        JSON.stringify({
          name: 'AsyncProject',
          projectResources: {
            resources: [{ folderUri: `file:///${projDir.replace(/\\/g, '/')}` }],
          },
        }),
        'utf8'
      );

      const store = createSkillManagerStore({
        homeDir: env.homeDir,
        dataDir: env.dataDir,
      });
      const syncState = store.getState({ refresh: false });
      const asyncState = await store.getStateAsync({ refresh: false });
      assert.deepEqual(asyncState, syncState);
      assert.equal(asyncState.projects.length, 1);
      assert.equal(asyncState.projects[0].external.inheritsCount, 1);
      assert.equal(asyncState.projects[0].gitExcluded, true);
    } finally {
      env.cleanup();
    }
  });

  it('persists meta-cache.json across store instances, invalidates on edit/refresh, and recovers from corrupt cache', async () => {
    const env = makeTempEnv();
    const metaCachePath = path.join(env.dataDir, 'meta-cache.json');
    try {
      const store1 = createSkillManagerStore({ homeDir: env.homeDir, dataDir: env.dataDir });
      const first = await store1.getStateAsync({ refresh: false });
      assert.equal(fs.existsSync(metaCachePath), true);
      const cachedJson = readJson(metaCachePath);
      assert.equal(cachedJson.version, 1);
      assert.ok(cachedJson.entries.pdf);

      // Poison a cached description while keeping cacheKey identical to prove fresh store reuses disk cache.
      cachedJson.entries.pdf.description = 'FROM_DISK_CACHE';
      fs.writeFileSync(metaCachePath, JSON.stringify(cachedJson), 'utf8');

      const store2 = createSkillManagerStore({ homeDir: env.homeDir, dataDir: env.dataDir });
      const reused = await store2.getStateAsync({ refresh: false });
      assert.equal(reused.skills.find((s) => s.name === 'pdf').description, 'FROM_DISK_CACHE');

      // refresh: true bypasses and rebuilds disk cache.
      const refreshed = await store2.getStateAsync({ refresh: true });
      assert.notEqual(refreshed.skills.find((s) => s.name === 'pdf').description, 'FROM_DISK_CACHE');
      assert.equal(
        readJson(metaCachePath).entries.pdf.description,
        first.skills.find((s) => s.name === 'pdf').description
      );

      // Modifying SKILL.md invalidates only that entry's cacheKey.
      env.writeSkill(
        'pdf',
        '---\nname: pdf\ndescription: Updated PDF description after edit\n---\n# pdf\nupdated\n'
      );
      const store3 = createSkillManagerStore({ homeDir: env.homeDir, dataDir: env.dataDir });
      const afterEdit = await store3.getStateAsync({ refresh: false });
      assert.equal(
        afterEdit.skills.find((s) => s.name === 'pdf').description,
        'Updated PDF description after edit'
      );

      // Corrupt meta-cache.json must never break state loading.
      fs.writeFileSync(metaCachePath, '{broken json', 'utf8');
      const store4 = createSkillManagerStore({ homeDir: env.homeDir, dataDir: env.dataDir });
      const recovered = await store4.getStateAsync({ refresh: false });
      assert.equal(recovered.mode, 'ready');
      assert.equal(
        recovered.skills.find((s) => s.name === 'pdf').description,
        'Updated PDF description after edit'
      );
    } finally {
      env.cleanup();
    }
  });

  it('parses frontmatter via head-only read for large bodies and falls back for oversized frontmatter', async () => {
    const env = makeTempEnv();
    try {
      env.writeSkill(
        'large-body-skill',
        `---\nname: large-body-skill\ndescription: Fast head read description\n---\n\n${'x'.repeat(20000)}\n`
      );
      env.writeSkill(
        'large-fm-skill',
        `---\nname: large-fm-skill\nnotes: ${'n'.repeat(9500)}\ndescription: Fallback full read description\n---\n\n# body\n`
      );
      const store = createSkillManagerStore({ homeDir: env.homeDir, dataDir: env.dataDir });
      const syncState = store.getState({ refresh: true });
      const asyncState = await store.getStateAsync({ refresh: true });

      for (const st of [syncState, asyncState]) {
        const lb = st.skills.find((s) => s.name === 'large-body-skill');
        const lf = st.skills.find((s) => s.name === 'large-fm-skill');
        assert.equal(lb.valid, true);
        assert.equal(lb.description, 'Fast head read description');
        assert.equal(lf.valid, true);
        assert.equal(lf.description, 'Fallback full read description');
      }
    } finally {
      env.cleanup();
    }
  });

  it('warmup is strictly read-only and never creates state.json', async () => {
    const env = makeTempEnv();
    try {
      const store = createSkillManagerStore({ homeDir: env.homeDir, dataDir: env.dataDir });
      assert.equal(fs.existsSync(env.statePath), false);
      await store.warmup();
      assert.equal(fs.existsSync(env.statePath), false);
    } finally {
      env.cleanup();
    }
  });

  it('prevents an older in-flight async scan from overwriting newer refresh cache state', async () => {
    const env = makeTempEnv();
    const metaCachePath = path.join(env.dataDir, 'meta-cache.json');
    try {
      const store = createSkillManagerStore({ homeDir: env.homeDir, dataDir: env.dataDir });
      await store.getStateAsync({ refresh: false });

      const staleWarmup = store.warmup();
      env.writeSkill(
        'late-added-skill',
        '---\nname: late-added-skill\ndescription: Added during warmup\n---\n# late\n'
      );
      const refreshed = store.getState({ refresh: true });
      await staleWarmup;

      assert.ok(refreshed.skills.some((s) => s.name === 'late-added-skill'));
      const cacheAfter = readJson(metaCachePath);
      assert.ok(cacheAfter.entries['late-added-skill']);
      const nextRead = await store.getStateAsync({ refresh: false });
      assert.ok(nextRead.skills.some((s) => s.name === 'late-added-skill'));
    } finally {
      env.cleanup();
    }
  });

  it('bundled dist/server.mjs responds to initialize, tools/list, resources/read, and sm_get_state over stdio', async () => {
    const bundledServerPath = path.join(repoRoot, 'dist', 'server.mjs');
    assert.equal(fs.existsSync(bundledServerPath), true, 'dist/server.mjs must exist (run npm run build)');
    const env = makeTempEnv();
    const client = startMcpClient({
      scriptPath: bundledServerPath,
      dataDir: env.dataDir,
      env: { SKILL_MANAGER_HOME_DIR: env.homeDir },
    });

    try {
      const initRes = await client.sendReq('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'bundle-smoke', version: '1.0.0' },
      });
      assert.ok(initRes.capabilities?.tools);
      assert.ok(initRes.capabilities?.resources);
      client.sendNotification('notifications/initialized', {});

      const toolsRes = await client.sendReq('tools/list', {});
      assert.ok(toolsRes.tools.some((t) => t.name === 'sm_get_state'));

      const resRead = await client.sendReq('resources/read', { uri: 'ui://skill-manager/app.html' });
      assert.equal(resRead.contents[0].mimeType, 'text/html;profile=mcp-app');
      assert.match(resRead.contents[0].text, /<!doctype html>/i);

      const stateCall = await client.sendReq('tools/call', { name: 'sm_get_state', arguments: { refresh: false } });
      assert.equal(stateCall.isError, undefined);
      assert.equal(stateCall.structuredContent.ok, true);
      assert.equal(stateCall.structuredContent.sourceStatus.totalSkills, 7);
    } finally {
      client.close();
      env.cleanup();
    }
  });

  it('respects SKILL_MANAGER_APP_HTML env override on dist/server.mjs and trims blank values', async () => {
    const env = makeTempEnv();
    const bundledServerPath = path.join(repoRoot, 'dist', 'server.mjs');
    const customHtmlPath = path.join(env.root, 'custom-app.html');
    const customHtml = '<!doctype html><html><body>custom-override-marker</body></html>';
    fs.writeFileSync(customHtmlPath, customHtml, 'utf8');

    const overrideClient = startMcpClient({
      scriptPath: bundledServerPath,
      dataDir: env.dataDir,
      env: { SKILL_MANAGER_HOME_DIR: env.homeDir, SKILL_MANAGER_APP_HTML: customHtmlPath },
    });
    const blankClient = startMcpClient({
      scriptPath: serverPath,
      dataDir: env.dataDir,
      env: { SKILL_MANAGER_HOME_DIR: env.homeDir, SKILL_MANAGER_APP_HTML: '   ' },
    });

    try {
      await overrideClient.sendReq('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'env-override-test', version: '1.0.0' },
      });
      overrideClient.sendNotification('notifications/initialized', {});
      const overrideRead = await overrideClient.sendReq('resources/read', { uri: 'ui://skill-manager/app.html' });
      assert.equal(overrideRead.contents[0].text, customHtml);

      await blankClient.sendReq('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'env-blank-test', version: '1.0.0' },
      });
      blankClient.sendNotification('notifications/initialized', {});
      const blankRead = await blankClient.sendReq('resources/read', { uri: 'ui://skill-manager/app.html' });
      assert.match(blankRead.contents[0].text, /<!doctype html>/i);
      assert.notEqual(blankRead.contents[0].text, customHtml);
    } finally {
      overrideClient.close();
      blankClient.close();
      env.cleanup();
    }
  });
});

