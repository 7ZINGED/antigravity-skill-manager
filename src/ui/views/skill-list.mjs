import { esc, fmtNum, reconcileKeyedList, setHtmlPreservingFocus } from '../dom.mjs';
import { memberControlKey } from '../state.mjs';
import { badgeHtml, groupDotsInner } from './common.mjs';

function createSkillLi() {
  const li = document.createElement('li');
  li.className = 'sm-skill-row';
  li.innerHTML = `
    <label class="sm-skill-hit">
      <input type="checkbox" class="sm-skill-check" />
      <span class="sm-skill-main">
        <span class="sm-skill-line">
          <span class="sm-skill-name"></span>
          <span class="sm-skill-badges"></span>
        </span>
        <span class="sm-skill-desc"></span>
      </span>
      <span class="sm-dots-slot"></span>
    </label>
    <span class="sm-skill-side">
      <span class="sm-token-num"></span>
      <span class="sm-row-actions"></span>
    </span>
  `;
  li._refs = {
    hit: li.querySelector('.sm-skill-hit'),
    check: li.querySelector('.sm-skill-check'),
    name: li.querySelector('.sm-skill-name'),
    badges: li.querySelector('.sm-skill-badges'),
    desc: li.querySelector('.sm-skill-desc'),
    dots: li.querySelector('.sm-dots-slot'),
    token: li.querySelector('.sm-token-num'),
    actions: li.querySelector('.sm-row-actions'),
  };
  return li;
}

function buildBadgesHtml(item) {
  const parts = [];
  if (item.missing) {
    parts.push(badgeHtml('失效引用', 'danger', '源目录中不存在该 Skill'));
    if (item.refBadge && item.refBadge !== '失效引用') {
      parts.push(badgeHtml(item.refBadge, 'warn', item.refBadge));
    }
  } else {
    if (item.isGlobalEnabled) parts.push(badgeHtml('全局生效', 'ok'));
    if (item.valid === false) {
      parts.push(badgeHtml('格式异常', 'danger', item.issue || 'frontmatter 校验未通过'));
    }
    if (item.nameMismatch) {
      parts.push(badgeHtml('frontmatter 名不同', 'warn', `frontmatter name: ${item.displayName || ''}`));
    }
    if (Array.isArray(item.groupIds) && item.groupIds.length === 0) {
      parts.push(badgeHtml('未分组', 'warn'));
    }
  }
  return parts.slice(0, 3).join('');
}

function buildActionsHtml(item, ctx) {
  const mKey = item.missing
    ? memberControlKey(item.scope, item.projectPath, item.groupId, item.name)
    : '';
  const rowPending = item.pending || (mKey ? ctx.isPending(mKey) : false);
  const disabledAttr = item.disabled || rowPending || ctx.readonly ? 'disabled' : '';
  if (item.missing) {
    const ds = [
      `data-skill="${esc(item.name)}"`,
      `data-scope="${esc(item.scope || 'global')}"`,
      item.groupId ? `data-group-id="${esc(item.groupId)}"` : '',
      item.projectPath ? `data-project-path="${esc(item.projectPath)}"` : '',
    ]
      .filter(Boolean)
      .join(' ');
    return `<button type="button" class="sm-btn sm danger-ghost" data-action="remove-ghost" ${ds} data-fid="ghost:${esc(item.key)}" ${disabledAttr}>移除引用</button>`;
  }

  const buttons = [];
  if (item.showQuickAssign) {
    buttons.push(
      `<button type="button" class="sm-btn sm ghost" data-action="quick-assign" data-skill="${esc(item.name)}" data-fid="assign:${esc(item.key)}" ${item.disabled ? 'disabled' : ''}>分组</button>`,
    );
  }
  buttons.push(
    `<button type="button" class="sm-btn sm ghost" data-action="preview-skill" data-skill="${esc(item.name)}" data-fid="prev:${esc(item.name)}">预览</button>`,
  );
  return buttons.join('');
}

