# Claude Session Desk 1.4.5

## 新增

- 设置页新增「Claude 启动环境变量」：按 `KEY=VALUE` 每行一条配置，应用到新启动的终端和定时任务。例如：
  - `CLAUDE_CODE_AUTO_MODE_SERVER=0`
  - `CLAUDE_CODE_AUTO_MODE_MODEL=<模型 ID>`
- 权限模式新增 `bypassPermissions`：任务编辑、新建对话、默认权限模式均可选；选中时显示红色危险提示（跳过全部权限检查，公司策略可能禁用）。

## 说明

- 环境变量只对新启动的终端和定时任务生效，已在运行的会话需要重启。
- 变量以明文保存在本机 `config.json` 的 `settings.claudeEnv`，请勿填写敏感令牌。
- `bypassPermissions` 会让 Claude 跳过所有权限检查；只在隔离环境或明确接受风险时使用。
- 本次同时包含 1.4.4 的修复：手动「立即重试」成功后按任务调度重算下一次运行，不再保留旧的排队时间。

## 验证

- 新增测试：环境变量解析/校验、定时任务注入、`bypassPermissions` 参数、设置持久化。
- 全量测试 **396 passed / 1 skipped**。
- `npm run typecheck` 通过。
- `npm run test:smoke` 通过，渲染进程无错误。