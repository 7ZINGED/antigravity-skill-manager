import { esc } from '../dom.mjs';
import { icon } from '../icons.mjs';
import { getPreviewActionFlags } from '../state.mjs';

export function syncPreviewRail(mainRoot, ctx) {
  if (!mainRoot) return;
  const existing = mainRoot.querySelector(':scope > [data-region="preview-rail"]');
  if (!ctx.ui.preview || !ctx.isWide) {
    existing?.remove();
    return;
  }

  let aside = existing;
  if (!aside) {
    aside = document.createElement('aside');
    aside.className = 'sm-preview-rail';
    aside.setAttribute('aria-label', 'Skill 内容预览栏');
    aside.setAttribute('data-region', 'preview-rail');
    aside.innerHTML = `
      <div class="sm-preview-rail-head">
        <div class="sm-preview-rail-title">
          <span class="sm-eyebrow">SKILL.md 预览</span>
          <strong data-pr-name></strong>
        </div>
        <button type="button" class="sm-icon-btn" data-action="close-preview-rail" data-fid="close-preview-rail" aria-label="关闭右侧预览栏" title="关闭预览（Esc）">${icon('close', 16)}</button>
      </div>
      <div class="sm-preview-rail-path" data-pr-path></div>
      <div class="sm-preview-rail-meta" data-pr-meta></div>
      <div class="sm-preview-rail-actions" data-pr-actions>
        <button type="button" class="sm-btn sm" data-action="open-preview-file" data-fid="pr-open-file" hidden>在编辑器打开</button>
        <button type="button" class="sm-btn sm" data-action="attach-preview-context" data-fid="pr-attach-ctx" hidden>附到对话</button>
      </div>
      <pre class="sm-preview-pre" data-pr-body tabindex="0"></pre>
    `;
    mainRoot.appendChild(aside);
  }

  const preview = ctx.ui.preview;
  const nameEl = aside.querySelector('[data-pr-name]');
  const pathEl = aside.querySelector('[data-pr-path]');
  const metaEl = aside.querySelector('[data-pr-meta]');
  const openBtn = aside.querySelector('[data-fid="pr-open-file"]');
  const attachBtn = aside.querySelector('[data-fid="pr-attach-ctx"]');
  const actionsEl = aside.querySelector('[data-pr-actions]');
  const bodyEl = aside.querySelector('[data-pr-body]');

  const { canAct, canAttach } = getPreviewActionFlags(preview, ctx.hostCapabilities);
  if (openBtn) openBtn.hidden = !canAct;
  if (attachBtn) attachBtn.hidden = !canAttach;
  if (actionsEl) actionsEl.hidden = !canAct && !canAttach;

  nameEl.textContent = preview.name || '';
  pathEl.textContent = preview.path || '';
  pathEl.title = preview.path || '';

  let meta = '';
  if (preview.loading) meta = '正在读取文件…';
  else if (preview.error) meta = preview.error;
  else if (preview.exists === false) meta = '文件不存在（路径可能已被移动）';
  else if (preview.truncated) meta = '内容较长，已显示前 65,536 字符';
  else meta = '纯文本预览 · 右侧栏非阻断，可继续操作左侧列表';
  if (metaEl.textContent !== meta) metaEl.textContent = meta;
  metaEl.classList.toggle('is-error', Boolean(preview.error) || preview.exists === false);

  let text = '';
  if (preview.loading) text = '正在读取 SKILL.md…';
  else if (preview.error) text = preview.error;
  else if (preview.exists === false) text = `SKILL.md 不存在：${preview.path || preview.name}`;
  else text = preview.content || '（文件为空）';
  if (bodyEl._smLastText !== text) {
    bodyEl.textContent = text;
    bodyEl._smLastText = text;
  }
  aside.dataset.previewName = esc(preview.name || '');
}
