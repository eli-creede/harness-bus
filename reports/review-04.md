# 审核记录 04 · 人工确认：崩溃任务恢复策略取舍与规则固化

- **评审时间**：核心恢复模块定型阶段（当前复验提交：`4780a73`）
- **评审角色**：人工确认（针对机器无法自行裁定的风险取舍）

## 四要件记录

- **用什么手段查**：人工复核 AI 设计的守护进程重启恢复机制（`packages/agentd/core/records/journal.mjs` 与 `recovery.mjs`），结合编码代理执行真实文件修改与终端命令的业务风险做架构取舍。
- **查了什么**：当常驻守护进程异常崩溃或被强杀重启时，预写日志 `journal.jsonl` 中存在已记 `start` 但未记 `end` 的未闭合编码任务，系统应当「后台自动重投执行」还是「仅记录中断并通知调用方」。
- **怎么判的**：依据编码代理任务的业务语义——不同于只读查询或幂等评分，编码 CLI 的执行带有真实写盘、删改文件与运行脚本等不可逆副作用；若崩溃前子进程已修改一半代码，重启后后台静默重投可能二次覆盖工作区或触发不可控副作用。因此判定必须采用「安全失败、绝不静默重跑」策略。
- **结果**：
  1. 人工拍板确定最终策略：重启对账只将未闭合任务幂等记为 `interrupted` 回执、向对应工作线写入中断提示并通知调用方，绝不自动重投；
  2. 为防止后续 AI 生成代码再次漂移回自动重跑，立即将结论固化为两处长期资产：
     - **规则文件**：写入仓库根目录 `AGENTS.md` 第 3 节铁律第 7 条（「崩溃任务禁静默重跑」）；
     - **常驻回归用例**：写入 `packages/agentd/test/unit/interrupted-recovery-test.mjs`（6 项断言，随 `npm run check` 每次提交自动执行）。

## 可复跑命令与实测输出

```bash
node packages/agentd/test/unit/interrupted-recovery-test.mjs
```

```text
=== interrupted recovery (iron rule #7) ===
  ✓ records an interrupted receipt without auto-retrying the crashed task
  ✓ appends an explicit interrupted notice into the thread transcript
  ✓ persists interrupted state to disk and exposes it via interruptedOf / withInterrupted
  ✓ truncates journal.jsonl after persisting interrupted receipts
  ✓ repeated recordInterruptedJobs() on subsequent boot is idempotent
  ✓ clearInterrupted removes the persisted interrupted marker cleanly

=> ✓ INTERRUPTED RECOVERY OK
```
