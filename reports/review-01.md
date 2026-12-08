# 审核记录 01 · 并发队列收尾与核心分层/契约门禁

- **评审时间与演进提交**：2026-10 至 2026-12（当前核验提交：`4780a73`）
- **评审角色**：脚本门禁自动发现 + 开发者复核

## 四要件记录

- **用什么手段查**：自动化单元与静态契约门禁脚本 `npm run check`（重点执行 `packages/agentd/test/unit/queue-test.mjs`、`layers-test.mjs`、`ops-test.mjs`、`boot-purity-test.mjs`）。
- **查了什么**：
  1. 同一工作线并发排队、取消排队项后的收尾状态及 Windows 子进程退出句柄清理；
  2. 全仓模块单向依赖边界（`core/base -> records/prompts/pi/env -> providers -> pool -> threads`）、`cli/` 零 `core/` 导入、`daemon/` 零业务磁盘读写与全图零静态循环；
  3. 守护进程 39 项操作表、后端 30 条 `/api` 路由与前端 26 处调用的双向契约一致性；
  4. 导入期零隐式读盘/填池副作用（`boot-purity-test.mjs`）。
- **怎么判的**：
  1. 取消并排空后必须满足 `inflight === 0` 且等待队列为空，子进程树完全退出；
  2. 静态越界依赖数与静态循环数均为 `0`；
  3. 守护操作、后端路由与前端调用双向扫描无孤立项或未注册项。
- **结果**：
  - 早期重构阶段 `queue-test.mjs` 暴露旧私有字段引用与 Windows 同步退出句柄异常（提交 `46bd906` 修复），随后将分层守卫、全链路操作表双向扫描与启动纯度检查固化为 `npm run check` 首位必跑项。
  - 2026-12-08 在提交 `4780a73` 复跑全部通过（退出码 `0`）。

## 可复跑命令与实测输出

```bash
node packages/agentd/test/unit/layers-test.mjs
node packages/agentd/test/unit/ops-test.mjs
node packages/agentd/test/unit/boot-purity-test.mjs
node packages/agentd/test/unit/queue-test.mjs
```

```text
=== layers ===
=> ✓ LAYERS OK
=== operation table & full-chain contracts ===
=> ✓ OPERATION TABLE OK
=== boot purity ===
=> ✓ BOOT PURITY OK
=== queued prompts ===
  ✓ a waiting run can be cancelled
  ✓ the waiting list shows the others, not the cancelled one
  ✓ cancelling one that is already over does nothing
=> ✓ QUEUED PROMPTS OK
```
