import { esc, setHtmlPreservingFocus, formatDate } from '../dom.mjs';
import { badgeHtml } from './common.mjs';
import { panelShell } from './panel-shell.mjs';

function legacyKindInfo(kind) {
  if (kind === 'temp') return { label: '临时残留', badge: 'danger', action: '确认后直删' };
  if (kind === 'duplicate') return { label: '重复副本', badge: 'warn', action: '确认后直删' };
  return { label: '仅本地独有', badge: 'accent', action: '移入回收站（30 天）' };
}

function getEffectiveCleanupSelected(entry, legacySkills) {
  const validNames = new Set((legacySkills || []).map((x) => x.name));
  return (entry.selected || []).filter((n) => validNames.has(n));
}

function cleanupListHtml(entry, ctx, effectiveSelected) {
  const selected = new Set(effectiveSelected);
  const items = ctx.data.legacySkills || [];
  if (items.length === 0) {
    return `<div class="sm-empty-box">当前没有可清理的旧目录残留。</div>`;
  }
  return items
    .map((item) => {
      const info = legacyKindInfo(item.kind);
      const checked = selected.has(item.name);
      return `
        <label class="sm-legacy-row${checked ? ' is-checked' : ''}">
          <input type="checkbox" class="sm-skill-check" data-action="toggle-cleanup-item" data-name="${esc(item.name)}" data-fid="cl-item:${esc(item.name)}" ${checked ? 'checked' : ''} ${entry.busy || ctx.readonly ? 'disabled' : ''} />
          <span class="sm-legacy-main">
            <span class="sm-legacy-name">${esc(item.name)}</span>
            <span class="sm-legacy-sub">${info.action}</span>
          </span>
          ${badgeHtml(info.label, info.badge)}
        </label>
      `;
    })
    .join('');
}

function cleanupReportHtml(report) {
  if (!report) return '';
  const removed = Array.isArray(report.removed) ? report.removed : [];
  const trashed = Array.isArray(report.trashed) ? report.trashed : [];
  const errors = Array.isArray(report.errors) ? report.errors : [];
  const head = report.ok
    ? `<strong>本次清理完成：直接删除 ${removed.length} 项，移入 30 天回收站 ${trashed.length} 项。</strong>`
    : `<strong>部分项目未成功：已直接删除 ${removed.length} 项，已移入回收站 ${trashed.length} 项，失败 ${errors.length} 项。</strong>`;
  const errList = errors.length
    ? `<ul class="sm-compact-list">${errors.map((e) => `<li><code>${esc(e.name)}</code>：${esc(e.error)}</li>`).join('')}</ul>`
    : '';
  const trashNote = trashed.length
    ? `<div class="sm-hint-text">已移入回收站的目录可在下方「可恢复回收站」中随时恢复。</div>`
    : '';
  return head + errList + trashNote;
}

function trashListHtml(ctx, entry) {
  const items = ctx.data.trashItems || [];
  if (items.length === 0) return `<div class="sm-hint-text">回收站为空。</div>`;
  return items
    .map((item) => {
      const expiresTs = Date.parse(item.expiresAt || '');
      const daysLeft = Number.isFinite(expiresTs)
        ? Math.max(0, Math.ceil((expiresTs - Date.now()) / 86400000))
        : null;
      const busy = entry.restoringId === item.id;
      return `
        <div class="sm-trash-row">
          <div class="sm-trash-info">
            <div class="sm-trash-name"><code>${esc(item.originalName)}</code></div>
            <div class="sm-legacy-sub">移入时间 ${esc(formatDate(item.trashedAt))} · ${daysLeft !== null ? `剩余约 ${daysLeft} 天` : `到期 ${esc(formatDate(item.expiresAt))}`}</div>
            <div class="sm-path-text" title="${esc(item.originalPath || '')}">${esc(item.originalPath || '')}</div>
          </div>
          <button type="button" class="sm-btn sm" data-action="restore-trash" data-id="${esc(item.id)}" data-fid="trash-r:${esc(item.id)}" ${busy || entry.busy || ctx.readonly ? 'disabled' : ''}>${busy ? '恢复中…' : '恢复'}</button>
        </div>
      `;
    })
    .join('');
}

function syncCleanupCounts(layer, entry, selectedCount, total) {
  const countEl = layer.querySelector('[data-panel-region="cleanup-count"]');
  if (countEl) {
    countEl.textContent = `已选 ${selectedCount} / ${total} 项（按类别分级处理）`;
  }
  const submitLabel = layer.querySelector('[data-cleanup-submit-label]');
  if (submitLabel) submitLabel.textContent = `确认处理 (${selectedCount})`;
  const submitBtn = layer.querySelector('[data-fid="cleanup-submit"]');
  if (submitBtn) submitBtn.disabled = entry.busy || selectedCount === 0;
}

