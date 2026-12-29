# 只读 Skill 源目录与工作区托管副本

我们决定对 `~/.cc-switch/skills`（或 `SKILL_MANAGER_SOURCE_DIR`）始终保持严格只读，全局作用域直接继承 `~/.gemini/config/skill-layers/*.json`，而项目作用域将启用 Skill 单向复制到 `<project>/.agents/.sm-skills/` 并通过工作区内相对路径 `entries` + `include_only` 注入。

## Considered Options

- **在工作区 `.agents/skills.json` 中使用跨盘符/家目录 `inherits`**：Antigravity 对工作区级配置施加边界限制，指向工作区外（包括 `~/` 与跨盘符绝对路径）的条目会被静默忽略。
- **使用符号链接或直接移动源目录**：会破坏 CC Switch 的 GitHub 更新机制，并在 Windows 上引入权限与跨卷兼容性风险。

## Consequences

- 项目级变更需要在 `<project>/.agents/.sm-skills/` 维护清单 `.sm-manifest.json` 并在源 Skill 更新或成员变更时增量同步/清理陈旧副本。
- 全局分组与项目副本共享同一只读源目录，不会因项目操作损坏上游 Skill。
