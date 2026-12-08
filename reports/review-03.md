# 审核记录 03 · 安全自审与三道外围总闸门加固

- **评审时间与对应 PR**：PR #8（`f034386`）、PR #14（`ccaa519`）、PR #29（`a40eda3`）、PR #30（`d715f72`）
- **评审角色**：AI 自审（对照安全红线 SEC-01～SEC-08）+ 自动化安全门禁脚本 `scripts/check-security.mjs`

## 四要件记录

- **用什么手段查**：AI 对照 `AGENTS.md` 铁律第 3、4、5、9、10 条对 `packages/agentd/daemon/guard.mjs`、`packages/backend/src/server.mjs`、`packages/agentd/core/threads/paths.mjs` 与 `packages/agentd/core/providers/` 逐层自审，并由 `npm run check:security` 与 `packages/agentd/test/unit/security-audit-test.mjs`（32 项反例断言）自动化复验。
- **查了什么**：
  1. 本地 Web 网关是否拦截非本地 `Host`、跨站 `Sec-Fetch-Site`、非 JSON 写请求与缺失 `X-Harness-Bus: 1` 请求头；
  2. 受管子代理跨工作区访问回执/线程/任务/渠道占用、无令牌伪造身份、借 `reset: true` 绕过 `thread.new` 禁用、在空闲回收后滞留派活与自提 `maxDepth=99`；
  3. `../outside-dir` 与悬空符号链接/Windows 联接点逃逸工作区根目录；
  4. 第三方渠道是否严守进程级隔离（`scope: 'process'`）、复用已存密钥时跨源端点拦截（防密钥外带至伪造地址）、拒绝 `!` 前缀命令注入，以及全历史/源码/前端产物/运行日志零明文密钥。
- **怎么判的**：
  1. 所有未授权、跨工作区、越界符号链接与跨源复用密钥请求必须被代码层默认拒绝（`403` 或拒绝错误），跨工作区泄漏为 `0`，且越权拒绝 100% 单行 JSON 落盘 `audit.jsonl`；
  2. 密钥扫描命中数为 `0`，前端源码原始 HTML 注入汇点数为 `0`。
- **结果**：
  - 将受管子代理防护升级为一次性随机令牌哈希鉴权（`HARNESS_BUS_MANAGED_TOKEN`）+ 19 项 fail-closed 白名单（`MANAGED_AGENT_ALLOWED`）+ 工作区锁定；
  - 封堵复用已存 API Key 切换不同 Origin 端点的密钥外带风险与悬空符号链接逃逸风险；
  - 全部 32 项反例固化为常驻安全门禁，2026-12-08 提交 `4780a73` 实跑 `CHECK-SECURITY PASSED (退出码 0)`。

## 可复跑命令

```bash
npm run check:security
```
