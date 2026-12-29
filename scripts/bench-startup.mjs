import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    entry: 'src/server.mjs',
    runs: 7,
    skills: 248,
    projects: 12,
    real: false,
    json: false,
  };
  for (const arg of argv) {
    if (arg.startsWith('--entry=')) opts.entry = arg.slice('--entry='.length);
    else if (arg.startsWith('--runs=')) opts.runs = Math.max(1, Math.floor(Number(arg.slice('--runs='.length)) || 7));
    else if (arg.startsWith('--skills=')) opts.skills = Math.max(1, Math.floor(Number(arg.slice('--skills='.length)) || 248));
    else if (arg.startsWith('--projects=')) opts.projects = Math.max(0, Math.floor(Number(arg.slice('--projects='.length)) || 12));
    else if (arg === '--real') opts.real = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/bench-startup.mjs [--entry=src/server.mjs] [--runs=7] [--skills=248] [--projects=12] [--real] [--json]');
      process.exit(0);
    }
  }
  return opts;
}

function summarize(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const n = sorted.length;
  const pick = (p) => sorted[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))];
  const mid = Math.floor(n / 2);
  const median = n % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return {
    median: +median.toFixed(1),
    p95: +pick(0.95).toFixed(1),
    min: +sorted[0].toFixed(1),
    max: +sorted[n - 1].toFixed(1),
  };
}

function aggregateRuns(runs) {
  const metrics = [
    'spawn_to_init_ms',
    'tools_list_ms',
    'read_html_ms',
    'get_state_first_ms',
    'get_state_warm_ms',
    'total_first_ready_ms',
  ];
  const stats = {};
  for (const m of metrics) {
    stats[m] = summarize(runs.map((r) => r[m]));
  }
  return {
    stats,
    payload: {
      html_kb: runs[0]?.html_kb ?? 0,
      state_kb: runs[0]?.state_kb ?? 0,
    },
    runs,
  };
}

async function runSingleProcess({ entryAbs, dataDir, env }) {
  const t0 = performance.now();
  const child = spawn(process.execPath, [entryAbs, `--data-dir=${dataDir}`], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let stdoutBuf = '';
  let stderrBuf = '';
  const pending = new Map();
  let seq = 1;

  child.stderr.on('data', (chunk) => {
    stderrBuf += chunk.toString('utf8');
  });

  child.stdout.on('data', (chunk) => {
    stdoutBuf += chunk.toString('utf8');
    let nl;
    while ((nl = stdoutBuf.indexOf('\n')) >= 0) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.id !== undefined && pending.has(msg.id)) {
          const handler = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) handler.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          else handler.resolve(msg.result);
        }
      } catch {
        // ignore non-JSON lines
      }
    }
  });

  const exited = new Promise((_, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      reject(new Error(`Server exited early (code=${code}, signal=${signal}): ${stderrBuf}`));
    });
  });

  const sendReq = (method, params = {}) =>
    Promise.race([
      new Promise((resolve, reject) => {
        const id = seq++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`Timeout waiting for ${method}. stderr=${stderrBuf}`));
        }, 30000);
        pending.set(id, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      }),
      exited,
    ]);

  const sendNotify = (method, params = {}) => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  };

  try {
    await sendReq('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'sm-bench', version: '1.0.0' },
    });
    const tInit = performance.now();

    sendNotify('notifications/initialized', {});
    await sendReq('tools/list', {});
    const tTools = performance.now();

    const htmlRes = await sendReq('resources/read', { uri: 'ui://skill-manager/app.html' });
    const tHtml = performance.now();

    const state1 = await sendReq('tools/call', { name: 'sm_get_state', arguments: { refresh: false } });
    const tState1 = performance.now();

    await sendReq('tools/call', { name: 'sm_get_state', arguments: { refresh: false } });
    const tState2 = performance.now();

    return {
      spawn_to_init_ms: +(tInit - t0).toFixed(1),
      tools_list_ms: +(tTools - tInit).toFixed(1),
      read_html_ms: +(tHtml - tTools).toFixed(1),
      get_state_first_ms: +(tState1 - tHtml).toFixed(1),
      get_state_warm_ms: +(tState2 - tState1).toFixed(1),
      total_first_ready_ms: +(tState1 - t0).toFixed(1),
      html_kb: +(Buffer.byteLength(JSON.stringify(htmlRes), 'utf8') / 1024).toFixed(1),
      state_kb: +(Buffer.byteLength(JSON.stringify(state1), 'utf8') / 1024).toFixed(1),
    };
  } finally {
    pending.clear();
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
}