export function cleanupShell(entry, ctx) {
  const paths = ctx.data.paths || {};
  return panelShell(entry, {
    title: '清理旧版直连目录',
    subtitle: `目录位置：${paths.legacySkillsDir || '~/.gemini/config/skills'}`,
    bodyHtml: `
      <div class="sm-inline-alert is-warn">
        <strong>按类别分级处理，绝不触碰源目录。</strong>
        <ul class="sm-compact-list">
          <li><code>duplicate</code> 重复副本 / <code>temp</code> 临时残留：确认后直接删除（链接仅解除链接）。</li>
          <li><code>local-only</code> 仅本地独有：移入 30 天回收站，可在下方一键恢复。</li>
        </ul>
        <div class="sm-hint-text">源目录 <code>${esc(paths.sourceSkillsDir || '')}</code> 不会被修改。建议同时在 CC Switch 中关闭向 Antigravity 的同步。</div>
      </div>
      <div class="sm-inline-alert ${entry.report && !entry.report.ok ? 'is-danger' : 'is-ok'}" data-panel-region="cleanup-report" ${entry.report ? '' : 'hidden'}></div>
      <div class="sm-toolbar-subrow">
        <span class="sm-hint-text" data-panel-region="cleanup-count"></span>
        <div class="sm-action-row">
          <button type="button" class="sm-btn sm ghost" data-action="cleanup-select-defaults" data-fid="cl-def" ${entry.busy || ctx.readonly ? 'disabled' : ''}>推荐勾选</button>
          <button type="button" class="sm-btn sm ghost" data-action="cleanup-select-none" data-fid="cl-none" ${entry.busy || ctx.readonly ? 'disabled' : ''}>全不选</button>
        </div>
      </div>
      <div class="sm-legacy-list" data-panel-region="cleanup-list"></div>
      <details class="sm-trash-details" data-panel-region="trash-details" ${entry.openTrash ? 'open' : ''}>
        <summary><span data-trash-summary-text>可恢复回收站</span></summary>
        <div class="sm-trash-body" data-panel-region="trash-list"></div>
      </details>
    `,
    footHtml: `
      <button type="button" class="sm-btn" data-action="close-overlay" data-fid="cleanup-close">关闭</button>
      <button type="button" class="sm-btn danger" data-action="submit-cleanup-legacy" data-fid="cleanup-submit" ${ctx.readonly ? 'disabled' : ''}><span data-cleanup-submit-label>确认处理</span></button>
    `,
  });
}

export function updateCleanupPanel(layer, entry, ctx) {
  const cache = (layer._smViewCache ||= {});
  const legacy = ctx.data.legacySkills || [];
  const legacySig = legacy.map((x) => x.name).join('|');
  const effectiveSelected = getEffectiveCleanupSelected(entry, legacy);

  const rev = entry._cleanupRev || 0;
  if (cache.cleanupRev !== rev || cache.cleanupLegacySig !== legacySig) {
    cache.cleanupRev = rev;
    cache.cleanupLegacySig = legacySig;
    setHtmlPreservingFocus(
      layer.querySelector('[data-panel-region="cleanup-list"]'),
      cleanupListHtml(entry, ctx, effectiveSelected),
    );
  }

  syncCleanupCounts(layer, entry, effectiveSelected.length, legacy.length);

  const reportEl = layer.querySelector('[data-panel-region="cleanup-report"]');
  if (reportEl && cache.reportRef !== entry.report) {
    cache.reportRef = entry.report || null;
    reportEl.hidden = !entry.report;
    reportEl.className = `sm-inline-alert ${entry.report && entry.report.ok ? 'is-ok' : 'is-danger'}`;
    reportEl.innerHTML = entry.report ? cleanupReportHtml(entry.report) : '';
  }

  const summaryText = layer.querySelector('[data-trash-summary-text]');
  if (summaryText) summaryText.textContent = `可恢复回收站（${ctx.data.trashItems.length}）· 保留 30 天`;

  const trashSig = `${ctx.data.trashItems.map((t) => t.id).join(',')}|${entry.restoringId || ''}|${entry.busy}|${ctx.readonly}`;
  if (cache.trashSig !== trashSig) {
    cache.trashSig = trashSig;
    setHtmlPreservingFocus(layer.querySelector('[data-panel-region="trash-list"]'), trashListHtml(ctx, entry));
  }
}
