# 高风险三查记录（并发 · 事务一致性 · 权限隔离）

针对多智能体进程池调度中最易产生隐蔽故障的三类高风险边界，全部通过可复跑自动化脚本完成故障注入与正反例核验。

---

## 一、并发核查（单实例串行单飞、同轮多路扩容与防环拦截）

- **检查脚本**：`packages/agentd/test/unit/queue-test.mjs`、`prompt-queue-test.mjs`、`start-retry-test.mjs`、`mcp-server-test.mjs` 及 `packages/backend/test/api-test.mjs`
- **核查场景**：
  1. **同实例并发投递串行化与排队取消**：向同一执行者连续并发提交多条任务（`slow-1`、`second`、`cancel-me`、`third`），验证严格单飞执行、`ahead` 排队序号准确及中途取消等待项不污染前后任务。
  2. **跨端同轮并发扩容与嵌套防环**：通过 `agent_fanout` 同轮向同类型 CLI 并发派发多路任务时自动创建隔离兄弟席位（`auto-<cli>-2`），并在 `maxDepth` 超限或上游调用链自环（`A -> B -> A`）时立即拦截。
  3. **唯一键互斥与冷启动重试上限**：重复创建同名实例稳定返回 `400`；崩溃子进程最多重试 `3` 次后快速失败，不产生重试风暴。
- **复测命令与关键通过输出**：
  ```powershell
  npm --prefix packages/agentd run test:prompt-queue
  npm --prefix packages/agentd run test:queue
  npm --prefix packages/agentd run test:start
  npm --prefix packages/agentd run test:mcp
  ```
  ```text
    ✓ both finish in order & the second really started only after the first finished
    ✓ a waiting run can be cancelled & the cancelled prompt never reached the CLI
    ✓ and nothing is left in flight
    ✓ agent_fanout runs concurrent multi-CLI reviews in parallel and auto-allocates sibling seats
    ✓ cycle detection refuses self-delegation and upstream loop calls
  => ✓ QUEUED PROMPTS OK / ✓ START RETRY OK / ✓ MCP SERVER OK
  ```

---

## 二、事务与崩溃一致性核查（预写日志对账、原子写盘与停机保护）

- **检查脚本**：`packages/agentd/test/live/interrupted-test.mjs`、`packages/agentd/test/unit/pi-models-test.mjs`、`stop-guard-test.mjs`、`mcp-server-test.mjs`
- **核查场景**：
  1. **预写日志（Write-Ahead Journal）与崩溃幂等对账**：任务启动先写 `journal.jsonl` 的 `start` 帧，结束写 `end` 与 `receipts.jsonl`。注入守护进程中途强杀及半截截断 JSON 脏行，连续两次重启验证幂等对账。
  2. **多端配置原子落盘**：修改 `models.json`、项目配置及执行六端全局 MCP 挂载（`mcp:install`）时，均采用「先写临时文件 + 保留备份 + 原子 `renameSync`」，杜绝半截损坏配置。
  3. **在途任务停机保护**：存在活跃或排队任务时拒绝不安全停机/热重启，保护运行现场。
- **复测命令与关键通过输出**：
  ```powershell
  npm --prefix packages/agentd run test:interrupted
  npm --prefix packages/agentd run test:models-json
  npm --prefix packages/agentd run test:stop-guard
  ```
  ```text
    ✓ only tasks without an end are reported  (j1,j3)
    ✓ a half-written line is ignored
    ✓ the daemon records the lost task as an interrupted receipt  ([["lost-1","interrupted"]])
    ✓ a second restart does not record it again  (1)
  => ✓ INTERRUPTED TASKS OK / ✓ MODELS.JSON OK / ✓ STOP GUARD OK
  ```

---

## 三、权限隔离核查（跨项目零越权、防目录逃逸与拒绝留痕）

- **检查脚本**：`packages/agentd/test/unit/security-audit-test.mjs`（随 `npm run check:security` 常驻执行）
- **核查场景**：
  1. **跨项目执行者与工作目录隔离**：`projA` 调度器（`caller: "dispatcher", project: "projA"`）尝试调用 `projB~coder` 或传入 `cwd: "../outside-dir"` 逃逸项目根目录。
  2. **跨项目回执单侧过滤**：`projA` 与 `projB` 均有历史回执时，携带 `project: "projA"` 查询回执验证 0 跨项目泄漏。
  3. **管理接口黑名单与审计落盘**：受限角色调用 `provider.save`、`template.save`、`project.updateInstance`、`daemon.shutdown`、`audits` 等高危操作时 100% 拒绝并记入 `data/global/audit.jsonl`。
- **复测命令与关键通过输出**：
  ```powershell
  npm --prefix packages/agentd run test:security
  ```
  ```text
    ✓ SEC-01 non-local Host is refused with 403 across all 5 protected endpoints
    ✓ SEC-02 receipts query with project=projA returns only projA records (0 cross-project leak)
    ✓ SEC-02 cross-project executor access from projA dispatcher is refused
    ✓ SEC-03 & SEC-08 dispatcher is blocked from provider/template/project/shutdown/audits ops
    ✓ SEC-07 rejected unauthorized calls are recorded in audit.jsonl with actor, op and denied status
  => ✓ SECURITY & AUDIT OK
  ```
