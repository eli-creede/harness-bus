# 高风险三查 · 并发（单实例串行单飞、并发建线锁与防环拦截）

- **核验日期与提交**：2026-12-08 · 提交 `4780a73`

## 四要件记录

- **用什么手段查**：自动化单元与集成测试脚本（`queue-test.mjs`、`prompt-queue-test.mjs`、`start-retry-test.mjs`、`threads-test.mjs`、`runtime-hardening-test.mjs`），挂接在 `npm run check`（`make check`）常驻执行。
- **查了什么**：
  1. 同一工作线并发投递多条任务时的串行单飞顺序，以及中途取消排队任务后状态清理；
  2. 多路并发调用 `thread.resolve` 与 `fanout` 同轮并行扇出多个 CLI 时，守护进程级串行锁 `withResolveLock` 是否防止同目录重复创建工作区或线程键冲突；
  3. 多代理跨端嵌套深度（默认 `maxDepth=1`）与调用链自环（`A -> B -> A`）是否在建线落盘前拦截且不留孤儿线程；
  4. 并发拉起第二个守护进程命中端口/管道占用时是否安全退出且不触碰活跃守护进程磁盘账本（Gate 3b）；
  5. 子进程冷启动失败最多重试 3 次，防并发重试风暴。
- **怎么判的**：
  1. 第二条任务必须在第一条完成后才开始执行，取消排队项永不触达底层 CLI，排空后 `inflight === 0`；
  2. 并发建线共享唯一工作区，临时线程互不抢占；
  3. 超深度/自环派活被拒绝后工作线列表新增 `0` 条孤儿线；
  4. 并发败出守护进程退出码 `0` 且 `journal.jsonl`、`interrupted.json` 与活跃端点文件字节不变。
- **结果**：全部场景通过（全绿），已常驻 CI 与本地总门禁。

## 可原样复跑命令与实测输出

```bash
node packages/agentd/test/unit/queue-test.mjs
node packages/agentd/test/unit/prompt-queue-test.mjs
node packages/agentd/test/unit/start-retry-test.mjs
node packages/agentd/test/unit/threads-test.mjs
node packages/agentd/test/unit/runtime-hardening-test.mjs
```

```text
=== queued prompts ===
  ✓ a waiting run can be cancelled
  ✓ the waiting list shows the others, not the cancelled one
  ✓ cancelling one that is already over does nothing
=> ✓ QUEUED PROMPTS OK

=== prompt queue ===
=> ✓ PROMPT QUEUE OK

=== start retry ===
=> ✓ START RETRY OK

=== runtime hardening & coverage ===
  ✓ Gate 3b: concurrent second agentd hitting EADDRINUSE exits 0 without touching journal.jsonl, interrupted.json, or live endpoint file
=> ✓ RUNTIME HARDENING OK

=> ✓ THREADS TESTS OK
```
