import {
  esc,
  fmtNum,
  signedNum,
  dotColor,
  setHtmlPreservingFocus,
  formatJsonValue,
  formatEntityLabel,
  findVisibleByFid,
} from '../dom.mjs';
import {
  isHexColor,
  memberControlKey,
  sameProjectPath,
} from '../state.mjs';
import { icon } from '../icons.mjs';
import { badgeHtml, swatchMarkup, dotHtml, PALETTE } from './common.mjs';
import { isPanelType, renderPanelShell, updatePanelDynamic } from './panels.mjs';

function safeId(instanceId) {
  return String(instanceId).replace(/[^a-zA-Z0-9_-]/g, '');
}

function modalShell(entry, { title, subtitle = '', bodyHtml = '', footHtml = '', wide = false, xwide = false }) {
  const id = `sm-modal-title-${safeId(entry.instanceId)}`;
  const sizeClass = `${wide ? ' wide' : ''}${xwide ? ' xwide' : ''}`;
  return `
    <div class="sm-overlay-backdrop" data-action="backdrop-close">
      <div class="sm-modal${sizeClass}" role="dialog" aria-modal="true" aria-labelledby="${id}" tabindex="-1" data-modal-type="${esc(entry.type)}">
        <div class="sm-modal-head">
          <div class="sm-modal-head-text">
            <h3 id="${id}">${esc(title)}</h3>
            ${subtitle ? `<div class="sm-modal-sub">${subtitle}</div>` : ''}
          </div>
          <button type="button" class="sm-icon-btn" data-action="close-overlay" data-fid="close-modal-x" aria-label="关闭" title="关闭（Esc）">${icon('close', 16)}</button>
        </div>
        <div class="sm-modal-body">${bodyHtml}</div>
        <div class="sm-modal-foot">${footHtml}</div>
      </div>
    </div>
  `;
}

function buildFormShell(entry, ctx, { kind, title, subtitle, innerHtml, formId, submitText, footExtra = '' }) {
  const id = `sm-modal-title-${safeId(entry.instanceId)}`;
  return `
    <div class="sm-overlay-backdrop" data-action="backdrop-close">
      <div class="sm-modal" role="dialog" aria-modal="true" aria-labelledby="${id}" tabindex="-1" data-modal-type="${esc(entry.type)}">
        <div class="sm-modal-head">
          <div class="sm-modal-head-text">
            <h3 id="${id}">${esc(title)}</h3>
            ${subtitle ? `<div class="sm-modal-sub">${esc(subtitle)}</div>` : ''}
          </div>
          <button type="button" class="sm-icon-btn" data-action="close-overlay" data-fid="close-form-x" aria-label="关闭" title="关闭（Esc）" ${entry.busy ? 'disabled' : ''}>${icon('close', 16)}</button>
        </div>
        <form class="sm-modal-form" id="${formId}" data-form="${kind}" novalidate>
          <div class="sm-modal-body">
            ${innerHtml}
            <div class="sm-inline-alert is-danger" data-region="modal-error" hidden></div>
          </div>
          <div class="sm-modal-foot">
            ${footExtra}
            <button type="button" class="sm-btn" data-action="close-overlay" data-fid="form-cancel" ${entry.busy ? 'disabled' : ''}>取消</button>
            <button type="submit" class="sm-btn primary" data-fid="form-submit" ${entry.busy || ctx.readonly ? 'disabled' : ''}><span data-submit-label>${esc(submitText)}</span></button>
          </div>
        </form>
      </div>
    </div>
  `;
}

function groupFormInner(entry, ctx) {
  void ctx;
  const defaultColor = isHexColor(entry.color) ? entry.color : PALETTE[0];
  const customVal = entry.customInputValue !== undefined ? entry.customInputValue : defaultColor;
  return {
    title: entry.title || (entry.mode === 'edit' ? '编辑分组信息' : '新建分组'),
    subtitle:
      entry.scope === 'project'
        ? '项目专属分组 · 仅修改名称、简介与标识色，成员在「成员」中调整'
        : entry.fromBatch
          ? `从已选 ${(entry.initialSkills || []).length} 个 Skill 新建全局分组`
          : '全局虚拟分组 · 成员稍后可在列表中勾选',
    inner: `
      <label class="sm-field">
        <span>分组名称</span>
        <input class="sm-input" type="text" data-field="group-name" value="${esc(entry.name || '')}" placeholder="例如：前端工程 / 数据分析" maxlength="120" data-autofocus required />
      </label>
      <label class="sm-field">
        <span>简介（可选）</span>
        <input class="sm-input" type="text" data-field="group-desc" value="${esc(entry.description || '')}" placeholder="用途说明" maxlength="300" />
      </label>
      <div class="sm-field">
        <span>标识色（已通过 #RRGGBB 校验的颜色才会写入）</span>
        <div class="sm-swatches" data-region="gf-swatches">${swatchMarkup(defaultColor)}</div>
        <div class="sm-color-custom">
          <span class="sm-dot sm-dot-lg" data-region="gf-color-preview" style="background-color:${dotColor(defaultColor)}" aria-hidden="true"></span>
          <input class="sm-input sm-color-input" type="text" data-field="custom-color" value="${esc(customVal)}" placeholder="#4F46E5" maxlength="7" spellcheck="false" aria-label="自定义颜色 #RRGGBB" />
          <span class="sm-hint-text" data-region="gf-color-hint">#RRGGBB</span>
        </div>
      </div>
    `,
  };
}

