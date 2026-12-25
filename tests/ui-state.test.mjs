import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  tokenizeQuery,
  matchesQuery,
  filterSkills,
  sortSkills,
  querySkills,
  getGitExcludeDisplayState,
  getProjectOverlayState,
  computeTokenDelta,
  previewMembershipChange,
  pathKey,
  sameProjectPath,
  findProjectByPath,
  isHexColor,
  safeColor,
  getMissingSkillNames,
  collectMissingRefs,
  computeProjectStats,
  getRangeNames,
  buildGroupSkillItems,
} from '../src/ui/state.mjs';
import { logoSvg } from '../src/ui/logo.mjs';
import { createSwitchDom } from '../src/ui/dom.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const SKILLS = [
  {
    name: 'pdf-extract',
    displayName: 'pdf-extract',
    description: 'Extract PDF 表格 and invoices',
    tokens: 120,
    valid: true,
    updatedAt: '2026-12-01T00:00:00.000Z',
    groupIds: ['general'],
    isGlobalEnabled: true,
  },
  {
    name: 'paper-review',
    displayName: 'paper-review',
    description: '论文审稿与 PDF 校对工具',
    tokens: 450,
    valid: true,
    updatedAt: '2026-12-20T00:00:00.000Z',
    groupIds: ['academic', 'general'],
    isGlobalEnabled: false,
  },
  {
    name: 'tidy',
    displayName: 'clean-tidy',
    nameMismatch: true,
    description: 'Clean code files',
    tokens: 80,
    valid: true,
    updatedAt: '2026-11-01T00:00:00.000Z',
    groupIds: [],
    isGlobalEnabled: true,
  },
  {
    name: 'broken-one',
    displayName: 'broken-one',
    description: '',
    tokens: 40,
    valid: false,
    issue: '缺少 YAML frontmatter',
    updatedAt: null,
    groupIds: ['hardware'],
    isGlobalEnabled: false,
  },
];

describe('ui state: 分词与多词 AND 搜索', () => {
  it('tokenizes case-insensitively, trims whitespace, dedupes, and handles empty input', () => {
    assert.deepEqual(tokenizeQuery('  PDF\t表格\nPDF  '), ['pdf', '表格']);
    assert.deepEqual(tokenizeQuery('　论文　综述　'), ['论文', '综述']);
    assert.deepEqual(tokenizeQuery(''), []);
    assert.deepEqual(tokenizeQuery(null), []);
    assert.deepEqual(tokenizeQuery(undefined), []);
  });

  it('matches every token with AND semantics across name, displayName, and description regardless of order', () => {
    const item = SKILLS[0];
    assert.equal(matchesQuery(item, 'PDF 表格'), true);
    assert.equal(matchesQuery(item, '表格 pdf'), true);
    assert.equal(matchesQuery(item, 'pdf 不存在词'), false);
    assert.equal(matchesQuery(item, ''), true);
    assert.equal(matchesQuery(item, ['pdf', 'invoice']), true);
    // displayName and frontmatter mismatch names are searchable too.
    assert.equal(matchesQuery(SKILLS[2], 'clean-tidy'), true);
    assert.equal(matchesQuery(SKILLS[2], 'tidy clean'), true);
    assert.equal(matchesQuery(SKILLS[1], '论文 pdf'), true);
    assert.equal(matchesQuery(SKILLS[1], 'pdf 表格'), false);
  });

  it('combines tokenized search with filterSkills without mutating inputs', () => {
    const snapshot = SKILLS.map((s) => s.name);
    const found = filterSkills(SKILLS, { filter: 'all', query: 'pdf 校对' });
    assert.deepEqual(found.map((s) => s.name), ['paper-review']);
    assert.deepEqual(SKILLS.map((s) => s.name), snapshot);
  });
});

