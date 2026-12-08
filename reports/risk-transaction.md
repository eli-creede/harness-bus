# 高风险三查 · 事务与崩溃一致性（预写日志对账、原子写盘与停机保护）

- **核验日期与提交**：2026-12-08 · 提交 `4780a73`

## 四要件记录

- **用什么手段查**：自动化故障注入与持久化单测脚本（`interrupted-recovery-test.mjs`、`atomic-fs-test.mjs`、`stop-guard-test.mjs`、`data-layout-test.mjs`、`hardening-p0-test.mjs`），挂接在 `npm run check`（`make check`）常驻执行。
- **查了什么**：
  1. 预写日志崩溃对账：任务启动写入 `journal.jsonl` 的 `start` 帧、结束写入 `end` 帧与 `receipts.jsonl`；强杀守护进程并注入半截损坏 JSON 行后，核查重启对账是否仅标记未闭合任务、绝不静默重投且二次重启幂等；
  2. 全仓原子落盘：工作线清单 `threads.json`、渠道配置、用户角色与 12 端技能文件是否经 PID+序号临时文件加原子 `renameSync` 写盘，写入失败是否自动清理残留临时文件；
  3. 停机与忙碌保护：存在活跃或排队任务时，拒绝不安全停机、改配、重置上下文与删除占用渠道；停机时严格按「置排空态 → 清队停池 → 关监听 → 删端点」顺序收尾。
- **怎么判的**：
  1. 强杀重启仅产出 `1` 条 `interrupted` 回执并截断 `journal.jsonl`，连续重启两次记录数仍为 `1`，半截损坏行被容错忽略；
  2. 连续原子覆写后保留最新值且目录内临时文件数为 `0`，失败重命名抛出异常并清理临时文件；
  3. 忙碌/排队态发起改配、重置或删渠道均被拒绝，移除最后一个活跃线程前先完整停机使预写日志正常闭合（零幽灵中断回执）。
- **结果**：全部场景通过（全绿）。

## 可原样复跑命令与实测输出

```bash
node packages/agentd/test/unit/interrupted-recovery-test.mjs
node packages/agentd/test/unit/atomic-fs-test.mjs
node packages/agentd/test/unit/stop-guard-test.mjs
node packages/agentd/test/unit/data-layout-test.mjs
node packages/agentd/test/unit/hardening-p0-test.mjs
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

=== atomic fs ===
  ✓ atomicWriteJson creates parent dirs and writes formatted JSON
  ✓ repeated atomic overwrites keep latest value and leave zero temp files
  ✓ atomicWriteFile supports mode option and preserves text content
  ✓ failed atomic rename throws and cleans up its temp file
=> ✓ ATOMIC FS OK

=== batch-1 runtime hardening ===
  ✓ R-4: lifecycle shutdown drains, stops pool with clearQueue+dispose BEFORE closing server and removing endpoint file
=> ✓ BATCH-1 RUNTIME HARDENING OK
```