function syncGroupFormControls(layer, entry) {
  const validColor = isHexColor(entry.color) ? entry.color : PALETTE[0];
  const swatches = layer.querySelectorAll('.sm-swatch');
  for (const sw of swatches) {
    const active = String(sw.dataset.color || '').toLowerCase() === validColor.toLowerCase();
    sw.classList.toggle('selected', active);
    sw.setAttribute('aria-pressed', active ? 'true' : 'false');
    sw.disabled = Boolean(entry.busy);
  }
  const previewDot = layer.querySelector('[data-region="gf-color-preview"]');
  if (previewDot) previewDot.style.backgroundColor = dotColor(validColor);

  const customInput = layer.querySelector('[data-field="custom-color"]');
  const hint = layer.querySelector('[data-region="gf-color-hint"]');
  if (customInput && document.activeElement !== customInput) {
    const desired = entry.customInputValue !== undefined ? entry.customInputValue : validColor;
    if (customInput.value !== desired) customInput.value = desired;
  }
  if (hint) {
    const currentVal = customInput ? customInput.value.trim() : validColor;
    const ok = isHexColor(currentVal);
    hint.textContent = ok ? '颜色格式有效' : '需为 #RRGGBB（6 位十六进制）';
    hint.classList.toggle('sm-danger-text', !ok);
  }
}

