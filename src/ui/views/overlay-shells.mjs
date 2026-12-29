import { esc, fmtNum, dotColor, formatEntityLabel } from '../dom.mjs';
import { isHexColor } from '../state.mjs';
import { icon } from '../icons.mjs';
import { swatchMarkup, PALETTE } from './common.mjs';

export function safeId(instanceId) {
  return String(instanceId).replace(/[^a-zA-Z0-9_-]/g, '');
}

export function projectRemoveHintText(removeSkillsJson) {
  return removeSkillsJson
    ? '将清除受管理的 .agents/skills.json 并清理专属 layer 目录（removeSkillsJson: true）'
    : '仅移出管理列表，保留磁盘上的 .agents/skills.json 与项目专属 layer 目录（removeSkillsJson: false）';
}

export function modalShell(
  entry,
  { title, subtitle = '', bodyHtml = '', footHtml = '', wide = false, xwide = false },
) {
  const id = `sm-modal-title-${safeId(entry.instanceId)}`;
  const sizeClass = `${wide ? ' wide' : ''}${xwide ? ' xwide' : ''}`;
  return `
    <div class="sm-overlay-backdrop" data-action="backdrop-close">
      <div class="sm-modal${sizeClass}" role="dialog" aria-modal="true" aria-labelledby="${id}" tabindex="-1" data-modal-type="${esc(entry.type)}">
        <div class="sm-modal-head">
          <div class="sm-modal-head-text">
            <h3 id="${id}">${esc(title)}</h3>
            ${subtitle ? `<div class="sm-modal-sub">${esc(subtitle)}</div>` : ''}
          </div>
          <button type="button" class="sm-icon-btn" data-action="close-overlay" data-fid="close-modal-x" aria-label="关闭" title="关闭（Esc）">${icon('close', 16)}</button>
        </div>
        <div class="sm-modal-body">${bodyHtml}</div>
        <div class="sm-modal-foot">${footHtml}</div>
      </div>
    </div>
  `;
}

export function buildFormShell(
  entry,
  ctx,
  { kind, title, subtitle, innerHtml, formId, submitText, footExtra = '' },
) {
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

export function groupFormInner(entry) {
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

export function countOf(value) {
  if (Array.isArray(value)) return value.length;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export function previewListHtml(value, fallbackLabel, mapItem = null) {
  if (Array.isArray(value)) {
    if (value.length === 0) return '<div class="sm-hint-text">无</div>';
    return `<ul class="sm-compact-list">${value
      .slice(0, 30)
      .map((item) => `<li>${esc(mapItem ? mapItem(item) : formatEntityLabel(item))}</li>`)
      .join('')}${value.length > 30 ? `<li>… 等 ${value.length} 项</li>` : ''}</ul>`;
  }
  const n = Number(value);
  if (Number.isFinite(n) && n > 0) return `<div class="sm-hint-text">${esc(fallbackLabel)}：${fmtNum(n)}</div>`;
  return '<div class="sm-hint-text">无</div>';
}