describe('ui state: 过滤', () => {
  it('supports library filters all / global-enabled / ungrouped / invalid / missing', () => {
    assert.equal(filterSkills(SKILLS, { filter: 'all' }).length, 4);
    assert.deepEqual(
      filterSkills(SKILLS, { filter: 'global-enabled' }).map((s) => s.name),
      ['pdf-extract', 'tidy'],
    );
    assert.deepEqual(
      filterSkills(SKILLS, { filter: 'ungrouped' }).map((s) => s.name),
      ['tidy'],
    );
    assert.deepEqual(
      filterSkills(SKILLS, { filter: 'invalid' }).map((s) => s.name),
      ['broken-one'],
    );
    const ghosts = [{ name: 'gone', missing: true, groupIds: [] }];
    assert.deepEqual(
      filterSkills([...SKILLS, ...ghosts], { filter: 'missing' }).map((s) => s.name),
      ['gone'],
    );
    assert.deepEqual(
      filterSkills([...SKILLS, ...ghosts], { filter: 'ungrouped' }).map((s) => s.name),
      ['tidy'],
      'ghost references must not be counted as ungrouped library skills',
    );
  });

  it('supports group membership filters checked / unchecked via memberNames or groupId', () => {
    const checked = filterSkills(SKILLS, { filter: 'checked', memberNames: ['pdf-extract', 'broken-one'] });
    assert.deepEqual(checked.map((s) => s.name).sort(), ['broken-one', 'pdf-extract']);
    const unchecked = filterSkills(SKILLS, { filter: 'unchecked', memberNames: ['pdf-extract', 'broken-one'] });
    assert.deepEqual(unchecked.map((s) => s.name).sort(), ['paper-review', 'tidy']);

    const byGroup = filterSkills(SKILLS, { filter: 'checked', groupId: 'general' });
    assert.deepEqual(byGroup.map((s) => s.name).sort(), ['paper-review', 'pdf-extract']);
  });

  it('builds group ghost placeholder rows only for missing references and filters them via missing chip', () => {
    const group = { id: 'g1', name: '测试组', skills: ['pdf-extract', 'ghost-skill'] };
    const all = buildGroupSkillItems({ skills: SKILLS, group, filter: 'all', query: '' });
    assert.ok(all.some((i) => i.missing && i.name === 'ghost-skill' && i.hideCheckbox));

    const missingOnly = buildGroupSkillItems({ skills: SKILLS, group, filter: 'missing', query: '' });
    assert.deepEqual(missingOnly.map((i) => i.name), ['ghost-skill']);

    const uncheckedOnly = buildGroupSkillItems({ skills: SKILLS, group, filter: 'unchecked', query: '' });
    assert.equal(uncheckedOnly.some((i) => i.missing), false);
    assert.ok(uncheckedOnly.every((i) => !['pdf-extract', 'ghost-skill'].includes(i.name)));
  });
});

describe('ui state: 排序', () => {
  it('sorts by name, Token↓, description length↓, updated time↓, and group count without mutating input', () => {
    const copy = [...SKILLS];
    assert.deepEqual(sortSkills(SKILLS, 'name').map((s) => s.name), [
      'broken-one',
      'paper-review',
      'pdf-extract',
      'tidy',
    ]);
    assert.deepEqual(sortSkills(SKILLS, 'tokens-desc').map((s) => s.name), [
      'paper-review',
      'pdf-extract',
      'tidy',
      'broken-one',
    ]);
    assert.deepEqual(sortSkills(SKILLS, 'desc-len-desc').map((s) => s.name), [
      'pdf-extract',
      'tidy',
      'paper-review',
      'broken-one',
    ]);
    assert.deepEqual(sortSkills(SKILLS, 'updated-desc').map((s) => s.name), [
      'paper-review',
      'pdf-extract',
      'tidy',
      'broken-one',
    ]);
    assert.deepEqual(sortSkills(SKILLS, 'groups-desc').map((s) => s.name), [
      'paper-review',
      'broken-one',
      'pdf-extract',
      'tidy',
    ]);
    assert.deepEqual(SKILLS.map((s) => s.name), copy.map((s) => s.name));
  });

  it('applies filter then sort in querySkills', () => {
    const res = querySkills(SKILLS, { filter: 'global-enabled', query: '', sortBy: 'tokens-desc' });
    assert.deepEqual(res.map((s) => s.name), ['pdf-extract', 'tidy']);
  });
});

