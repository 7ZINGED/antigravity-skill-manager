import { esc, fmtNum, setHtmlPreservingFocus, mountPersistentSearch } from '../dom.mjs';
import { globalToggleControlKey, tokenizeQuery, matchesQuery } from '../state.mjs';
import { badgeHtml, dotHtml, searchSlotHtml, controlSwitchHtml } from './common.mjs';
import { panelShell } from './panel-shell.mjs';

export function contextPickerShell(entry) {
  const isGlobal = entry.kind === 'global';
  return panelShell(entry, {
    title: isGlobal ? '选择全局分组' : '选择项目',
    subtitle: '支持多关键词搜索，点名称切换上下文',
    bottom: true,
    bodyHtml: `
      <div class="sm-modal-fixed-tools">
        ${searchSlotHtml('context')}
      </div>
      <div class="sm-context-list" data-panel-region="context-list"></div>
    `,
    footHtml: isGlobal
      ? `<button type="button" class="sm-btn sm" data-action="auto-classify" data-close-sheet="1" data-fid="ctx-auto-cl">自动归类未分组</button><span class="sm-grow"></span><button type="button" class="sm-btn primary sm" data-action="open-create-global" data-close-sheet="1" data-fid="ctx-new-g">+ 新建分组</button>`
      : `<span class="sm-hint-text sm-grow">目录不存在的项目不可开启开关</span><button type="button" class="sm-btn primary sm" data-action="open-add-project" data-close-sheet="1" data-fid="ctx-add-p">+ 添加项目</button>`,
  });
}

export function updateContextPicker(layer, entry, ctx) {
  mountPersistentSearch(layer.querySelector('[data-search-slot="context"]'), 'context', {
    placeholder: entry.kind === 'global' ? '搜索分组名称或描述…' : '搜索项目名称或路径…',
    label: entry.kind === 'global' ? '搜索全局分组' : '搜索项目',
    value: ctx.ui.searches.context || '',
  });

  const tokens = tokenizeQuery(ctx.ui.searches.context || '');
  const listEl = layer.querySelector('[data-panel-region="context-list"]');
  let html = '';

  if (entry.kind === 'global') {
    const groups = (ctx.data.globalGroups || []).filter((g) => matchesQuery(g, tokens));
    html = groups.length
      ? groups
          .map((g) => {
            const sel = g.id === ctx.ui.selectedGlobalGroupId;
            const pending = ctx.isPending(globalToggleControlKey(g.id));
            return `
              <div class="sm-context-item${sel ? ' is-selected' : ''}">
                <button type="button" class="sm-context-select" data-action="context-select-group" data-group-id="${esc(g.id)}" data-fid="ctx-pick-g:${esc(g.id)}">
                  ${dotHtml(g.color)}
                  <span class="sm-context-item-text">
                    <span class="sm-context-item-name">${esc(g.name)}</span>
                    <span class="sm-context-item-sub">${g.skillCount ?? (g.skills || []).length} 个 · ~${fmtNum(g.tokens)} tok${g.enabled ? ' · 全局已开' : ''}</span>
                  </span>
                </button>
                ${controlSwitchHtml({
                  action: 'toggle-global-group',
                  checked: ctx.pendingValue(globalToggleControlKey(g.id), Boolean(g.enabled)),
                  pending,
                  disabled: ctx.readonly || pending,
                  label: `全局开启「${g.name}」`,
                  dataset: { groupId: g.id },
                  fid: `ctx-gt:${g.id}`,
                })}
              </div>
            `;
          })
          .join('')
      : `<div class="sm-empty-box">没有匹配的全局分组</div>`;
  } else {
    const projects = (ctx.data.projects || []).filter((p) =>
      matchesQuery({ name: p.name, description: p.path, path: p.path }, tokens),
    );
    html = projects.length
      ? projects
          .map((p) => {
            const sel = Boolean(ctx.selectedProject && ctx.selectedProject.path === p.path);
            return `
              <div class="sm-context-item${sel ? ' is-selected' : ''}">
                <button type="button" class="sm-context-select" data-action="context-select-project" data-project-path="${esc(p.path)}" data-path="${esc(p.path)}" data-fid="ctx-pick-p:${esc(p.pathKey || p.path)}">
                  <span class="sm-context-item-text">
                    <span class="sm-context-item-name">${esc(p.name)}</span>
                    <span class="sm-context-item-sub">${p.exists ? esc(p.path) : '目录不存在'}</span>
                  </span>
                  ${!p.exists ? badgeHtml('缺失', 'danger') : p.isGitRepo ? badgeHtml('Git', 'mono') : ''}
                </button>
              </div>
            `;
          })
          .join('')
      : `<div class="sm-empty-box">没有匹配的项目</div>`;
  }
  setHtmlPreservingFocus(listEl, html);
}

