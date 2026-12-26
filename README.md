# Antigravity Skill Manager

> Local Antigravity MCP App plugin for layered virtual skill-group management over `~/.cc-switch/skills` — keeps CC Switch GitHub updates intact while enabling one-click global toggles, cross-project overlays, and live Token budgeting.

一个运行在本机的 Antigravity MCP App 插件，用于对 `~/.cc-switch/skills` 中的 Skill 进行**虚拟分组、跨项目分层叠加、一键开关与上下文 Token 预算管理**。

插件对 `~/.cc-switch/skills` **严格只读**，不会移动、复制或修改源目录，完全保留 CC Switch 的 GitHub 更新能力；所有启停状态均编译为 Antigravity 原生支持的分层配置：

- `~/.gemini/config/skill-layers/*.json`（全局虚拟层）
- `~/.gemini/config/skills.json`（全局继承清单）
- `<project>/.agents/skills.json`（项目级叠加覆写）
- `<project>/.agents/.sm-skills/`（项目级托管 Skill 副本）

> 注：Antigravity 对工作区级 `.agents/skills.json` 施加工作区边界限制，`inherits` / `entries` 指向工作区外（包括 `~/` 与跨盘符绝对路径）会被静默忽略。因此项目启用的全局叠加分组与专属分组会由插件同步为工作区内的托管副本（`.agents/.sm-skills/`），再通过相对路径 `entries` + `include_only` 注入上下文；全局作用域仍直接继承 `~/.gemini/config/skill-layers/*.json`。

## 核心特性

- **全局分组 + 跨项目 4 态叠加 + 项目专属分组**：自由划分领域分组，跨项目查看「未生效 / 仅本项目生效 / 随全局生效 / 全局生效 · 冗余叠加」状态，并支持为单个项目新建专属分组。
- **4 层瀑布汇总与 Token 预算**：按「全局开启基座 → 项目叠加全局分组 → 项目专属分组 → 外部保留与直连条目」去重计算上下文 Token 占用与预算占比。
- **加权关键词自动归类**：对有效且未分组的 Skill 生成带置信度与理由的分类建议，支持 `dryRun` 预览与微调后批量应用。
- **原子事务与撤销栈**：通过 `sm_apply_ops` 支持 `requestId` 幂等、CAS 并发校验、跨进程文件锁、相同内容跳过写入与 `sm_undo` 快照回滚（24 小时过期，最多保留最近 10 个快照）。
- **无损 `.git/info/exclude` 管理**：仅在自有 `# >>> skill-manager` / `# <<< skill-manager` 注释块内管理 `.agents/skills.json` 与 `.agents/.sm-skills/` 忽略规则，不修改项目 `.gitignore`，区分「待生效 / 已忽略 / 未忽略」实况。
- **安全分级清理旧版目录**：基于 `lstat` 识别符号链接，仅对重复/临时残留直接删除（链接仅 unlink），对 `local-only` 目录移入 30 天回收站并支持面板恢复。
- **严格 JSON 恢复与零外网依赖**：配置文件损坏时自动备份为 `.corrupt-*.bak` 并进入 `readonly-recovery` 只读保护模式；界面单文件内联打包为 `dist/app.html`，无外部资源加载或网络请求，适配 MCP App 宿主严格沙箱。
- **UI + 对话双模式调用**：既可在 Antigravity 左侧栏 / 辅助面板中通过 GUI 操作，也可通过 MCP 工具在对话中查询、预览与批量调整分组。

## 环境要求

- Node.js `>= 22.12.0`
- 已安装并启用插件支持的 Antigravity 桌面客户端
- 可选：`~/.cc-switch/skills` 目录（CC Switch 管理的 Skill 源目录）

## 安装到 Antigravity

仓库已预构建 `dist/app.html`，克隆到 Antigravity 插件目录后只需安装运行时依赖：

### macOS / Linux

```bash
git clone https://github.com/7ZINGED/antigravity-skill-manager.git ~/.gemini/config/plugins/skill-manager
cd ~/.gemini/config/plugins/skill-manager
npm ci --omit=dev
```

### Windows (PowerShell)

```powershell
git clone https://github.com/7ZINGED/antigravity-skill-manager.git "$env:USERPROFILE\.gemini\config\plugins\skill-manager"
Set-Location "$env:USERPROFILE\.gemini\config\plugins\skill-manager"
npm ci --omit=dev
```

安装完成后重启 Antigravity 或刷新插件/MCP 服务，在左侧栏入口打开 **Skill 分组管理** 即可使用（也可在对话中调用 `skill_manager_panel`）。

