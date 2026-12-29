import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fsPathToFileUri, getPreviewActionFlags, normalizeStateData } from '../src/ui/state.mjs';
import { createApi } from '../src/ui/api.mjs';
import { logoSvg } from '../src/ui/logo.mjs';
import { createSwitchDom } from '../src/ui/dom.mjs';
import { renderAlerts } from '../src/ui/views/alerts.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

describe('单源 Logo 一致性与结构约束', () => {
  it('assets/logo.svg is byte-identical to logoSvg({ size: 128 })', () => {
    const filePath = path.join(rootDir, 'assets', 'logo.svg');
    const onDisk = fs.readFileSync(filePath, 'utf8');
    const generated = logoSvg({ size: 128 });
    assert.equal(onDisk, generated);
    assert.equal(logoSvg(), generated);
  });

  it('supports size parameter without gradients, ids, or media-query theme forks', () => {
    const small = logoSvg({ size: 26 });
    assert.match(small, /width="26" height="26" viewBox="0 0 128 128"/);
    assert.equal(small, logoSvg({ size: 26 }));

    const base = logoSvg({ size: 128 });
    for (const forbidden of ['<defs', '<linearGradient', '<radialGradient', 'id=', 'url(#', 'prefers-color-scheme', '<style']) {
      assert.equal(base.includes(forbidden), false, `logo must not contain ${forbidden}`);
    }

    assert.match(logoSvg({ size: '128" onload="x' }), /width="128" height="128"/);
  });

  it('has solid #4F46E5 rounded plate, two cards, two clear switches, and >=12px bar-to-switch gaps', () => {
    const svg = logoSvg({ size: 128 });
    assert.ok(svg.includes('<rect x="0" y="0" width="128" height="128" rx="28" fill="#4F46E5"/>'));
    assert.ok(svg.includes('width="72" height="60" rx="12"'));
    assert.ok(svg.includes('width="84" height="74" rx="14" fill="#FFFFFF"'));

    const barMatch = svg.match(/<rect x="(\d+)" y="52\.5" width="(\d+)" height="7"/);
    const sw1Match = svg.match(/<rect x="(\d+)" y="49" width="24" height="14"[^>]*fill="#4F46E5"/);
    const sw2Match = svg.match(/<rect x="(\d+)" y="75" width="24" height="14"[^>]*fill="#E2E8F0"/);
    assert.ok(barMatch && sw1Match && sw2Match, 'bars and two distinct switches exist');

    const barRight = Number(barMatch[1]) + Number(barMatch[2]);
    const sw1X = Number(sw1Match[1]);
    const sw2X = Number(sw2Match[1]);
    assert.ok(sw1X - barRight >= 12, `on-switch gap ${sw1X - barRight} must be >= 12px`);
    assert.ok(sw2X - barRight >= 12, `off-switch gap ${sw2X - barRight} must be >= 12px`);
  });
});

describe('ui dom: createSwitchDom 回归校验', () => {
  it('attaches sm-switch class to root label so absolute switch input stays scoped', () => {
    const prevDoc = globalThis.document;
    const makeEl = (tag) => {
      const attrs = new Map();
      const classes = new Set();
      let className = '';
      const el = {
        tagName: tag.toUpperCase(),
        children: [],
        dataset: {},
        title: '',
        checked: false,
        disabled: false,
        type: '',
        get className() {
          return className;
        },
        set className(val) {
          className = String(val || '');
          classes.clear();
          for (const part of className.split(/\s+/).filter(Boolean)) classes.add(part);
        },
        classList: {
          add(...names) {
            for (const n of names) classes.add(n);
            className = Array.from(classes).join(' ');
          },
          toggle(name, force) {
            const on = force === undefined ? !classes.has(name) : Boolean(force);
            if (on) classes.add(name);
            else classes.delete(name);
            className = Array.from(classes).join(' ');
          },
          contains(name) {
            return classes.has(name);
          },
        },
        setAttribute(k, v) {
          attrs.set(k, String(v));
        },
        getAttribute(k) {
          return attrs.get(k) ?? null;
        },
        appendChild(child) {
          el.children.push(child);
          return child;
        },
        append(...nodes) {
          el.children.push(...nodes);
        },
        querySelector(sel) {
          if (sel === 'input') {
            return el.children.find((c) => c.tagName === 'INPUT') || null;
          }
          return null;
        },
      };
      return el;
    };

    globalThis.document = { createElement: makeEl };
    try {
      const label = createSwitchDom({ action: 'toggle-global-group', label: '测试开关' });
      assert.equal(label.classList.contains('sm-switch'), true);
      assert.equal(label.querySelector('input').className, 'sm-switch-input');
    } finally {
      globalThis.document = prevDoc;
    }
  });
});