function countOf(value) {
  if (Array.isArray(value)) return value.length;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function previewListHtml(value, fallbackLabel, mapItem = null) {
  if (Array.isArray(value)) {
    if (value.length === 0) return '<div class="sm-hint-text">无</div>';
    return `<ul class="sm-compact-list">${value
      .slice(0, 30)
      .map((item) => {
        const label = mapItem ? mapItem(item) : formatEntityLabel(item);
        return `<li>${esc(label)}</li>`;
      })
      .join('')}${value.length > 30 ? `<li>… 等 ${value.length} 项</li>` : ''}</ul>`;
  }
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return `<div class="sm-hint-text">${esc(fallbackLabel)}：${fmtNum(n)}</div>`;
  return '<div class="sm-hint-text">无</div>';
}

function renderModalShell(entry, ctx) {
  const instanceNum = safeId(entry.instanceId);
  switch (entry.type) {
    case 'group-form': {
      const info = groupFormInner(entry, ctx);
      return buildFormShell(entry, ctx, {
        kind: 'group-form',
        formId: `sm-form-group-${instanceNum}`,
        title: info.title,
        subtitle: info.subtitle,
        innerHtml: info.inner,
        submitText: entry.mode === 'create' ? '创建分组' : '保存修改',
      });
    }
    case 'duplicate-group': {
      return buildFormShell(entry, ctx, {
        kind: 'duplicate-group',
        formId: `sm-form-dup-${instanceNum}`,
        title: `复制分组：${entry.sourceName || ''}`,
        subtitle: entry.scope === 'project' ? '复制为同项目下的专属分组' : '复制成员与元数据为新的全局分组',
        innerHtml: `
          <label class="sm-field">
            <span>新分组名称</span>
            <input class="sm-input" type="text" data-field="dup-name" value="${esc(entry.name || '')}" maxlength="120" data-autofocus required />
          </label>
        `,
        submitText: '复制分组',
      });
    }
    case 'merge-group': {
      const others = (ctx.data.globalGroups || []).filter((g) => g.id !== entry.groupId);
      const selectedTarget = others.some((g) => g.id === entry.targetGroupId)
        ? entry.targetGroupId
        : others[0]?.id || '';
      const source = (ctx.data.globalGroups || []).find((g) => g.id === entry.groupId);
      const options = others
        .map((g) => `<option value="${esc(g.id)}" ${g.id === selectedTarget ? 'selected' : ''}>${esc(g.name)}</option>`)
        .join('');
      return buildFormShell(entry, ctx, {
        kind: 'merge-group',
        formId: `sm-form-merge-${instanceNum}`,
        title: `合并分组：${entry.sourceName || source?.name || ''}`,
        subtitle: '源分组成员并入目标分组（去重），源分组随后被移除',
        innerHtml: `
          <label class="sm-field">
            <span>目标全局分组</span>
            <select class="sm-select" data-field="merge-target" data-autofocus>${options}</select>
          </label>
          <div class="sm-inline-alert is-warn">源分组「${esc(entry.sourceName || source?.name || '')}」在合并后会被删除；本次操作支持 6 秒撤销。</div>
        `,
        submitText: '确认合并',
      });
    }
    case 'budget-form': {
      return buildFormShell(entry, ctx, {
        kind: 'budget',
        formId: `sm-form-budget-${instanceNum}`,
        title: '设置全局 Token 预算',
        subtitle: '预算保存在 settings.tokenBudget，用于顶栏与项目瀑布预算占比提示',
        innerHtml: `
          <label class="sm-field">
            <span>Token 预算上限（正整数）</span>
            <input class="sm-input" type="number" min="100" max="10000000" step="100" data-field="budget-value" value="${esc(entry.tokenBudget)}" data-autofocus required />
          </label>
          <div class="sm-action-row">
            <span class="sm-hint-text">快捷填入：</span>
            ${[5000, 10000, 20000, 40000]
              .map(
                (v) => `<button type="button" class="sm-chip" data-action="budget-preset" data-value="${v}" data-fid="bp-preset:${v}">${fmtNum(v)}</button>`,
              )
              .join('')}
          </div>
        `,
        submitText: '保存预算',
      });
    }
    case 'add-project': {
      return buildFormShell(entry, ctx, {
        kind: 'add-project',
        formId: `sm-form-addp-${instanceNum}`,
        title: '添加项目目录',
        subtitle: '添加已在磁盘上存在的项目根目录（路径大小写与斜杠自动规范化匹配）',
        innerHtml: `
          <label class="sm-field">
            <span>项目根目录绝对路径</span>
            <input class="sm-input" type="text" data-field="project-path" value="${esc(entry.path || '')}" placeholder="例如：/path/to/my-project 或 D:\\Projects\\my-app" data-autofocus required />
          </label>
          <label class="sm-field">
            <span>显示名称（可选）</span>
            <input class="sm-input" type="text" data-field="project-name" value="${esc(entry.name || '')}" placeholder="默认取文件夹名" maxlength="120" />
          </label>
        `,
        submitText: '添加项目',
      });
    }
    case 'confirm': {
      const lines = Array.isArray(entry.lines) ? entry.lines : [entry.message || ''];
      return modalShell(entry, {
        title: entry.title || '请确认',
        bodyHtml: `
          <div class="sm-confirm-lines">${lines.map((line) => `<p class="sm-confirm-text">${esc(line)}</p>`).join('')}</div>
          ${entry.detail ? `<div class="sm-path-box">${esc(entry.detail)}</div>` : ''}
          <div class="sm-inline-alert is-danger" data-region="modal-error" hidden></div>
        `,
        footHtml: `
          <button type="button" class="sm-btn" data-action="close-overlay" data-fid="confirm-cancel" ${entry.busy ? 'disabled' : ''}>取消</button>
          <button type="button" class="sm-btn ${entry.danger ? 'danger' : 'primary'}" data-action="run-confirm" data-fid="confirm-ok" ${entry.busy ? 'disabled' : ''}><span data-confirm-label>${esc(entry.confirmLabel || '确认')}</span></button>
        `,
      });
    }
    case 'project-remove': {
      const hint = entry.removeSkillsJson
        ? '将清除受管理的 .agents/skills.json 并清理专属 layer 目录（removeSkillsJson: true）'
        : '仅移出管理列表，保留磁盘上的 .agents/skills.json 与项目专属 layer 目录（removeSkillsJson: false）';
      return modalShell(entry, {
        title: `移除手动项目：${entry.projectName || ''}`,
        bodyHtml: `
          <p class="sm-confirm-text">该项目由你手动添加。请选择是否同时清理磁盘上的受管理配置文件：</p>
          <label class="sm-legacy-row${entry.removeSkillsJson ? ' is-checked' : ''}" data-region="remove-json-row">
            <input type="checkbox" class="sm-skill-check" data-action="toggle-remove-skills-json" ${entry.removeSkillsJson ? 'checked' : ''} data-fid="rm-skills-json" />
            <span class="sm-legacy-main">
              <span class="sm-legacy-name">同时清除 .agents/skills.json 配置</span>
              <span class="sm-legacy-sub" data-remove-hint>${esc(hint)}</span>
            </span>
          </label>
          <div class="sm-inline-alert is-danger" data-region="modal-error" hidden></div>
        `,
        footHtml: `
          <button type="button" class="sm-btn" data-action="close-overlay" data-fid="pr-cancel" ${entry.busy ? 'disabled' : ''}>取消</button>
          <button type="button" class="sm-btn danger" data-action="submit-project-remove" data-fid="pr-ok" ${entry.busy || ctx.readonly ? 'disabled' : ''}>${entry.busy ? '处理中…' : '确认移除项目'}</button>
        `,
      });
    }
    case 'batch-preview': {
      const p = entry.preview || {};
      const warnings = Array.isArray(p.warnings) ? p.warnings : [];
      const groupsCount = countOf(p.affectedGroups);
      const projectsCount = countOf(p.affectedProjects);
      const addedCount = countOf(p.added);
      const removedCount = countOf(p.removed);
      const groupNameMap = new Map((ctx.data.globalGroups || []).map((g) => [g.id, g.name]));
      const mapGroup = (item) => {
        if (typeof item === 'string' && groupNameMap.has(item)) return `${groupNameMap.get(item)}（${item}）`;
        return formatEntityLabel(item);
      };
      const mapProject = (item) => {
        if (typeof item === 'string') {
          const proj = ctx.data.projects.find((pr) => sameProjectPath(pr, item));
          if (proj) return `${proj.name}（${item}）`;
        }
        return formatEntityLabel(item);
      };
      return modalShell(entry, {
        title: entry.title || '批量操作预览',
        wide: true,
        bodyHtml: `
          <div class="sm-inline-alert is-accent">已完成 <code>dryRun: true</code> 预演（baseRevision: ${esc(p.baseRevisionLabel || entry.baseRevision || '—')}）。确认后将用一次 <code>sm_apply_ops</code> 事务提交，支持 6 秒撤销。</div>
          <div class="sm-mini-stats">
            <div class="sm-mini-stat"><span>净新增 Skill</span><strong>+${fmtNum(addedCount)}</strong></div>
            <div class="sm-mini-stat"><span>净移除 Skill</span><strong>-${fmtNum(removedCount)}</strong></div>
            <div class="sm-mini-stat"><span>净 Token 变化</span><strong>${signedNum(p.tokensDelta || 0)} tok</strong></div>
            <div class="sm-mini-stat"><span>影响分组 / 项目</span><strong>${fmtNum(groupsCount)} / ${fmtNum(projectsCount)}</strong></div>
          </div>
          <div class="sm-preview-two-col">
            <div><div class="sm-subsection-label">新增 Skill（净变化）</div>${previewListHtml(p.added, '新增数')}</div>
            <div><div class="sm-subsection-label">移除 Skill（净变化）</div>${previewListHtml(p.removed, '移除数')}</div>
          </div>
          <div class="sm-preview-two-col">
            <div><div class="sm-subsection-label">受影响分组</div>${previewListHtml(p.affectedGroups, '分组数', mapGroup)}</div>
            <div><div class="sm-subsection-label">受影响项目</div>${previewListHtml(p.affectedProjects, '项目数', mapProject)}</div>
          </div>
          ${warnings.length ? `<div class="sm-inline-alert is-warn"><strong>预演警告（${warnings.length}）：</strong><ul class="sm-compact-list">${warnings.map((w) => `<li>${esc(typeof w === 'string' ? w : JSON.stringify(w))}</li>`).join('')}</ul></div>` : ''}
          <div class="sm-inline-alert is-danger" data-region="batch-error" ${entry.error ? '' : 'hidden'}>${esc(entry.error || '')}</div>
        `,
        footHtml: `
          <span class="sm-hint-text sm-grow">预期 revision 变更时会阻止旧预览写入</span>
          <button type="button" class="sm-btn" data-action="close-overlay" data-fid="bp-cancel" ${entry.busy ? 'disabled' : ''}>取消</button>
          <button type="button" class="sm-btn" data-action="repreview-batch" data-fid="bp-repreview" ${entry.busy ? 'disabled' : ''}>${entry.phase === 'preview' && entry.busy ? '预览中…' : '重新预览'}</button>
          <button type="button" class="sm-btn primary" data-action="confirm-batch-preview" data-fid="bp-confirm" ${entry.busy || entry.error ? 'disabled' : ''}><span data-bp-label>${entry.phase === 'commit' && entry.busy ? '正在写入…' : '确认提交（一次写入）'}</span></button>
        `,
      });
    }
    case 'skill-preview': {
      const p = ctx.ui.preview || {};
      return modalShell(entry, {
        title: `SKILL.md 预览：${p.name || ''}`,
        wide: true,
        bodyHtml: `
          <div class="sm-path-text" data-sk-path></div>
          <div class="sm-preview-meta-line" data-sk-meta></div>
          <pre class="sm-pre" data-sk-body tabindex="0"></pre>
        `,
        footHtml: `
          <span class="sm-hint-text sm-grow">纯文本展示，不渲染 HTML</span>
          ${ctx.isWide ? `<button type="button" class="sm-btn sm" data-action="preview-to-rail" data-fid="sk-to-rail">放到右侧预览栏</button>` : ''}
          <button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="sk-close">关闭</button>
        `,
      });
    }
    case 'compiled-preview': {
      return modalShell(entry, {
        title: entry.title || 'skills.json 编译预览',
        xwide: true,
        bodyHtml: `
          <div class="sm-path-box" data-cp-path></div>
          <div class="sm-preview-meta-line" data-cp-status></div>
          <div class="sm-json-grid">
            <div class="sm-json-pane">
              <div class="sm-subsection-label">编译后计划（plannedJson）</div>
              <pre class="sm-pre sm-pre-json" data-cp-planned tabindex="0"></pre>
            </div>
            <div class="sm-json-pane">
              <div class="sm-subsection-label">当前文件（currentJson）</div>
              <pre class="sm-pre sm-pre-json" data-cp-current tabindex="0"></pre>
            </div>
          </div>
        `,
        footHtml: `
          <span class="sm-hint-text sm-grow">预览不会修改任何磁盘文件</span>
          <button type="button" class="sm-btn sm" data-action="reload-compiled-preview" data-fid="cp-reload" ${entry.loading ? 'disabled' : ''}>重新生成</button>
          <button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="cp-close">关闭</button>
        `,
      });
    }
    case 'quick-assign': {
      const skill = (ctx.data.skills || []).find((s) => s.name === entry.skillName);
      return modalShell(entry, {
        title: `调整所属全局分组：${entry.skillName}`,
        bodyHtml: `
          ${skill?.description ? `<p class="sm-detail-desc">${esc(skill.description)}</p>` : ''}
          <div class="sm-hint-text">勾选立即加入，取消勾选立即移出（支持 6 秒撤销）。</div>
          <div class="sm-legacy-list" data-region="assign-list"></div>
        `,
        footHtml: `
          <button type="button" class="sm-btn sm" data-action="create-group-for-skill" data-skill="${esc(entry.skillName)}" data-fid="qa-new-group" ${ctx.readonly ? 'disabled' : ''}>+ 新建分组并加入</button>
          <span class="sm-grow"></span>
          <button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="qa-done">完成</button>
        `,
      });
    }
    case 'bypass-list': {
      return modalShell(entry, {
        title: '绕过开关的直连条目',
        wide: true,
        bodyHtml: `
          <div class="sm-inline-alert is-warn">以下为不在 skill-manager 托管范围内的保留路径（直接写在 <code>entries</code> / <code>inherits</code> 中），不受分组开关控制。项目级 <code>.agents/.sm-skills</code> 托管条目已自动排除；清理其余路径需在对应 skills.json 中手动移除（面板默认保留非托管条目）。</div>
          <div data-region="bypass-list"></div>
        `,
        footHtml: `<button type="button" class="sm-btn primary sm" data-action="close-overlay" data-fid="bypass-close">关闭</button>`,
      });
    }
    default:
      return modalShell(entry, {
        title: entry.title || '提示',
        bodyHtml: `<p class="sm-confirm-text">${esc(entry.message || '')}</p>`,
        footHtml: `<button type="button" class="sm-btn primary sm" data-action="close-overlay">关闭</button>`,
      });
  }
}

function updateModalDynamic(layer, entry, ctx) {
  switch (entry.type) {
    case 'group-form': {
      syncGroupFormControls(layer, entry);
      updateFormBusyAndError(layer, entry, entry.mode === 'create' ? '创建分组' : '保存修改', ctx);
      break;
    }
    case 'duplicate-group':
      updateFormBusyAndError(layer, entry, '复制分组', ctx);
      break;
    case 'merge-group':
      updateFormBusyAndError(layer, entry, '确认合并', ctx);
      break;
    case 'budget-form':
      updateFormBusyAndError(layer, entry, '保存预算', ctx);
      break;
    case 'add-project':
      updateFormBusyAndError(layer, entry, '添加项目', ctx);
      break;
    case 'confirm': {
      const okBtn = layer.querySelector('[data-fid="confirm-ok"]');
      const cancelBtn = layer.querySelector('[data-fid="confirm-cancel"]');
      const label = layer.querySelector('[data-confirm-label]');
      if (okBtn) okBtn.disabled = Boolean(entry.busy) || ctx.readonly;
      if (cancelBtn) cancelBtn.disabled = Boolean(entry.busy);
      if (label) label.textContent = entry.busy ? '处理中…' : entry.confirmLabel || '确认';
      updateErrorBox(layer.querySelector('[data-region="modal-error"]'), entry.error);
      break;
    }
    case 'project-remove': {
      const hint = layer.querySelector('[data-remove-hint]');
      const hintText = entry.removeSkillsJson
        ? '将清除受管理的 .agents/skills.json 并清理专属 layer 目录（removeSkillsJson: true）'
        : '仅移出管理列表，保留磁盘上的 .agents/skills.json 与项目专属 layer 目录（removeSkillsJson: false）';
      if (hint && hint.textContent !== hintText) hint.textContent = hintText;
      const row = layer.querySelector('[data-region="remove-json-row"]');
      if (row) row.classList.toggle('is-checked', Boolean(entry.removeSkillsJson));
      const cb = layer.querySelector('input[data-action="toggle-remove-skills-json"]');
      if (cb) cb.disabled = Boolean(entry.busy);
      const okBtn = layer.querySelector('[data-fid="pr-ok"]');
      if (okBtn) {
        okBtn.disabled = Boolean(entry.busy) || ctx.readonly;
        okBtn.textContent = entry.busy ? '处理中…' : '确认移除项目';
      }
      updateErrorBox(layer.querySelector('[data-region="modal-error"]'), entry.error);
      break;
    }
    case 'batch-preview': {
      const errEl = layer.querySelector('[data-region="batch-error"]');
      if (errEl) {
        errEl.hidden = !entry.error;
        if (errEl.textContent !== (entry.error || '')) errEl.textContent = entry.error || '';
      }
      const confirmBtn = layer.querySelector('[data-fid="bp-confirm"]');
      const repBtn = layer.querySelector('[data-fid="bp-repreview"]');
      const cancelBtn = layer.querySelector('[data-fid="bp-cancel"]');
      const label = layer.querySelector('[data-bp-label]');
      if (confirmBtn) confirmBtn.disabled = Boolean(entry.busy || entry.error) || ctx.readonly;
      if (repBtn) {
        repBtn.disabled = Boolean(entry.busy);
        repBtn.textContent = entry.busy && entry.phase === 'preview' ? '预览中…' : '重新预览';
      }
      if (cancelBtn) cancelBtn.disabled = Boolean(entry.busy);
      if (label) label.textContent = entry.busy && entry.phase === 'commit' ? '正在写入…' : '确认提交（一次写入）';
      break;
    }
    case 'skill-preview':
      syncSkillPreviewModal(layer, ctx.ui.preview);
      break;
    case 'compiled-preview':
      syncCompiledPreviewModal(layer, entry);
      break;
    case 'quick-assign':
      updateQuickAssignList(layer, entry, ctx);
      break;
    case 'bypass-list':
      updateBypassList(layer, ctx);
      break;
    default:
      break;
  }
}

function updateErrorBox(el, error) {
  if (!el) return;
  const text = error || '';
  el.hidden = !text;
  if (el.textContent !== text) el.textContent = text;
}

function updateFormBusyAndError(layer, entry, defaultLabel, ctx) {
  const submit = layer.querySelector('[data-fid="form-submit"]');
  const cancel = layer.querySelector('[data-fid="form-cancel"]');
  const closeX = layer.querySelector('[data-fid="close-form-x"]');
  const label = layer.querySelector('[data-submit-label]');
  if (submit) submit.disabled = Boolean(entry.busy) || ctx.readonly;
  if (cancel) cancel.disabled = Boolean(entry.busy);
  if (closeX) closeX.disabled = Boolean(entry.busy);
  if (label) label.textContent = entry.busy ? '提交中…' : defaultLabel;
  updateErrorBox(layer.querySelector('[data-region="modal-error"]'), entry.error);
}

function syncSkillPreviewModal(layer, preview) {
  if (!preview) return;
  const pathEl = layer.querySelector('[data-sk-path]');
  const metaEl = layer.querySelector('[data-sk-meta]');
  const bodyEl = layer.querySelector('[data-sk-body]');
  if (!pathEl || !metaEl || !bodyEl) return;

  const headTitle = layer.querySelector('.sm-modal-head h3');
  const titleText = `SKILL.md 预览：${preview.name || ''}`;
  if (headTitle && headTitle.textContent !== titleText) headTitle.textContent = titleText;
  pathEl.textContent = preview.path || '';
  pathEl.title = preview.path || '';
  const meta = preview.loading
    ? '正在读取 SKILL.md…'
    : preview.error
      ? preview.error
      : preview.exists === false
        ? '文件不存在'
        : preview.truncated
          ? '内容较长，已显示前 65,536 字符'
          : '纯文本预览';
  if (metaEl.textContent !== meta) metaEl.textContent = meta;

  const text = preview.loading
    ? '正在读取 SKILL.md…'
    : preview.error
      ? preview.error
      : preview.exists === false
        ? `SKILL.md 不存在：${preview.path || preview.name}`
        : preview.content || '（文件为空）';
  if (bodyEl._smLastText !== text) {
    bodyEl.textContent = text;
    bodyEl._smLastText = text;
  }
}

function syncCompiledPreviewModal(layer, entry) {
  const pathEl = layer.querySelector('[data-cp-path]');
  const statusEl = layer.querySelector('[data-cp-status]');
  const plannedEl = layer.querySelector('[data-cp-planned]');
  const currentEl = layer.querySelector('[data-cp-current]');
  const reloadBtn = layer.querySelector('[data-fid="cp-reload"]');
  if (reloadBtn) reloadBtn.disabled = Boolean(entry.loading);

  const compiled = entry.compiled || {};
  if (pathEl) {
    const text = compiled.targetPath || '目标路径读取中…';
    if (pathEl.textContent !== text) pathEl.textContent = text;
    pathEl.title = compiled.targetPath || '';
  }
  if (statusEl) {
    const text = entry.loading
      ? '正在计算编译结果…'
      : entry.error
        ? entry.error
        : `外部保留 inherits：${compiled.externalInheritsCount ?? 0} · 外部保留 entries：${compiled.externalEntriesCount ?? 0}${compiled.managedSkillCount !== undefined ? ` · 工作区托管副本：${compiled.managedSkillCount}` : ''} · 以下为纯文本 JSON，不会写入磁盘`;
    if (statusEl.textContent !== text) statusEl.textContent = text;
    statusEl.classList.toggle('sm-danger-text', Boolean(entry.error));
  }
  if (plannedEl) {
    const text = entry.loading
      ? '计算中…'
      : entry.error
        ? entry.error
        : formatJsonValue(compiled.plannedJson);
    if (plannedEl._smLastText !== text) {
      plannedEl.textContent = text;
      plannedEl._smLastText = text;
    }
  }
  if (currentEl) {
    const text = entry.loading
      ? '读取中…'
      : entry.error
        ? entry.error
        : formatJsonValue(compiled.currentJson);
    if (currentEl._smLastText !== text) {
      currentEl.textContent = text;
      currentEl._smLastText = text;
    }
  }
}

function updateQuickAssignList(layer, entry, ctx) {
  const listEl = layer.querySelector('[data-region="assign-list"]');
  if (!listEl) return;
  const skillName = entry.skillName;
  const html = (ctx.data.globalGroups || [])
    .map((g) => {
      const inGroup = (g.skills || []).includes(skillName);
      const key = memberControlKey('global', '', g.id, skillName);
      const pending = ctx.isPending(key);
      const checked = ctx.pendingValue(key, inGroup);
      return `
        <label class="sm-legacy-row${checked ? ' is-checked' : ''}">
          <input type="checkbox" class="sm-skill-check" data-action="toggle-member" data-scope="global" data-group-id="${esc(g.id)}" data-skill="${esc(skillName)}" data-fid="qa-cb:${esc(g.id)}" ${checked ? 'checked' : ''} ${ctx.readonly || pending ? 'disabled' : ''} />
          ${dotHtml(g.color)}
          <span class="sm-legacy-main"><span class="sm-legacy-name">${esc(g.name)}</span><span class="sm-legacy-sub">${g.skillCount ?? (g.skills || []).length} 个成员</span></span>
          ${g.enabled ? badgeHtml('全局已开', 'ok') : ''}
        </label>
      `;
    })
    .join('');
  setHtmlPreservingFocus(listEl, html || '<div class="sm-empty-box">暂无全局分组</div>');
}

function updateBypassList(layer, ctx) {
  const listEl = layer.querySelector('[data-region="bypass-list"]');
  if (!listEl) return;
  const entries = [];
  const srcList = Array.isArray(ctx.data.sourceStatus?.bypassEntries) ? ctx.data.sourceStatus.bypassEntries : [];
  for (const item of srcList) entries.push(item);
  for (const p of ctx.data.projects || []) {
    const own = Array.isArray(p.external?.bypassEntries) ? p.external.bypassEntries : [];
    for (const item of own) {
      const text = typeof item === 'string' ? item : item.entryPath || item.targetPath;
      if (!entries.some((e) => (typeof e === 'string' ? e : e.entryPath || e.targetPath) === text)) {
        entries.push({ scope: 'project', targetPath: p.path, entryPath: text });
      }
    }
  }
  if (entries.length === 0) {
    setHtmlPreservingFocus(listEl, '<div class="sm-empty-box">当前未检测到绕过开关的直连条目。</div>');
    return;
  }
  const html = entries
    .map((item) => {
      const obj = typeof item === 'string' ? { entryPath: item, scope: 'direct' } : item;
      return `<div class="sm-bypass-row">
        <div class="sm-bypass-top">${badgeHtml(obj.scope === 'project' ? '项目级直连' : obj.scope === 'global' ? '全局直连' : '直连 entries', 'warn')}<code>${esc(obj.entryPath || '')}</code></div>
        ${obj.targetPath ? `<div class="sm-path-text">所属配置：${esc(obj.targetPath)}</div>` : ''}
      </div>`;
    })
    .join('');
  setHtmlPreservingFocus(listEl, `<div class="sm-bypass-list">${html}</div>`);
}

export function renderOverlayStack(overlayRoot, ui, ctx) {
  if (!overlayRoot) return;
  const overlays = Array.isArray(ui.overlays) ? ui.overlays : [];
  const prevActiveEl = document.activeElement;
  const prevActiveFid = overlayRoot.contains(prevActiveEl)
    ? prevActiveEl?.getAttribute?.('data-fid') || ''
    : '';
  const hadFocusInside = overlayRoot.contains(prevActiveEl);

  const existing = new Map();
  for (const child of Array.from(overlayRoot.children)) {
    const id = child.getAttribute('data-instance-id');
    if (id) existing.set(id, child);
  }

  const desiredIds = new Set(overlays.map((entry) => String(entry.instanceId)));
  let removedReturnEl = null;
  let removedHadFocus = false;

  for (const [id, node] of existing) {
    if (!desiredIds.has(id)) {
      if (node.contains(document.activeElement)) removedHadFocus = true;
      if (node._returnFocus) removedReturnEl = node._returnFocus;
      node.remove();
    }
  }

  let topRebuilt = false;
  overlays.forEach((entry, idx) => {
    const id = String(entry.instanceId);
    let node = existing.get(id);
    const isNewNode = !node;
    if (isNewNode) {
      node = document.createElement('div');
      node.className = 'sm-overlay-layer';
      node.setAttribute('data-instance-id', id);
      node._returnFocus = entry._returnFocus || null;
    }

    const shellRev = String(entry._shellRev || 0);
    const rebuilt =
      isNewNode ||
      node.getAttribute('data-type') !== entry.type ||
      node.getAttribute('data-shell-rev') !== shellRev;

    node.style.zIndex = String(300 + idx);
    node.inert = idx !== overlays.length - 1;

    if (rebuilt) {
      node.innerHTML = isPanelType(entry.type)
        ? renderPanelShell(entry, ctx)
        : renderModalShell(entry, ctx);
      node.setAttribute('data-type', entry.type);
      node.setAttribute('data-shell-rev', shellRev);
      node._cleanupRev = undefined;
      node._reportRef = undefined;
      node._trashSig = undefined;
      node._autoRev = undefined;
      topRebuilt = topRebuilt || idx === overlays.length - 1;
    }

    if (overlayRoot.children[idx] !== node) {
      overlayRoot.insertBefore(node, overlayRoot.children[idx] || null);
    }

    if (isPanelType(entry.type)) updatePanelDynamic(node, entry, ctx);
    else updateModalDynamic(node, entry, ctx);
  });

  if (overlays.length === 0) {
    if (removedReturnEl && removedReturnEl.isConnected && typeof removedReturnEl.focus === 'function') {
      try {
        removedReturnEl.focus({ preventScroll: true });
      } catch {
        // Focus target no longer focusable.
      }
    }
    return;
  }

  const topNode = overlayRoot.children[overlayRoot.children.length - 1];
  if (!topNode) return;

  const activeOutsideTop = !topNode.contains(document.activeElement);
  if (topRebuilt || (hadFocusInside && activeOutsideTop) || (removedHadFocus && activeOutsideTop)) {
    const sameFidTarget =
      !topRebuilt && prevActiveFid
        ? findVisibleByFid(topNode, prevActiveFid)
        : null;
    const autofocus = Array.from(topNode.querySelectorAll('[data-autofocus]')).find(
      (el) => !el.disabled && el.getClientRects().length > 0,
    );
    const target = sameFidTarget || autofocus || topNode.querySelector('[role="dialog"]');
    if (target && typeof target.focus === 'function') {
      try {
        target.focus({ preventScroll: true });
      } catch {
        // Ignore focus race when closed immediately.
      }
    }
  }
}
