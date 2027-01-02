# Antigravity Skill Manager

> Local Antigravity MCP App plugin for layered virtual skill-group management over `~/.cc-switch/skills` — keeps CC Switch GitHub updates intact while enabling one-click global toggles, cross-project overlays, and live Token budgeting.

一个运行在本机的 Antigravity MCP App 插件，用于对 `~/.cc-switch/skills` 中的 Skill 进行**虚拟分组、跨项目分层叠加、一键开关与上下文 Token 预算管理**。

插件对 `~/.cc-switch/skills` **严格只读**（绝不修改、移动或删除源文件），完全保留 CC Switch 的 GitHub 更新能力；所有启停状态均编译为 Antigravity 原生支持的分层配置，仅在启用项目级覆写时单向复制所需 Skill 到对应工作区的 `.agents/.sm-skills/`：

- `~/.gemini/config/skill-layers/*.json`（全局虚拟层）
- `~/.gemini/config/skills.json`（全局继承清单）
- `<project>/.agents/skills.json`（项目级叠加覆写）
- `<project>/.agents/.sm-skills/`（项目级托管 Skill 副本）

> 注：Antigravity 对工作区级 `.agents/skills.json` 施加工作区边界限制，`inherits` / `entries` 指向工作区外（包括 `~/` 与跨盘符绝对路径）会被静默忽略。因此项目启用的全局叠加分组与专属分组会由插件同步为工作区内的托管副本（`.agents/.sm-skills/`），再通过相对路径 `entries` + `include_only` 注入上下文；全局作用域仍直接继承 `~/.gemini/config/skill-layers/*.json`。

## 核心特性

- **全局分组 + 跨项目 4 态叠加 + 项目专属分组**：自由划分领域分组，跨项目查看「未生效 / 仅本项目生效 / 随全局生效 / 全局生效 · 冗余叠加」状态，并支持为单个项目新建专属分组。
- **4 层瀑布汇总与 Token 预算**：按「全局开启基座 → 项目叠加全局分组 → 项目专属分组 → 外部保留与直连条目」去重计算上下文 Token 占用与预算占比。
- **加权关键词自动归类**：对有效且未分组的 Skill 生成带置信度与理由的分类建议，支持 `dryRun` 预览与微调后批量应用。
- **真·多步撤销与快照历史**：通过 `sm_apply_ops` 支持 `requestId` 幂等、CAS 并发校验、跨进程文件锁、相同内容跳过写入；每次写事务保存快照（24 小时有效、最多保留最近 10 个），支持顶栏常驻「撤销」/「历史 (N)」按钮、`Ctrl+Z` / `Cmd+Z` 逐步回滚，以及 `allowJump: true` 直接跳回较早快照。
- **按需暴露 MCP 工具（零冗余上下文）**：默认仅向 AI 暴露面板入口，全部 `sm_*` 工具默认仅面板可见；可在面板顶栏「AI 工具」切换 `off`（仅面板）/ `readonly`（3 个只读工具）/ `all`（9 个读写工具），支持 `SKILL_MANAGER_MODEL_TOOLS` 环境变量覆盖，并实时推送 `notifications/tools/list_changed`。
- **宿主主题联动与预览快捷操作**：自动绑定 Antigravity 宿主 6 个 CSS 主题 Token（含 AA 回退），预览栏支持「在编辑器打开」与能力门控的「附到对话」，缺失源目录时给出 `SKILL_MANAGER_SOURCE_DIR` 引导与一键重扫；支持 `/` 搜索快捷键。
- **无损 `.git/info/exclude` 管理**：仅在自有 `# >>> skill-manager` / `# <<< skill-manager` 注释块内管理 `.agents/skills.json` 与 `.agents/.sm-skills/` 忽略规则，不修改项目 `.gitignore`，区分「待生效 / 已忽略 / 未忽略」实况。
- **安全分级清理旧版目录**：基于 `lstat` 识别符号链接，仅对重复/临时残留直接删除（链接仅 unlink），对 `local-only` 目录移入 30 天回收站并支持面板恢复。
- **按需检查与 Release 原子更新**：设置页「关于与更新」仅在用户手动点击时查询 GitHub Releases（后台零联网）；下载更新包后严格校验 SHA-256 并原子替换运行文件（失败自动回滚旧版），开发联接与 Git 源码仓模式下自动禁用覆写以保护本地源码。
- **跨平台安装/卸载器与卸载前一键回滚**：仓库内置 `install.ps1` / `install.sh`（默认安装精简运行时到插件目录，支持 `--link` 开发联接）与 `uninstall.ps1` / `uninstall.sh`（安全解除联接、不误删源码）；设置页「维护与恢复」亦提供「预演并回滚托管文件」，方便直接从 Antigravity 插件页卸载时实现零残留。
- **严格 JSON 恢复与零外网依赖**：配置文件损坏时自动备份为 `.corrupt-*.bak` 并进入 `readonly-recovery` 只读保护模式；界面单文件内联打包为 `dist/app.html`，无外部资源加载或网络请求，适配 MCP App 宿主严格沙箱。
- **UI + 对话双模式调用**：既可在 Antigravity 左侧栏 / 辅助面板中通过 GUI 操作，也可按需打开 AI 工具可见性后在对话中查询、预览与批量调整分组。