export function contextMenuShell(entry, ctx) {
  const disWrite = ctx.readonly ? 'disabled' : '';
  const items = [];
  const pushBtn = (label, action, extraAttrs = '', danger = false) => {
    items.push(
      `<button type="button" class="sm-menu-item${danger ? ' danger' : ''}" data-action="${action}" data-close-sheet="1" ${extraAttrs}>${esc(label)}</button>`,
    );
  };

  if (entry.kind === 'global') {
    pushBtn('新建全局分组', 'open-create-global', disWrite);
    const ungrouped = ctx.data.sourceStatus?.ungroupedCount || 0;
    pushBtn(`自动归类未分组项 (${ungrouped})`, 'auto-classify', ctx.readonly || ungrouped === 0 ? 'disabled' : '');
    const sel = ctx.data.globalGroups.find((g) => g.id === ctx.ui.selectedGlobalGroupId);
    if (sel) {
      const groups = ctx.data.globalGroups;
      const idx = groups.findIndex((g) => g.id === sel.id);
      pushBtn(`编辑当前分组：${sel.name}`, 'edit-global', `data-group-id="${esc(sel.id)}" ${disWrite}`);
      pushBtn('复制当前分组', 'open-duplicate-group', `data-scope="global" data-group-id="${esc(sel.id)}" ${disWrite}`);
      pushBtn('合并到其他分组…', 'open-merge-global', `data-group-id="${esc(sel.id)}" ${ctx.readonly || groups.length < 2 ? 'disabled' : ''}`);
      pushBtn('上移当前分组', 'reorder-global', `data-dir="-1" data-group-id="${esc(sel.id)}" ${ctx.readonly || idx <= 0 ? 'disabled' : ''}`);
      pushBtn('下移当前分组', 'reorder-global', `data-dir="1" data-group-id="${esc(sel.id)}" ${ctx.readonly || idx < 0 || idx >= groups.length - 1 ? 'disabled' : ''}`);
      pushBtn('预览全局 skills.json', 'preview-compiled', 'data-scope="global"');
      pushBtn('删除当前分组', 'open-delete-global', `data-group-id="${esc(sel.id)}" ${disWrite}`, true);
    }
  } else {
    pushBtn('添加项目目录', 'open-add-project', '');
    const p = ctx.selectedProject;
    if (p) {
      pushBtn('新建项目专属分组', 'open-create-exclusive', `data-project-path="${esc(p.path)}" ${!p.exists || ctx.readonly ? 'disabled' : ''}`);
      pushBtn('预览 .agents/skills.json', 'preview-compiled', `data-scope="project" data-project-path="${esc(p.path)}"`);
      if (p.discovered) {
        pushBtn('清除项目配置', 'clear-project-config', `data-project-path="${esc(p.path)}" ${disWrite}`);
      } else if (p.manual) {
        pushBtn('移除项目', 'open-remove-project', `data-project-path="${esc(p.path)}" ${disWrite}`, true);
      }
    }
  }

  return panelShell(entry, {
    title: entry.kind === 'global' ? '分组操作' : '项目操作',
    bottom: true,
    bodyHtml: `<div class="sm-menu-list">${items.join('')}</div>`,
    footHtml: `<button type="button" class="sm-btn sm" data-action="close-overlay" data-fid="ctx-menu-cancel">取消</button>`,
  });
}
