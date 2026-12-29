# 严格 JSON 恢复模式与预构建单文件产物

我们决定在 `state.json` 或目标 `skills.json` 损坏/为空时绝不静默覆盖，而是备份为 `.corrupt-*.bak` 并进入 `readonly-recovery` 或抛 `PARSE_ERROR`；同时将前端打包为内联单文件 `dist/app.html`（`< 1 MiB`）、服务端打包为单文件 `dist/server.mjs` 一并提交入库。

## Considered Options

- **损坏时自动回退到默认空配置并覆写**：虽然能立刻恢复运行，但会永久抹除用户手工维护的分组或外部 `inherits`/`entries`。
- **要求用户克隆后手动执行 `npm ci && npm run build`**：增加非开发者安装插件的门槛，且运行时加载大量 `node_modules` 文件会拖慢 MCP 冷启动。

## Consequences

- 所有运行时界面资源必须零外部网络请求、单文件内联，以适配 MCP App 宿主的严格沙箱（`default-src 'none'`）。
- 仓库必须通过提交前钩子与 CI 校验 `src/` 变更是否同步更新了 `dist/app.html`、`dist/server.mjs` 与 `assets/logo.svg`。