## 环境要求

- Node.js `>= 22.12.0`
- 已安装并启用插件支持的 Antigravity 桌面客户端
- 默认 Skill 源目录：`~/.cc-switch/skills`（若该目录不存在，则总库为空；非 CC Switch 用户可通过环境变量 `SKILL_MANAGER_SOURCE_DIR` 指定自定义 Skill 源目录）

## 安装到 Antigravity

仓库已预构建 `dist/app.html`、`dist/server.mjs` 与独立卸载脚本 `dist/uninstall.mjs`，**不需要执行 `npm ci`**。可将仓库克隆或解压 GitHub Releases ZIP 到**任意位置**，再运行统一安装器安装到 Antigravity 插件目录（仅复制精简运行时文件并写入 `.sm-install.json`）：

### Windows (PowerShell)

```powershell
git clone https://github.com/7ZINGED/antigravity-skill-manager.git
cd antigravity-skill-manager
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1
```

### macOS / Linux

```bash
git clone https://github.com/7ZINGED/antigravity-skill-manager.git
cd antigravity-skill-manager
sh ./install.sh
```

> 开发者本地调试可附加 `--link` 参数创建目录联接/符号链接直连源码仓（例如 `.\install.ps1 --link`）。正式安装后即可安全移动或删除临时源码目录，面板内的「检查更新」会通过 GitHub Releases 自动更新安装目录而不影响开发仓库。

安装完成后重启 Antigravity 或刷新插件/MCP 服务，在左侧栏入口打开 **Skill 分组管理** 即可使用（也可在对话中调用 `skill_manager_panel`）。

> 提示：**首次启动会自动初始化配置**——第一次打开面板或调用 `sm_get_state` 时，插件会初始化 `state.json`、生成 9 个预设分组并默认开启 `general`，同时编译写入 `~/.gemini/config/skills.json` 与 `~/.gemini/config/skill-layers/general.json`；已有非托管的外部 `inherits` / `entries` 会原样保留，不会被覆盖。

> 提示：macOS 从 Finder/Dock 启动桌面应用时可能不会继承 nvm/Homebrew 的 shell `PATH`，如 MCP 启动提示找不到 `node`，请确保宿主进程 `PATH` 可解析 `node`（可先在终端用 `which node` 确认）。

> 提示：`mcp_config.json` 通过 `${PLUGIN_ROOT}` 与 `${PLUGIN_DATA}` 启动服务，运行数据保存在 Antigravity 分配的插件数据目录中，不会污染仓库目录。

## 卸载与清理

Antigravity 插件管理页的「卸载」仅删除插件目录本身。为确保零残留，提供以下两种方式：

### 方式一：面板内一键回滚 + 插件页卸载（推荐给桌面端用户）

1. 打开 **设置 → 维护与恢复 → 卸载前一键回滚全部托管文件**，点击 **预演并回滚托管文件**。
2. 核对预演清单后确认，插件会无损撤回全局 `skill-layers/` 托管文件、全局与项目 `skills.json` 的托管条目、全部项目 `.agents/.sm-skills/` 副本以及 `.git/info/exclude` 自有注释块（绝不触碰 `~/.cc-switch/skills/`、项目 `.gitignore` 与非托管条目）。
3. 随后在 Antigravity 插件管理页点击卸载本插件即可实现零残留。

### 方式二：统一卸载脚本（一步完成回滚 + 移除插件目录与数据）

```powershell
# Windows (PowerShell)
powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\.gemini\config\plugins\skill-manager\uninstall.ps1"
```

```bash
# macOS / Linux
sh ~/.gemini/config/plugins/skill-manager/uninstall.sh
```

附加 `--keep-data` 可保留插件数据目录；附加 `--dry-run` 仅预演不写入。若插件目录为 `--link` 开发联接，卸载脚本**仅解除联接本身，绝不会删除源码仓库**。

## 本地开发与验证

