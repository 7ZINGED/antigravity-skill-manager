import { fmtNum, reconcileKeyedList, dotColor, createSwitchDom, updateSwitchDom } from '../dom.mjs';
import {
  globalToggleControlKey,
  computeProjectStats,
} from '../state.mjs';
import { badgeHtml } from './common.mjs';

export function updateGlobalNavList(ul, groups, ctx) {
  reconcileKeyedList(ul, groups, {
    getKey: (g) => g.id,
    create: () => {
      const li = document.createElement('li');
      li.className = 'sm-nav-li';
      li.innerHTML = `
        <div class="sm-nav-item">
          <button type="button" class="sm-nav-select" data-action="select-global-group">
            <span class="sm-dot sm-dot-8 sm-nav-dot"></span>
            <span class="sm-nav-text">
              <span class="sm-nav-name"></span>
              <span class="sm-nav-sub"></span>
            </span>
          </button>
          <span class="sm-nav-switch-slot"></span>
        </div>
      `;
      const sw = createSwitchDom({ label: '全局分组开关' });
      li.querySelector('.sm-nav-switch-slot').appendChild(sw);
      li._refs = {
        item: li.querySelector('.sm-nav-item'),
        btn: li.querySelector('.sm-nav-select'),
        dot: li.querySelector('.sm-nav-dot'),
        name: li.querySelector('.sm-nav-name'),
        sub: li.querySelector('.sm-nav-sub'),
        sw,
      };
      return li;
    },
    update: (li, g) => {
      const r = li._refs;
      const selected = ctx.ui.selectedGlobalGroupId === g.id;
      li.classList.toggle('is-selected', selected);
      r.item.classList.toggle('is-selected', selected);
      r.btn.dataset.groupId = g.id;
      r.btn.setAttribute('data-fid', `nav-g:${g.id}`);
      if (selected) r.btn.setAttribute('aria-current', 'true');
      else r.btn.removeAttribute('aria-current');

      r.dot.style.backgroundColor = dotColor(g.color);
      const name = g.name || g.id;
      if (r.name.textContent !== name) r.name.textContent = name;
      const title = g.description ? `${name} — ${g.description}` : name;
      if (r.btn.title !== title) r.btn.title = title;

      const count = g.skillCount ?? (Array.isArray(g.skills) ? g.skills.length : 0);
      const missing = g.missingCount || 0;
      const sub = `${count} 个 · ~${fmtNum(g.tokens)} tok${missing > 0 ? ` · 缺 ${missing}` : ''}`;
      if (r.sub.textContent !== sub) r.sub.textContent = sub;

      const key = globalToggleControlKey(g.id);
      const pending = ctx.isPending(key);
      const checked = ctx.pendingValue(key, Boolean(g.enabled));
      updateSwitchDom(r.sw, {
        action: 'toggle-global-group',
        checked,
        pending,
        disabled: ctx.readonly || pending,
        label: `全局开启分组「${name}」`,
        title: checked ? '关闭全局生效（立即写入）' : '开启全局生效（立即写入）',
        fid: `sw-gt:${g.id}`,
        dataset: { groupId: g.id },
      });
    },
  });
}

export function updateProjectNavList(ul, projects, ctx) {
  reconcileKeyedList(ul, projects, {
    getKey: (p) => p.pathKey || p.path,
    create: () => {
      const li = document.createElement('li');
      li.className = 'sm-nav-li';
      li.innerHTML = `
        <div class="sm-nav-item">
          <button type="button" class="sm-nav-select" data-action="select-project">
            <span class="sm-nav-text">
              <span class="sm-nav-name"></span>
              <span class="sm-nav-sub"></span>
            </span>
            <span class="sm-nav-tag"></span>
          </button>
        </div>
      `;
      li._refs = {
        item: li.querySelector('.sm-nav-item'),
        btn: li.querySelector('.sm-nav-select'),
        name: li.querySelector('.sm-nav-name'),
        sub: li.querySelector('.sm-nav-sub'),
        tag: li.querySelector('.sm-nav-tag'),
      };
      return li;
    },
    update: (li, p) => {
      const r = li._refs;
      const selected =
        ctx.selectedProject && (ctx.selectedProject.pathKey || ctx.selectedProject.path) === (p.pathKey || p.path);
      li.classList.toggle('is-selected', Boolean(selected));
      r.item.classList.toggle('is-selected', Boolean(selected));
      r.btn.dataset.projectPath = p.path;
      r.btn.dataset.path = p.path;
      r.btn.setAttribute('data-fid', `nav-p:${p.pathKey || p.path}`);
      if (selected) r.btn.setAttribute('aria-current', 'true');
      else r.btn.removeAttribute('aria-current');

      const name = p.name || p.path;
      if (r.name.textContent !== name) r.name.textContent = name;
      r.btn.title = p.path;

      const stats = computeProjectStats(p, ctx.data.globalGroups, ctx.data.skills);
      const enabledEx = (p.exclusiveGroups || []).filter((g) => g.enabled).length;
      const enabledPins = (p.enabledGlobalGroupIds || []).length;
      const sub = !p.exists
        ? '目录不存在 · 开关已禁用'
        : `${enabledPins + enabledEx > 0 ? `叠加 ${enabledPins + enabledEx} 组 · ` : '全局基座 · '}共 ${stats.mergedCount} 个`;
      if (r.sub.textContent !== sub) r.sub.textContent = sub;

      const tagHtml = !p.exists
        ? badgeHtml('缺失', 'danger')
        : p.manual && !p.discovered
          ? badgeHtml('手动', 'mono')
          : p.isGitRepo
            ? badgeHtml('Git', 'mono')
            : '';
      if (r.tag.innerHTML !== tagHtml) r.tag.innerHTML = tagHtml;
    },
  });
}
