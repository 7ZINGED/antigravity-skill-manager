# 使用 `.git/info/exclude` 自有注释块管理忽略规则

我们决定仅在目标 Git 仓库的 `.git/info/exclude` 中维护 `# >>> skill-manager` 至 `# <<< skill-manager` 注释块来忽略 `.agents/skills.json` 与 `.agents/.sm-skills/`，而绝不修改项目 `.gitignore`。

## Considered Options

- **直接修改项目 `.gitignore`**：会将个人本机工具配置污染进团队共享仓库的提交历史，容易引发代码审查摩擦。
- **不维护任何忽略规则**：会导致 `.agents/skills.json` 与 `.agents/.sm-skills/` 长期出现在 `git status` 中，用户极易误提交托管副本。

## Consequences

- 规则只对本机生效且完全无损：注释块外的所有用户规则原样保留，关闭或移除项目配置时仅精确移除自有块。
- 若仓库使用 worktree、自定义 gitdir 或符号链接异常路径，会拒绝不安全写入并在界面中真实反馈「待生效 / 已忽略 / 未忽略」状态。