describe('ui state: 项目全局分组 4 态真值表', () => {
  it('maps all 4 combinations of (globalEnabled, pinned) and never locks redundant pins', () => {
    const rows = [
      { g: false, p: false, key: 'off', effective: false },
      { g: false, p: true, key: 'project-only', effective: true },
      { g: true, p: false, key: 'inherited', effective: true },
      { g: true, p: true, key: 'redundant-pin', effective: true },
    ];
    const seenLabels = new Set();

    for (const row of rows) {
      const st = getProjectOverlayState(row.g, row.p);
      assert.equal(st.key, row.key);
      assert.equal(st.globalEnabled, row.g);
      assert.equal(st.pinned, row.p);
      assert.equal(st.effective, row.effective);
      assert.equal(st.switchChecked, row.p);
      assert.equal(st.nextPinned, !row.p);
      assert.equal(st.canToggle, true, `${row.key} must remain toggleable`);
      assert.equal(st.locked, false);
      assert.equal(st.redundantPin, row.g && row.p);
      assert.ok(st.label && st.hint);
      seenLabels.add(st.label);
    }
    assert.equal(seenLabels.size, 4, 'all 4 states should have distinct labels');
  });

  it('also accepts object argument form for readability', () => {
    const st = getProjectOverlayState({ globalEnabled: true, pinned: true });
    assert.equal(st.key, 'redundant-pin');
    assert.equal(st.nextPinned, false);
    assert.equal(st.canToggle, true);
  });
});

describe('ui state: .git/info/exclude 展示状态', () => {
  it('distinguishes all 5 combinations of (hasSkillsJson, gitExclude, gitExcluded)', () => {
    assert.deepEqual(
      getGitExcludeDisplayState({ hasSkillsJson: true, gitExclude: true, gitExcluded: true }),
      {
        state: 'active',
        prefLabel: '偏好：开启',
        prefBadgeKind: 'accent',
        actualLabel: '实况：已忽略',
        actualBadgeKind: 'ok',
        hint: '',
        mismatch: false,
        pendingSync: false,
      },
    );

    const pending = getGitExcludeDisplayState({ hasSkillsJson: false, gitExclude: true, gitExcluded: false });
    assert.equal(pending.state, 'pending-skills-json');
    assert.equal(pending.prefLabel, '偏好：开启');
    assert.equal(pending.prefBadgeKind, 'accent');
    assert.equal(pending.actualLabel, '实况：待生效');
    assert.equal(pending.actualBadgeKind, '');
    assert.equal(pending.mismatch, false);
    assert.equal(pending.pendingSync, true);
    assert.ok(pending.hint.includes('.agents/skills.json'));

    const missingExclude = getGitExcludeDisplayState({ hasSkillsJson: true, gitExclude: true, gitExcluded: false });
    assert.equal(missingExclude.state, 'missing-exclude');
    assert.equal(missingExclude.prefLabel, '偏好：开启');
    assert.equal(missingExclude.prefBadgeKind, 'accent');
    assert.equal(missingExclude.actualLabel, '实况：未忽略');
    assert.equal(missingExclude.actualBadgeKind, 'warn');
    assert.equal(missingExclude.mismatch, true);
    assert.equal(missingExclude.pendingSync, false);
    assert.ok(missingExclude.hint.includes('尚未写入忽略规则'));

    const manualExclude = getGitExcludeDisplayState({ hasSkillsJson: true, gitExclude: false, gitExcluded: true });
    assert.equal(manualExclude.state, 'manual-exclude');
    assert.equal(manualExclude.prefLabel, '偏好：关闭');
    assert.equal(manualExclude.prefBadgeKind, '');
    assert.equal(manualExclude.actualLabel, '实况：已忽略');
    assert.equal(manualExclude.actualBadgeKind, 'warn');
    assert.equal(manualExclude.mismatch, true);
    assert.equal(manualExclude.pendingSync, false);
    assert.ok(manualExclude.hint.includes('手动添加'));

    assert.deepEqual(
      getGitExcludeDisplayState({ hasSkillsJson: false, gitExclude: false, gitExcluded: false }),
      {
        state: 'off',
        prefLabel: '偏好：关闭',
        prefBadgeKind: '',
        actualLabel: '实况：未忽略',
        actualBadgeKind: '',
        hint: '',
        mismatch: false,
        pendingSync: false,
      },
    );
  });
});