async function setupSyntheticFixture({ skillsCount, projectsCount }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-bench-'));
  const homeDir = path.join(tmp, 'home');
  const srcDir = path.join(homeDir, '.cc-switch', 'skills');
  const cfgDir = path.join(homeDir, '.gemini', 'config');
  const projIdx = path.join(cfgDir, 'projects');
  const dataDir = path.join(tmp, 'data');
  const undoDir = path.join(dataDir, 'undo');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.mkdirSync(projIdx, { recursive: true });
  fs.mkdirSync(undoDir, { recursive: true });

  const bodyPad =
    '## Documentation\n' +
    'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(140) +
    '\n';
  for (let i = 0; i < skillsCount; i += 1) {
    const name = `skill-${String(i).padStart(3, '0')}`;
    const dir = path.join(srcDir, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Realistic skill description for startup latency benchmark item ${i}\n---\n\n${bodyPad}`,
      'utf8'
    );
  }

  for (let i = 0; i < projectsCount; i += 1) {
    const projDir = path.join(tmp, `proj-${i}`);
    fs.mkdirSync(path.join(projDir, '.git', 'info'), { recursive: true });
    fs.writeFileSync(
      path.join(projDir, '.git', 'info', 'exclude'),
      '# >>> skill-manager\n.agents/skills.json\n.agents/.sm-skills/\n# <<< skill-manager\n',
      'utf8'
    );
    if (i < Math.ceil(projectsCount / 2)) {
      fs.mkdirSync(path.join(projDir, '.agents'), { recursive: true });
      fs.writeFileSync(
        path.join(projDir, '.agents', 'skills.json'),
        JSON.stringify({
          entries: [{ path: '.agents/.sm-skills', include_only: ['skill-001', 'skill-002'] }],
        }),
        'utf8'
      );
    }
    fs.writeFileSync(
      path.join(projIdx, `p-${i}.json`),
      JSON.stringify({
        name: `Project ${i}`,
        projectResources: {
          resources: [{ folderUri: `file:///${projDir.replace(/\\/g, '/')}` }],
        },
      }),
      'utf8'
    );
  }

  // Seed initial state.json once so benchmarks don't measure first-ever write init.
  const { createSkillManagerStore } = await import(pathToFileURL(path.join(rootDir, 'src', 'store.mjs')).href);
  const initStore = createSkillManagerStore({ homeDir, dataDir });
  initStore.getState();

  const stateObj = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
  for (let i = 0; i < 10; i += 1) {
    fs.writeFileSync(
      path.join(undoDir, `undo-${i}.json`),
      JSON.stringify({
        token: `tok-${i}`,
        label: `bench-op-${i}`,
        createdAt: new Date(Date.now() - i * 1000).toISOString(),
        expiresAt: new Date(Date.now() + 86400000).toISOString(),
        baseRevision: 10 + i,
        state: stateObj,
      }),
      'utf8'
    );
  }

  return {
    mode: 'synthetic',
    tmp,
    dataDir,
    env: { ...process.env, SKILL_MANAGER_HOME_DIR: homeDir },
    cleanup() {
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

function setupRealFixture() {
  const realHome = os.homedir();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sm-bench-real-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  const realStatePath = path.join(realHome, '.gemini', 'config', 'skill-manager-data', 'state.json');
  const tmpStatePath = path.join(dataDir, 'state.json');
  if (fs.existsSync(realStatePath)) {
    fs.copyFileSync(realStatePath, tmpStatePath);
  } else {
    // Write a minimal valid state in temp dataDir so --real never initializes
    // or writes to the user's real ~/.gemini/config directory.
    fs.writeFileSync(
      tmpStatePath,
      JSON.stringify(
        {
          version: 1,
          seeded: true,
          revision: 1,
          tokenBudget: 10000,
          globalGroups: [],
          globalEnabledGroupIds: [],
          projects: {},
          managedLayerPaths: [],
          requestCache: [],
        },
        null,
        2
      ) + '\n',
      'utf8'
    );
  }

  return {
    mode: 'real-readonly',
    tmp,
    dataDir,
    env: { ...process.env },
    cleanup() {
      fs.rmSync(tmp, { recursive: true, force: true });
    },
  };
}

function removeMetaCache(dataDir) {
  const p = path.join(dataDir, 'meta-cache.json');
  try {
    if (fs.existsSync(p)) fs.unlinkSync(p);
  } catch {
    // ignore
  }
}

function formatTable(report) {
  const lines = [];
  lines.push(`Entry: ${report.entry} (${report.entry_kb} KiB) | Mode: ${report.mode} | Runs: ${report.runs} | HTML: ${report.cold.payload.html_kb} KiB | State: ${report.cold.payload.state_kb} KiB`);
  lines.push('');
  for (const [label, data] of [['COLD CACHE (meta-cache deleted)', report.cold], ['REOPEN (meta-cache retained, fresh process)', report.reopen]]) {
    lines.push(`[${label}]`);
    lines.push('  metric                  median      p95      min      max');
    for (const [k, s] of Object.entries(data.stats)) {
      lines.push(
        `  ${k.padEnd(22)} ${String(s.median).padStart(7)}  ${String(s.p95).padStart(7)}  ${String(s.min).padStart(7)}  ${String(s.max).padStart(7)}`
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const entryAbs = path.resolve(rootDir, opts.entry);
  if (!fs.existsSync(entryAbs)) {
    console.error(`Entry file not found: ${entryAbs}`);
    process.exit(1);
  }
  const entryKb = +(fs.statSync(entryAbs).size / 1024).toFixed(1);
  const fixture = opts.real
    ? setupRealFixture()
    : await setupSyntheticFixture({ skillsCount: opts.skills, projectsCount: opts.projects });

  try {
    const coldRuns = [];
    for (let i = 0; i < opts.runs; i += 1) {
      removeMetaCache(fixture.dataDir);
      coldRuns.push(await runSingleProcess({ entryAbs, dataDir: fixture.dataDir, env: fixture.env }));
    }

    // Prime meta-cache.json once before reopen measurements.
    await runSingleProcess({ entryAbs, dataDir: fixture.dataDir, env: fixture.env });

    const reopenRuns = [];
    for (let i = 0; i < opts.runs; i += 1) {
      reopenRuns.push(await runSingleProcess({ entryAbs, dataDir: fixture.dataDir, env: fixture.env }));
    }

    const report = {
      entry: opts.entry,
      entry_kb: entryKb,
      mode: fixture.mode,
      runs: opts.runs,
      skills: opts.real ? null : opts.skills,
      projects: opts.real ? null : opts.projects,
      meta_cache_created: fs.existsSync(path.join(fixture.dataDir, 'meta-cache.json')),
      cold: aggregateRuns(coldRuns),
      reopen: aggregateRuns(reopenRuns),
    };

    if (opts.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatTable(report));
    }
  } finally {
    fixture.cleanup();
  }
}

await main();