```bash
npm ci
npm run build        # 构建单文件 dist/app.html（< 1 MiB）、dist/server.mjs 并生成 assets/logo.svg
npm run build:ui     # 仅构建前端单文件 dist/app.html 并同步生成 assets/logo.svg
npm run build:server # 仅打包单文件 MCP 服务端 dist/server.mjs（缩短冷启动耗时）
npm test             # 运行 Node 内置 test runner 单元测试
npm run check:ci     # 统一 CI 门禁（禁入库文件、LF、文件大小、产物漂移、全量测试）
npm run check:dist   # 校验预构建产物无漂移
npm run check:sizes  # 严格检查 src/、scripts/、tests/ 单文件 <= 20,480 B
npm run bench        # 量化冷启动与重开耗时（可加 --real 只读测本机目录）
```

> 开发快路径：设置环境变量 `SKILL_MANAGER_APP_HTML`（会 `.trim()`，空白值自动忽略）可覆盖服务端读取的 `app.html` 路径；设置 `SKILL_MANAGER_MODEL_TOOLS=off|readonly|all` 可临时覆盖 AI 工具可见性设置。

`dist/app.html` 会在每次读取 `ui://skill-manager/app.html` 资源时按文件变更时间与大小按需刷新，纯前端改动执行 `npm run build:ui` 后重新打开或刷新面板即可生效。修改后端代码后执行 `npm run build:server` 并重启 MCP 服务即可生效。

## MCP 工具一览

共注册 **15 个无冗余工具**（含面板入口与 14 个 `sm_*` 工具）。默认 `modelToolVisibility = off`，向 AI 仅暴露面板入口以节省上下文；可在 **设置 → 常规 → AI 对话工具可见性** 切换 `off`（仅面板）/ `readonly`（只读 3 个工具）/ `all`（读写 9 个工具），变更后会实时发送 `notifications/tools/list_changed`。

| 工具名 | 档位 / 默认可见性 | 说明 |
| --- | --- | --- |
| `skill_manager_panel` | UI 入口（`global` / `aux_pane`） | 打开 Skill 分组管理面板，支持指定初始标签页与项目 |
| `sm_get_state` | `readonly`（默认仅 `app`） | 读取 Skill、分组、项目、撤销栈、可见性设置与恢复状态 |
| `sm_preview_compiled_config` | `readonly`（默认仅 `app`） | 只读预览 `global` 或 `project` 编译后的 `skills.json` 与外部条目计数 |
| `sm_preview_skill` | `readonly`（默认仅 `app`） | 只读预览 `SKILL.md`（界面最多 65,536 字符，对话文本截断至 ≤4096 字符） |
| `sm_apply_ops` | `write`（默认仅 `app`） | 批量事务操作（支持分组/成员/开关/`tokenBudget`/`modelToolVisibility`、`dryRun`、`requestId` 幂等与 `expectedRevision`） |
| `sm_undo` | `write`（默认仅 `app`） | 按撤销令牌与版本校验多步回滚（`allowJump: true` 可直接跳回较早快照） |
| `sm_auto_classify_ungrouped` | `write`（默认仅 `app`） | 基于加权关键词对未分组有效 Skill 生成或应用归类建议 |
| `sm_add_project` / `sm_remove_project` | `write`（默认仅 `app`） | 添加或移除项目（可选保留项目专属 layer 与 `skills.json`） |
| `sm_set_project_git_exclude` | `write`（默认仅 `app`） | 设置是否自动维护 `.git/info/exclude` 自有注释块 |
| `sm_cleanup_legacy_skills` | 强制仅 `app` | 分级清理 `~/.gemini/config/skills/` 中的旧版残留目录 |
| `sm_restore_legacy_trash` | 强制仅 `app` | 从 30 天回收站恢复 `local-only` 旧版 Skill 目录 |
| `sm_rollback_managed_files` | 强制仅 `app` | 卸载前预演或无损撤回全局与所有项目的托管文件及 Git 排除块 |
| `sm_check_update` / `sm_apply_update` | 强制仅 `app` | 仅在用户点击「检查更新」时查询 GitHub Releases 并经 SHA-256 校验后原子更新 |

## 目录结构