describe('ui state: 净增 Token 计算', () => {
  const tokenSkills = [
    { name: 'a', tokens: 100 },
    { name: 'b', tokens: 200 },
    { name: 'c', tokens: 300 },
    { name: 'd', tokens: 400 },
  ];

  it('computes incremental tokens only for newly added and actually removed members (deduped)', () => {
    const d = computeTokenDelta(tokenSkills, ['a', 'b'], ['b', 'c', 'c'], ['a']);
    assert.equal(d.added, 1);
    assert.equal(d.removed, 1);
    assert.equal(d.addedTokens, 300);
    assert.equal(d.removedTokens, 100);
    assert.equal(d.tokensDelta, 200);
    assert.deepEqual(d.next, ['b', 'c']);

    const zero = computeTokenDelta(tokenSkills, ['a', 'b'], ['a'], []);
    assert.equal(zero.added, 0);
    assert.equal(zero.tokensDelta, 0);

    const negative = computeTokenDelta(tokenSkills, ['a', 'b'], [], ['b', 'b']);
    assert.equal(negative.removed, 1);
    assert.equal(negative.tokensDelta, -200);

    const objectForm = computeTokenDelta({
      skills: tokenSkills,
      currentNames: ['a'],
      add: ['c'],
      remove: ['d'],
    });
    assert.equal(objectForm.tokensDelta, 300);
    assert.deepEqual(objectForm.next, ['a', 'c']);
  });

  it('previews add and remove deltas separately for a target group', () => {
    const pv = previewMembershipChange(tokenSkills, ['a'], ['a', 'c']);
    assert.deepEqual(pv, {
      addCount: 1,
      addTokensDelta: 300,
      removeCount: 1,
      removeTokensDelta: -100,
    });
  });

  it('computes 4-layer waterfall project stats with incremental net additions and overlap counts', () => {
    const groups = [
      { id: 'g1', enabled: true, skills: ['a', 'b'] },
      { id: 'g2', enabled: false, skills: ['b', 'c'] },
    ];
    const project = {
      enabledGlobalGroupIds: ['g2'],
      exclusiveGroups: [{ id: 'e1', enabled: true, skills: ['c', 'd'] }],
    };
    const st = computeProjectStats(project, groups, tokenSkills);
    assert.equal(st.globalCount, 2);
    assert.equal(st.globalTokens, 300);
    assert.equal(st.overlayOnlyCount, 1); // c added on top of global
    assert.equal(st.overlayOverlapCount, 1); // b overlaps global
    assert.equal(st.overlayTokensDelta, 300);
    assert.equal(st.exclusiveOnlyCount, 1); // d added on top of global+overlay
    assert.equal(st.exclusiveOverlapCount, 1); // c overlaps upper layers
    assert.equal(st.exclusiveTokensDelta, 400);
    assert.equal(st.overlayCount, 2);
    assert.equal(st.mergedCount, 4);
    assert.equal(st.mergedTokens, 1000);
  });
});

describe('ui state: pathKey 大小写/斜杠无关匹配', () => {
  it('normalizes case, backslashes, duplicate separators, trailing slashes, and file URIs', () => {
    assert.equal(pathKey('E:\\Projects\\DemoRepo\\'), pathKey('e:/projects/demorepo'));
    assert.equal(pathKey('C:\\Foo\\\\Bar\\'), 'c:/foo/bar');
    assert.equal(pathKey('file:///E:/Projects/DemoRepo/'), 'e:/projects/demorepo');
    assert.equal(pathKey('file:///e%3A/Projects/DemoRepo'), 'e:/projects/demorepo');
    assert.equal(pathKey('  D:/Work/Repo//  '), 'd:/work/repo');
    assert.notEqual(pathKey('C:\\'), pathKey('C:\\sub'));
    assert.equal(pathKey('C:\\'), pathKey('c:/'));
    // POSIX paths must preserve case sensitivity.
    assert.notEqual(pathKey('/home/user/Proj'), pathKey('/home/user/proj'));
    assert.equal(pathKey('/home/user/Proj/'), '/home/user/Proj');
    assert.equal(pathKey('/'), '/');
    assert.equal(sameProjectPath('/home/user/Proj/', '/home/user/Proj'), true);
    assert.equal(sameProjectPath('/home/user/Proj', '/home/user/proj'), false);
  });

  it('matches selected path against project.path or project.pathKey case- and slash-insensitively', () => {
    const projects = [
      { path: 'E:\\Projects\\DemoRepo', pathKey: 'e:\\projects\\demorepo', name: 'demo' },
      { path: 'D:\\Other', pathKey: 'd:\\other', name: 'other' },
    ];
    assert.equal(sameProjectPath('E:/projects/demorepo/', 'e:\\PROJECTs\\DEMOREPO'), true);
    assert.equal(sameProjectPath('', ''), false);
    assert.equal(findProjectByPath(projects, 'e:/PROJECTS/DEMOREPO/')?.name, 'demo');
    assert.equal(findProjectByPath(projects, 'E:\\projects\\demorepo\\')?.path, 'E:\\Projects\\DemoRepo');
    assert.equal(findProjectByPath(projects, 'e:\\projects\\demorepo')?.name, 'demo');
    assert.equal(findProjectByPath(projects, 'Z:/missing'), null);
    assert.equal(findProjectByPath(projects, ''), null);
  });
});

