import { esc, fmtNum, signedNum } from '../dom.mjs';
import {
  computeProjectStats,
  getGitExcludeDisplayState,
  gitExcludeControlKey,
  sameProjectPath,
  getBudgetToneClass,
  getBudgetWarnPercent,
  getTokenBudget,
} from '../state.mjs';
import { icon } from '../icons.mjs';
import { badgeHtml, controlSwitchHtml } from './common.mjs';

function collectProjectBypass(project, data) {
  const own = project.external?.bypassEntries;
  const list = Array.isArray(own) && own.length > 0
    ? own
    : (data.sourceStatus?.bypassEntries || []).filter((entry) => {
        if (typeof entry === 'string') return false;
        if (entry.scope !== 'project') return false;
        return sameProjectPath(entry.targetPath || entry.projectPath || '', project.path);
      });
  return list.map((item) => (typeof item === 'string' ? item : item.entryPath || item.targetPath || JSON.stringify(item)));
}

function waterfallHtml(project, stats, ctx) {
  const ext = project.external || {};
  const src = ctx.data.sourceStatus || {};
  const budget = getTokenBudget(ctx.data);
  const warnPercent = getBudgetWarnPercent(ctx.data);
  const budgetPct = budget > 0 ? Math.round((stats.mergedTokens / budget) * 100) : 0;
  const budgetTone = getBudgetToneClass(stats.mergedTokens, budget, warnPercent);
  const budgetToneText = budgetTone === 'is-danger' ? 'sm-danger-text' : budgetTone === 'is-warn' ? 'sm-warn-text' : '';
  const exAll = project.exclusiveGroups || [];
  const exOn = exAll.filter((g) => g.enabled).length;
  const bypass = collectProjectBypass(project, ctx.data);

  const cards = [
    {
      step: '1',
      title: '全局开启基座',
      value: `${stats.globalCount} 个 · ~${fmtNum(stats.globalTokens)} tok`,
      sub: `全局已开启分组${src.externalGlobalInherits || src.externalGlobalEntries ? ` · 外部继承 ${src.externalGlobalInherits || 0} / 直连 ${src.externalGlobalEntries || 0}` : ''}`,
      cls: '',
    },
    {
      step: '2',
      title: '项目叠加全局分组',
      value: `+${stats.overlayOnlyCount} 净增 · ${signedNum(stats.overlayTokensDelta)} tok`,
      sub: `与全局重叠 ${stats.overlayOverlapCount} 个 · 本层净增叠在基座之上`,
      cls: 'is-accent',
    },
    {
      step: '3',
      title: '项目专属分组',
      value: `+${stats.exclusiveOnlyCount} 净增 · ${signedNum(stats.exclusiveTokensDelta)} tok`,
      sub: `开启 ${exOn}/${exAll.length} 个专属组 · 与上层重叠 ${stats.exclusiveOverlapCount} 个`,
      cls: 'is-purple',
    },
    {
      step: '4',
      title: '外部保留与直连条目',
      value: `外部继承 ${ext.inheritsCount ?? 0} · 直连 ${ext.entriesCount ?? 0}`,
      sub: bypass.length > 0 ? `含 ${bypass.length} 条绕过分组开关的直连路径` : '非托管条目原样保留，不随开关卸载',
      cls: bypass.length > 0 ? 'is-warn' : '',
    },
  ];

  const cardsHtml = cards
    .map(
      (c) => `<div class="sm-wf-card ${c.cls}"><div class="sm-wf-head"><span class="sm-wf-step">${c.step}</span><span>${esc(c.title)}</span></div><div class="sm-wf-value">${esc(c.value)}</div><div class="sm-wf-sub">${esc(c.sub)}</div></div>`,
    )
    .join('');

  const bypassHtml = bypass.length
    ? `<div class="sm-inline-alert is-warn">
        <div class="sm-inline-alert-head"><strong>${icon('alert', 14)} 绕过开关的直连 entries（${bypass.length}）</strong><button type="button" class="sm-btn sm warn" data-action="open-bypass-list" data-project-path="${esc(project.path)}" data-fid="proj-bypass-detail">查看全部</button></div>
        <p>这些路径直接写在 <code>entries</code> 中，关闭上方分组开关也不会卸载。建议在编译预览中核对后从配置文件中清理。</p>
        <ul class="sm-compact-list">${bypass.slice(0, 5).map((b) => `<li><code>${esc(b)}</code></li>`).join('')}</ul>
      </div>`
    : '';

  return `
    <div class="sm-wf-grid">${cardsHtml}</div>
    <div class="sm-wf-total">
      <span>瀑布汇总（已去重）：<strong>${stats.mergedCount}</strong> 个 Skill · 约 <strong>${fmtNum(stats.mergedTokens)}</strong> tokens</span>
      <span class="${budgetToneText}">占预算 ${budgetPct}%（${fmtNum(budget)} tok）</span>
    </div>
    ${bypassHtml}
  `;
}