> 提示：macOS 从 Finder/Dock 启动桌面应用时可能不会继承 nvm/Homebrew 的 shell `PATH`，如 MCP 启动提示找不到 `node`，请确保宿主进程 `PATH` 可解析 `node`（可先在终端用 `which node` 确认）。

> 提示：`mcp_config.json` 通过 `${PLUGIN_ROOT}` 与 `${PLUGIN_DATA}` 启动服务，运行数据保存在 Antigravity 分配的插件数据目录中，不会污染仓库目录。

## 本地开发与验证

```bash
npm ci
npm run build:ui   # 从 src/ui/ 打包单文件 dist/app.html（< 1 MiB）并同步生成 assets/logo.svg
npm test           # 运行 Node 内置 test runner 单元测试
```

`dist/app.html` 会在每次读取 `ui://skill-manager/app.html` 资源时从磁盘动态加载，纯前端改动执行 `npm run build:ui` 后重新打开或刷新面板即可生效。

## MCP 工具一览

| 工具名 | 可见性 | 说明 |
| --- | --- | --- |
| `skill_manager_panel` | UI 入口（`global` / `aux_pane`） | 打开 Skill 分组管理面板，支持指定初始标签页与项目 |
| `sm_get_state` | `app` + `model` | 读取 Skill、分组、项目、外部配置透视、回收站与恢复状态 |
| `sm_apply_ops` | `app` + `model` | 批量事务操作（支持 11 种 op、`dryRun` 预览、`requestId` 幂等与 `expectedRevision`） |
| `sm_undo` | `app` + `model` | 按撤销令牌与版本校验恢复最近事务快照 |
| `sm_auto_classify_ungrouped` | `app` + `model` | 基于加权关键词对未分组有效 Skill 生成或应用归类建议 |
| `sm_preview_compiled_config` | `app` + `model` | 只读预览 `global` 或 `project` 编译后的 `skills.json` 与外部条目计数 |
| `sm_preview_skill` | `app` + `model` | 只读预览 `SKILL.md`（界面返回最多 65,536 字符，对话文本自动截断至 ≤4096 字符） |
| `sm_cleanup_legacy_skills` | 仅 `app` | 分级清理 `~/.gemini/config/skills/` 中的旧版残留目录 |
| `sm_restore_legacy_trash` | 仅 `app` | 从 30 天回收站恢复 `local-only` 旧版 Skill 目录 |
| `sm_create_group` / `sm_update_group` / `sm_delete_group` | `app` + `model` | 兼容工具：新建、更新或删除全局/项目专属分组 |
| `sm_toggle_global_group` | `app` + `model` | 兼容工具：开关全局虚拟分组 |
| `sm_add_project` / `sm_remove_project` | `app` + `model` | 兼容工具：添加或移除项目（可选保留项目专属 layer 与 `skills.json`） |
| `sm_toggle_project_group` | `app` + `model` | 兼容工具：开关项目的全局叠加分组或专属分组 |
| `sm_set_project_git_exclude` | `app` + `model` | 兼容工具：设置是否自动维护 `.git/info/exclude` 注释块 |

## 目录结构

```text
├── assets/logo.svg          # 由 src/ui/logo.mjs 单源生成的插件图标
├── dist/app.html            # 预构建的单文件内联 MCP App 界面
├── mcp_config.json          # Antigravity MCP 服务启动配置
├── plugin.json              # Antigravity 插件清单
├── src/
│   ├── build-ui.mjs         # esbuild 单文件打包与 Logo 生成脚本
│   ├── presets.mjs          # 预设分组示例与加权关键词归类规则
│   ├── server.mjs           # MCP stdio 服务端与工具注册
│   ├── store.mjs            # 状态机、原子写入、锁、编译与回收站核心
│   └── ui/                  # 模块化前端源码（样式、状态、DOM、视图）
└── tests/
    ├── store.test.mjs       # 后端存储、事务、恢复与 MCP 协议测试
    └── ui-state.test.mjs    # 前端状态、过滤排序、展示逻辑与 Logo 回归测试
```

## 隐私与安全说明

- **无遥测与无联网**：插件不发起任何外部网络请求，也不收集或上传任何本地配置。
- **源目录只读**：始终不会修改或删除 `~/.cc-switch/skills/` 中的任何文件；项目级副本仅单向同步到工作区 `.agents/.sm-skills/`。
- **不触碰宿主主配置**：不读取也不修改 Antigravity 的 `config.json`。
- **预设示例脱敏**：`src/presets.mjs` 提供 9 个常见领域分组模板、精简后的公开示例 Skill 名称与关键词自动归类规则；首次初始化仅纳入本机磁盘实际存在的 Skill，用户可随时编辑或删除任何预设分组。

## License

[MIT](./LICENSE) © 2026 7ZINGED