```text
├── .githooks/               # pre-commit 与 pre-push（统一调用 scripts/verify-ci.mjs）
├── .github/workflows/       # 双平台（ubuntu + windows）CI 工作流
├── assets/logo.svg          # 由 src/ui/logo.mjs 单源生成的插件图标
├── dist/
│   ├── app.html             # 预构建的单文件内联 MCP App 界面
│   └── server.mjs           # 预构建的单文件 MCP 服务端（缩短冷启动）
├── docs/adr/                # 关键架构决策记录（0001–0003）
├── mcp_config.json          # Antigravity MCP 服务启动配置
├── plugin.json              # Antigravity 插件清单
├── scripts/
│   ├── bench-startup.mjs    # 启动速度量化基准脚本
│   ├── check-dist-sync.mjs  # 预构建产物 SHA-256 漂移校验
│   ├── check-file-sizes.mjs # 单文件 <= 20,480 B 门禁
│   └── verify-ci.mjs        # 统一 CI 校验程序（npm run check:ci）
├── src/
│   ├── build-server.mjs     # esbuild 服务端单文件打包脚本
│   ├── build-ui.mjs         # esbuild 单文件打包与 Logo 生成脚本
│   ├── build-utils.mjs      # 共享 esbuild 插件（pruneZodLocales）
│   ├── presets.mjs          # 预设分组示例与加权关键词归类规则
│   ├── server.mjs           # MCP stdio 服务端与动态工具可见性控制
│   ├── store.mjs            # Store 门面入口
│   ├── store/               # 18 个内聚后端模块（事务、多步撤销、扫描、编译、Git 排除、更新等）
│   └── ui/                  # 模块化前端源码（state/、views/、controllers/、styles/）
└── tests/
    ├── helpers/             # 测试环境与复用 MCP stdio 客户端
    ├── hooks.test.mjs       # 门禁脚本、.gitattributes LF 与 CI 接线测试
    ├── mcp-server.test.mjs  # MCP 协议、精简工具与动态可见性测试
    ├── store-*.test.mjs     # 后端核心、事务、多步撤销、项目、性能与兼容性测试
    ├── updater.test.mjs     # 本地 Git 裸仓更新检查、脏工作区拦截与分叉对齐测试
    ├── ui-host.test.mjs     # 宿主主题/能力门控、Logo 与状态归一化测试
    └── ui-state.test.mjs    # 前端过滤、排序、4 态叠加与 Token 统计测试
```

## 隐私与安全说明

- **无遥测与无后台联网**：插件在启动与日常使用时绝不发起任何外部网络请求，也不收集或上传任何本地配置；仅在用户主动点击 **设置 → 关于与更新 → 检查更新 / 立即更新** 时，请求 GitHub Releases API 并经 SHA-256 校验后原子替换安装目录运行文件。
- **源目录只读**：始终不会修改、移动或删除 `~/.cc-switch/skills/` 中的任何文件；项目级副本仅单向同步到工作区 `.agents/.sm-skills/`。
- **不触碰宿主主配置**：不读取也不修改 Antigravity 的 `config.json`。
- **预设示例脱敏**：`src/presets.mjs` 提供 9 个常见领域分组模板、精简后的公开示例 Skill 名称与关键词自动归类规则；首次初始化仅纳入本机磁盘实际存在的 Skill，用户可随时编辑或删除任何预设分组。

### 本地文件访问边界

| 访问类型 | 路径 | 说明 |
| --- | --- | --- |
| **只读** | `~/.cc-switch/skills/`（或 `SKILL_MANAGER_SOURCE_DIR`） | 扫描 Skill 目录与 `SKILL.md` 元数据/预览；仅单向复制项目所需副本，绝不回写源目录 |
| **只读** | `~/.gemini/config/projects/*.json` | 自动发现本地 Antigravity 项目名称与目录路径 |
| **只读 / 按需写入** | `<project>/.git/info/exclude` | 检测忽略实况；仅在自有 `# >>> skill-manager` / `# <<< skill-manager` 注释块内增删规则，不改 `.gitignore` |
| **只读 / 按需写入** | `<project>/.agents/skills.json` | 保留非托管 `inherits` / `entries`，仅维护指向 `.agents/.sm-skills` 的受托管相对条目 |
| **写入** | `~/.gemini/config/skills.json` 与 `~/.gemini/config/skill-layers/` | 编译全局继承清单与虚拟分组层 JSON（保留外部条目） |
| **写入** | `<project>/.agents/.sm-skills/` | 单向同步项目启用的托管 Skill 副本与清单 `.sm-manifest.json` |
| **写入** | `${PLUGIN_DATA}`（回退 `~/.gemini/config/skill-manager-data/`） | 存储 `state.json`、`meta-cache.json`、`undo/` 快照与 `trash/` 30 天回收站 |
| **清理 / 删除** | `~/.gemini/config/skills/` | 仅在用户于面板确认调用 `sm_cleanup_legacy_skills`（仅 `app` 可见）时执行：同名重复目录与 `.cc-switch-toggle-*` 临时目录会被**直接删除**（符号链接仅 `unlink`），`local-only` 目录移入 30 天回收站并支持恢复 |

## License

[MIT License](https://github.com/7ZINGED/antigravity-skill-manager/blob/main/LICENSE) © 2026 7ZINGED