describe('P2 MCP App host integration helpers', () => {
  it('converts POSIX, Windows drive, UNC, and Unicode paths to file:// URIs', () => {
    assert.equal(fsPathToFileUri(''), '');
    assert.equal(fsPathToFileUri(null), '');
    assert.equal(fsPathToFileUri('/a/b c/SKILL.md'), 'file:///a/b%20c/SKILL.md');
    assert.equal(
      fsPathToFileUri('C:\\Users\\me\\中文 dir\\SKILL.md'),
      'file:///C:/Users/me/%E4%B8%AD%E6%96%87%20dir/SKILL.md',
    );
    assert.equal(
      fsPathToFileUri('\\\\server\\share\\folder name\\SKILL.md'),
      'file://server/share/folder%20name/SKILL.md',
    );
    assert.equal(fsPathToFileUri('file:///existing/SKILL.md'), 'file:///existing/SKILL.md');
  });

  it('handles openFileInHost schema validation, isError, and -32601 fallback', async () => {
    const okApi = createApi({
      request: async (payload, schema) => {
        assert.equal(payload.method, 'com.google.antigravity/toggle-aux-pane');
        assert.equal(payload.params.tabType, 'fileView');
        assert.equal(payload.params.uri, 'file:///tmp/demo/SKILL.md');
        assert.ok(schema && typeof schema.parse === 'function', 'must pass Zod schema to app.request');
        return schema.parse({});
      },
    });
    assert.deepEqual(await okApi.openFileInHost('/tmp/demo/SKILL.md'), { ok: true });

    const errApi = createApi({
      request: async (_payload, schema) => schema.parse({ isError: true }),
    });
    const errRes = await errApi.openFileInHost('/tmp/demo/SKILL.md');
    assert.equal(errRes.ok, false);
    assert.equal(errRes.unsupported, false);

    const unsupportedApi = createApi({
      request: async () => {
        const err = new Error('Method not found');
        err.code = -32601;
        throw err;
      },
    });
    const unsupRes = await unsupportedApi.openFileInHost('/tmp/demo/SKILL.md');
    assert.equal(unsupRes.ok, false);
    assert.equal(unsupRes.unsupported, true);
  });

  it('attaches skill preview context with metadata, truncation, and negative checks', async () => {
    const missingApi = createApi({});
    await assert.rejects(() => missingApi.attachSkillToContext({ name: 'a', content: 'hi' }));

    let captured = null;
    const api = createApi({
      updateModelContext: async (payload) => {
        captured = payload;
      },
    });
    await api.attachSkillToContext({
      name: 'demo-skill',
      path: '/skills/demo-skill/SKILL.md',
      content: 'x'.repeat(13000),
    });
    assert.ok(captured);
    assert.equal(captured.content.length, 1);
    const block = captured.content[0];
    assert.equal(block.type, 'text');
    assert.deepEqual(block._meta, {
      'com.google.antigravity/ui': {
        label: 'Skill: demo-skill',
        description: '/skills/demo-skill/SKILL.md',
      },
    });
    assert.match(block.text, /内容已截断/);

    await api.attachSkillToContext({ name: 'short-skill', content: 'hello world' });
    assert.doesNotMatch(captured.content[0].text, /内容已截断/);
    assert.equal(captured.content[0]._meta['com.google.antigravity/ui'].description, 'short-skill');
  });

  it('gates preview actions by state and hostCapabilities', () => {
    const valid = { path: '/a/SKILL.md', exists: true, loading: false, error: '' };
    assert.deepEqual(getPreviewActionFlags(valid, {}), { canAct: true, canAttach: false });
    assert.deepEqual(getPreviewActionFlags(valid, { updateModelContext: {} }), {
      canAct: true,
      canAttach: true,
    });
    assert.deepEqual(getPreviewActionFlags({ ...valid, loading: true }, { updateModelContext: {} }), {
      canAct: false,
      canAttach: false,
    });
    assert.deepEqual(getPreviewActionFlags({ ...valid, exists: false }, { updateModelContext: {} }), {
      canAct: false,
      canAttach: false,
    });
    assert.deepEqual(getPreviewActionFlags({ ...valid, error: 'boom' }, { updateModelContext: {} }), {
      canAct: false,
      canAttach: false,
    });
  });

  it('renders SKILL_MANAGER_SOURCE_DIR guidance and refresh button when source dir is missing', () => {
    let html = '';
    const root = {
      innerHTML: '',
      contains: () => false,
      querySelector: () => null,
      get childNodes() {
        return [];
      },
    };
    Object.defineProperty(root, 'innerHTML', {
      get: () => html,
      set: (v) => {
        html = String(v);
      },
    });
    const prevDoc = globalThis.document;
    globalThis.document = { activeElement: null };
    try {
      renderAlerts(root, {
        data: {
          mode: 'ready',
          sourceStatus: { exists: false, error: '源目录不存在' },
          paths: { sourceSkillsDir: '/missing/skills' },
          legacySkills: [],
          trashItems: [],
        },
      });
    } finally {
      globalThis.document = prevDoc;
    }
    assert.match(html, /SKILL_MANAGER_SOURCE_DIR/);
    assert.match(html, /data-action="refresh"/);
    assert.match(html, /重新扫描/);
  });

  it('binds all 6 Antigravity host CSS theme tokens with fallbacks in tokens.css', () => {
    const css = fs.readFileSync(path.join(rootDir, 'src', 'ui', 'styles', 'tokens.css'), 'utf8');
    for (const token of [
      '--color-text-tertiary',
      '--color-border-secondary',
      '--color-ring-primary',
      '--color-text-success',
      '--color-text-warning',
      '--color-text-danger',
    ]) {
      assert.match(css, new RegExp(`var\\(${token},\\s*[^)]+\\)`), `missing host variable fallback for ${token}`);
    }
  });

  it('normalizes undoHistory fallback and modelToolVisibility defaults', () => {
    const fallback = normalizeStateData({
      undoAvailable: { token: 't1', label: 'last' },
    });
    assert.equal(fallback.modelToolVisibility, 'off');
    assert.equal(fallback.effectiveModelToolVisibility, 'off');
    assert.equal(fallback.undoHistory.length, 1);
    assert.equal(fallback.undoHistory[0].token, 't1');

    const explicit = normalizeStateData({
      modelToolVisibility: 'readonly',
      effectiveModelToolVisibility: 'all',
      modelToolVisibilityEnvOverride: 'all',
      undoHistory: [{ token: 't2' }, { token: 't1' }],
    });
    assert.equal(explicit.modelToolVisibility, 'readonly');
    assert.equal(explicit.effectiveModelToolVisibility, 'all');
    assert.equal(explicit.modelToolVisibilityEnvOverride, 'all');
    assert.equal(explicit.undoHistory.length, 2);
  });
});
