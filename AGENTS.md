# AGENTS.md — Harness Bus 工程红线

仓库级编码代理规则（完整架构见 `ARCHITECTURE.md`，评审核查表见 `reports/code-review.md`）。

## 1. 模块分层红线（由 `layers-test.mjs` / `ops-test.mjs` 静态守卫）

- **`packages/drivers`**：八款 CLI 一工具一文件，仅经 `index.mjs` 导出；零内部依赖。池与守护进程只查驱动 `capabilities` 与钩子，严禁硬编码 CLI 名称判断。
- **`packages/agentd/core`**：分 `base`、`records`、`prompts`、`pi`、`pool`、`specs`、`dispatcher`、`projects` 八组，组外只能导入各组 `index.mjs`，严禁反向依赖 `daemon/`、`client/`、`mcp/`、`extension/`、`pi-adapter/`。
- **`packages/agentd/daemon`**：`ops/` 下各文件互不导入，外部严禁直接导入 `daemon/`；业务规则统一收敛在 `agentd`。
- **`packages/agentd/mcp`**：零第三方运行时依赖，仅通过 `client/index.mjs` 与守护进程通信并复用 `core/records/index.mjs` 裁剪输出。
- **`packages/preflight` / `backend` / `web`**：`preflight` 无 `--yes` 只读探测；`backend` 只做路由、安全校验与 SSE 转发，不写调度逻辑；`web` 仅走 `/api`，禁原始 HTML 注入汇点。

## 2. 编码、测试与提交纪律

- **原生优先 + Code is Spec**：后端与 MCP 用原生 ESM（`.mjs`），前端与扩展用 TypeScript；非必要不加第三方运行时依赖。源码仅留极少量不可推断的核心不变量单行注释，严禁文件头长说明、分节横幅与复述代码注释。
- **测试隔离与门禁**：测试必须走隔离目录（`AGENTD_DATA_DIR` / `run-isolated.mjs`），严禁污染共享 `data/` 或宿主配置。`packages/agentd/test/unit/` 新增单测以 `-test.mjs` 结尾（由 `scripts/run-unit.mjs` 自动全量执行）。
- **提交前必跑**：`npm run check`（安全扫描 + 驱动/预检 + 全部核心单测）；改动前端或网关时额外跑 `npm run typecheck -w @harness-bus/web` 与 `npm test -w @harness-bus/backend`。提交采用 Conventional Commits。

## 3. 十条历史踩坑铁律

1. **禁吞会话切换错误**：`session/resume` 必带 `cwd`；底层 CLI 报错（非内存 `live` 会话）立即中断上抛，严禁复用旧会话指针。
2. **禁改写模型标识**：各 CLI 模型值原样透传，分组选项仅由 `describeModels()` 递归拍平。
3. **禁路径越出项目根**：创建实例或指定目录必经 `projects.resolveInside()`（含真实符号链接校验），拒绝对外逃逸。
4. **禁调度器越权**：`caller: "dispatcher"` 必经 `daemon/guard.mjs` 过滤并落盘 `audit.jsonl`，严禁改供应商密钥、改目录或关停守护进程。
5. **禁回显明文凭证**：API Key 与 MCP 密钥只写不读（查询只返 `keyHint`，单测假密钥用 `sk-test-` 前缀），拒绝 `!` 开头密钥防命令注入。
6. **子进程整树回收**：停止/强杀 CLI 统一调用 `core/base` 的 `killTree`，防 Windows / POSIX 孤儿进程。
7. **崩溃任务禁静默重跑**：`journal.mjs` 启动对账未闭合任务只记 `interrupted` 回执并提示会话，绝不后台自动重投。
8. **双向 JSON-RPC 方法优先分流**：`transport.mjs` 中凡含 `method` 的入站帧必须先走入站请求/通知路由，不含 `method` 才匹配 `pending`，防双向编号碰撞。
9. **跨端调用防套娃与成环**：受管子进程必注 `HARNESS_BUS_MANAGED_AGENT`；默认 `maxDepth=1` 返回空工具表，多跳时 `daemon/ops/run.mjs` 强制校验深度与祖先环。
10. **供应商兼容与无头沙盒对齐**：按模型族保留/推导思考格式（如 `zai`/`deepseek`），禁硬编码关闭思考；无头驱动对齐完全访问并避开沙盒/审批阻塞（`dsh` 设 `DSH_PERMISSION_MODE=danger-full-access`，`codex` 设 `INITIAL_AGENT_MODE=agent-full-access`、关闭沙盒与自动审批并双通道透传 `PLAYWRIGHT_BROWSERS_PATH`，切模型/供应商须保留该基线）。
