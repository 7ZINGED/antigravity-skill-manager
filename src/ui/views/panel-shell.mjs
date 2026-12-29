import { esc } from '../dom.mjs';
import { icon } from '../icons.mjs';

export function panelShell(
  entry,
  { title, subtitle = '', bodyHtml = '', footHtml = '', bottom = false, lockedBody = false },
) {
  const id = `sm-panel-title-${String(entry.instanceId).replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return `
    <div class="sm-overlay-backdrop${bottom ? ' is-bottom' : ' is-drawer'}" data-action="backdrop-close">
      <div class="${bottom ? 'sm-sheet' : 'sm-drawer'}" role="dialog" aria-modal="true" aria-labelledby="${id}" tabindex="-1">
        <div class="sm-modal-head">
          <div class="sm-modal-head-text">
            <h3 id="${id}">${esc(title)}</h3>
            ${subtitle ? `<div class="sm-modal-sub" data-panel-subtitle>${esc(subtitle)}</div>` : ''}
          </div>
          <button type="button" class="sm-icon-btn" data-action="close-overlay" data-fid="close-overlay-head" aria-label="关闭" title="关闭（Esc）">${icon('close', 16)}</button>
        </div>
        <div class="sm-modal-body${lockedBody ? ' sm-body-locked' : ''}">${bodyHtml}</div>
        ${footHtml ? `<div class="sm-modal-foot">${footHtml}</div>` : ''}
      </div>
    </div>
  `;
}