function updateSkillLi(li, item, ctx) {
  const r = li._refs;
  const mKey =
    item.checkAction === 'toggle-member'
      ? memberControlKey(item.scope, item.projectPath, item.groupId, item.name)
      : '';
  const mPending = mKey ? ctx.isPending(mKey) : false;
  const effectiveChecked = mKey ? ctx.pendingValue(mKey, Boolean(item.checked)) : Boolean(item.checked);
  const isDisabled =
    item.disabled ||
    item.pending ||
    mPending ||
    (item.checkAction === 'toggle-member' && ctx.readonly);

  li.classList.toggle('is-checked', !item.missing && item.checkAction === 'toggle-member' && effectiveChecked);
  li.classList.toggle('is-selected', Boolean(item.selected));
  li.classList.toggle('is-ghost', Boolean(item.missing));
  li.classList.toggle('is-pending', Boolean(item.pending || mPending));
  r.hit.classList.toggle('is-static', Boolean(item.hideCheckbox));

  const showCheck = !item.hideCheckbox && Boolean(item.checkAction);
  r.check.hidden = !showCheck;
  if (showCheck) {
    r.check.checked = effectiveChecked;
    r.check.setAttribute('aria-checked', effectiveChecked ? 'true' : 'false');
    r.check.disabled = Boolean(isDisabled);
    r.check.dataset.action = item.checkAction;
    r.check.dataset.skill = item.name;
    if (item.scope) r.check.dataset.scope = item.scope;
    else delete r.check.dataset.scope;
    if (item.groupId) r.check.dataset.groupId = item.groupId;
    else delete r.check.dataset.groupId;
    if (item.projectPath) r.check.dataset.projectPath = item.projectPath;
    else delete r.check.dataset.projectPath;
    const fid = `chk:${item.checkAction}:${item.scope || ''}:${item.projectPath || ''}:${item.groupId || ''}:${item.name}`;
    r.check.setAttribute('data-fid', fid);
    r.check.setAttribute(
      'aria-label',
      item.checkAction === 'select-skill' ? `选择 ${item.name}` : `切换 ${item.name} 的分组成员`,
    );
    r.check.title = item.checkAction === 'select-skill' ? '点击选择，Shift+Click 连选' : '点击立即保存';
  }

  if (r.name.textContent !== item.name) r.name.textContent = item.name;
  r.name.title = item.nameMismatch ? `${item.name}（frontmatter: ${item.displayName || ''}）` : item.name || '';

  const badgesHtml = buildBadgesHtml(item);
  if (r.badges.innerHTML !== badgesHtml) r.badges.innerHTML = badgesHtml;

  const descText = item.description || '（无描述）';
  if (r.desc.textContent !== descText) r.desc.textContent = descText;
  const descTitle =
    item.valid === false && item.issue
      ? `${descText} · ${item.issue}`
      : descText;
  if (r.desc.title !== descTitle) r.desc.title = descTitle;

  const dots = groupDotsInner(item.groupIds, ctx.groupMap, 3);
  if (r.dots.innerHTML !== dots.html) r.dots.innerHTML = dots.html;
  r.dots.title = dots.title;
  r.dots.classList.toggle('sm-dots-hidden', dots.count === 0);

  const tokenText = item.missing ? '失效' : `~${fmtNum(item.tokens)} tok`;
  if (r.token.textContent !== tokenText) r.token.textContent = tokenText;
  r.token.title = item.missing ? '失效引用不计入 Token' : '估算上下文 Token 占用';

  const actionsHtml = buildActionsHtml(item, ctx);
  setHtmlPreservingFocus(r.actions, actionsHtml);
}

export function updateSkillList(ul, items, ctx, emptyText = '没有匹配的 Skill') {
  if (!ul) return;
  const list = Array.isArray(items) && items.length > 0
    ? items
    : [{ key: '__empty__', empty: true }];

  reconcileKeyedList(ul, list, {
    getKey: (item) => item.key,
    create: (item) => (item.empty ? createEmptyLi(emptyText) : createSkillLi()),
    update: (li, item) => {
      if (item.empty) updateEmptyLi(li, emptyText);
      else updateSkillLi(li, item, ctx);
    },
  });
}

function createEmptyLi(text) {
  const li = document.createElement('li');
  li.className = 'sm-skill-empty';
  li.textContent = text;
  return li;
}

function updateEmptyLi(li, text) {
  li.className = 'sm-skill-empty';
  if (li.textContent !== text) li.textContent = text;
}