export function renderProjectSummaryCard(project, ctx) {
  const stats = computeProjectStats(project, ctx.data.globalGroups, ctx.data.skills);
  const disabledGlobalAttr = ctx.readonly ? 'disabled' : '';
  const projectSwitchDisabled = !project.exists || ctx.readonly || ctx.isPending(gitExcludeControlKey(project.path)) || ctx.isPending(`${gitExcludeControlKey(project.path)}:compat`);

  let projectActionBtn = '';
  if (project.discovered) {
    projectActionBtn = `<button type="button" class="sm-btn sm" data-action="clear-project-config" data-project-path="${esc(project.path)}" data-fid="proj-clear" ${disabledGlobalAttr}>清除项目配置</button>`;
  } else if (project.manual) {
    projectActionBtn = `<button type="button" class="sm-btn sm danger-ghost" data-action="open-remove-project" data-project-path="${esc(project.path)}" data-fid="proj-remove" ${disabledGlobalAttr}>移除项目</button>`;
  }

  const gitKey = gitExcludeControlKey(project.path);
  const gitPending = ctx.isPending(`${gitKey}:compat`);
  const gitExcludeVal = gitPending
    ? ctx.pendingValue(`${gitKey}:compat`, Boolean(project.gitExclude))
    : Boolean(project.gitExclude);
  const gitStatus = getGitExcludeDisplayState(project);

  return `
    <div class="sm-card sm-proj-summary-card">
      <div class="sm-detail-top">
        <div>
          <div class="sm-detail-title-row">
            <h2 class="sm-detail-title">${esc(project.name)}</h2>
            ${project.exists ? '' : badgeHtml('目录不存在', 'danger')}
            ${project.hasSkillsJson ? badgeHtml('.agents/skills.json 已生成', 'ok') : badgeHtml('无项目级覆写文件', '')}
            ${project.discovered ? badgeHtml('自动发现', 'mono') : ''}
            ${project.manual && !project.discovered ? badgeHtml('手动添加', 'mono') : ''}
          </div>
          <div class="sm-path-text" title="${esc(project.path)}">${esc(project.path)}</div>
        </div>
        <div class="sm-action-row">
          <button type="button" class="sm-btn sm" data-action="preview-compiled" data-scope="project" data-project-path="${esc(project.path)}" data-fid="proj-preview-json">${icon('eye', 14)}编译预览</button>
          ${projectActionBtn}
        </div>
      </div>
      ${!project.exists ? `<div class="sm-inline-alert is-danger"><strong>该项目目录在磁盘上不存在。</strong>所有项目分组开关已禁用，无法写入 .agents/skills.json；可重新扫描或清理失效记录。</div>` : ''}
      <div class="sm-wf-wrap">
        <div class="sm-subsection-label">来源瀑布（4 层叠加去重）</div>
        ${waterfallHtml(project, stats, ctx)}
      </div>
      <div class="sm-git-row">
        ${
          project.isGitRepo
            ? `<div class="sm-git-controls">
                <label class="sm-inline-switch-label">
                  ${controlSwitchHtml({
                    action: 'toggle-git-exclude',
                    checked: gitExcludeVal,
                    disabled: projectSwitchDisabled,
                    pending: gitPending,
                    label: `自动写入 ${project.name} 的 .git/info/exclude`,
                    title: '自动将 .agents/skills.json 与 .agents/.sm-skills/ 写入本机 .git/info/exclude（不改 .gitignore）',
                    fid: `git-ex:${project.pathKey || project.path}`,
                    dataset: { projectPath: project.path },
                  })}
                  <span>自动写入 <code>.git/info/exclude</code></span>
                </label>
                <div class="sm-git-badges">
                  ${badgeHtml(gitStatus.prefLabel, gitStatus.prefBadgeKind, 'state.json 中保存的偏好设置 gitExclude')}
                  ${badgeHtml(gitStatus.actualLabel, gitStatus.actualBadgeKind, '磁盘 .git/info/exclude 中的真实检测状态 gitExcluded')}
                </div>
                ${gitStatus.hint ? `<span class="sm-hint-text">${esc(gitStatus.hint)}</span>` : ''}
              </div>`
            : `<span class="sm-hint-text">非 Git 仓库（未检测到 .git），无需配置 .git/info/exclude</span>`
        }
      </div>
    </div>
  `;
}