describe('ui state: 严格 #RRGGBB hex 颜色校验', () => {
  it('accepts only ^#[0-9a-fA-F]{6}$ strings', () => {
    for (const good of ['#4F46E5', '#ffffff', '#000000', '#aAbBcC', '#012345']) {
      assert.equal(isHexColor(good), true, `${good} should be valid`);
      assert.equal(safeColor(good), good);
    }
    const bad = [
      'red',
      '#fff',
      '#12345678',
      '4F46E5',
      '#GGGGGG',
      '#12345g',
      ' #4F46E5',
      '#4F46E5 ',
      '#4F46E5;background:red',
      '#4F46E5" onload="alert(1)',
      '',
      null,
      undefined,
      123456,
      {},
      [],
    ];
    for (const val of bad) {
      assert.equal(isHexColor(val), false, `${String(val)} must be rejected`);
      assert.equal(safeColor(val, '#2563EB'), '#2563EB', 'invalid color must never pass through to style');
    }
    assert.equal(safeColor('bad', 'also-bad'), '#64748B');
  });
});

describe('ui state: 失效引用与 Shift 连选辅助', () => {
  it('collects ghost missing references across global and exclusive groups and computes range selections', () => {
    const group = { id: 'g1', name: '组一', skills: ['tidy', 'gone-a'], missingSkills: ['gone-a', 'gone-b'] };
    assert.deepEqual(getMissingSkillNames(group, SKILLS).sort(), ['gone-a', 'gone-b']);

    const data = {
      skills: SKILLS,
      globalGroups: [group],
      projects: [
        {
          path: 'E:/P',
          name: 'P',
          exclusiveGroups: [{ id: 'e1', name: '专属', skills: ['gone-p'] }],
        },
      ],
    };
    const refs = collectMissingRefs(data);
    assert.equal(refs.length, 3);
    assert.equal(refs.filter((r) => r.scope === 'project').length, 1);

    const ordered = ['a', 'b', 'c', 'd', 'e'];
    assert.deepEqual(getRangeNames(ordered, 'b', 'd'), ['b', 'c', 'd']);
    assert.deepEqual(getRangeNames(ordered, 'd', 'b'), ['b', 'c', 'd']);
    assert.deepEqual(getRangeNames(ordered, 'missing-anchor', 'c'), ['c']);
  });
});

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

    // Safe numeric coercion prevents attribute injection via size.
    assert.match(logoSvg({ size: '128" onload="x' }), /width="128" height="128"/);
  });

  it('has solid #4F46E5 rounded plate, two cards, two clear switches, and >=12px bar-to-switch gaps', () => {
    const svg = logoSvg({ size: 128 });
    assert.ok(svg.includes('<rect x="0" y="0" width="128" height="128" rx="28" fill="#4F46E5"/>'));
    // Two stacked cards.
    assert.ok(svg.includes('width="72" height="60" rx="12"'));
    assert.ok(svg.includes('width="84" height="74" rx="14" fill="#FFFFFF"'));

    // Bar right edge = 34 + 26 = 60; switch left edge = 74 -> gap = 14px >= 12px.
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
