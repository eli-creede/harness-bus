# 项目报告 · Harness Bus

- **项目**：Harness Bus——跨客户端编码代理互调总线与多场景协同编排系统
- **成员与分工**：
  - 架构、守护进程与跨端 MCP 总线（提交集中在 `packages/agentd/`、`packages/drivers/`、`ARCHITECTURE.md`；三查记录 `reports/risk-checks.md`）
  - 网关、实时看板、多场景预设与环境预检（提交集中在 `packages/backend/`、`packages/web/`、`packages/preflight/`；试用反馈记录 `reports/delivery-and-ops.md`）
  - 安全审计、门禁与容器化交付验证（提交集中在 `AGENTS.md`、`scripts/`、`Makefile`、`Dockerfile`、`docker-compose.yml`、`.github/workflows/ci.yml`；安全与压测记录 `reports/security-and-gates.md`、`reports/bench.md`）
  > 注：提交课堂派前可将上方括号前替换为组内成员真实姓名与组号。
- **仓库地址**：`git@github.com:leaveWhite9088/harness-bus.git`
- **演示视频下载地址**：`【汇报当天填入百度网盘或北大网盘链接】`
- **接入与使用的 Harness**：Google Antigravity、Claude Code、OpenAI Codex、DeepSeek Harness、Kimi Code、MiniMax Code、OpenCode、pi（覆盖 Gemini、Claude、GPT、DeepSeek、Kimi、GLM、MiniMax 等多模型协同）
- **支撑材料索引（同目录 `reports/`）**：
  - [code-review.md](code-review.md)：AI 代码三层审核标准、高风险四步拆解法与四份审核闭环记录
  - [risk-checks.md](risk-checks.md)：并发、事务崩溃一致性与权限隔离高风险三查记录
  - [security-and-gates.md](security-and-gates.md)：密钥/依赖安全基线与门禁「先红后绿」阻断放行证据
  - [bench.md](bench.md)：20 并发压测与项目级回执缓存优化前后对比报告
  - [delivery-and-ops.md](delivery-and-ops.md)：容器可复现启动、CI 流水线、观测告警与真实试用反馈闭环
- **更新日期**：2026-11-27

---

## 1. 一句话介绍

Harness Bus 将八款异构原生编码 CLI 统一收编至同一个本地常驻守护进程池，同时提供**跨客户端标准输入输出 MCP 互调总线**（任意客户端一键全局挂载后即可在任意目录一步委托或并发会审其他客户端）与**多场景可视化协同看板**（内置软件研发、多智能体竞技场、媒体工坊、评测基准进化四套预设及十八个角色模板，并支持接入 SpecLock Core 实施锁定规格与独立测试验收门禁）。

---

## 2. AI 写了什么

本组全部业务代码、跨端协议层、前端界面与工程文档均由 AI 在规格与规则约束下生成。代码与规约之外的 AI 工程治理与验证产出逐项列全如下：

- **规则与评审标准文件**：
  - 仓库根目录 `AGENTS.md`（含五包单向分层硬约束、第 3 节「七类代码核查清单」与第 4 节「十条历史踩坑强制禁令」）
  - `reports/code-review.md`（三层核查分工、高风险代码四步拆解法、七维度评审表、三分法准入规程及四份闭环审核记录）
- **自动化测试与安全反例套件**：
  - `packages/agentd/test/unit/`（**38 套**单元与契约测试，含 `layers-test.mjs` 静态分层门禁、`ops-test.mjs` 操作表一致性核验、`security-audit-test.mjs` 越权与注入反例、`mcp-server-test.mjs` 跨端总线/防套娃防环/六端挂载回归、`stuck-tool-test.mjs` 双向 JSON-RPC 审批碰撞回归、`nudge-test.mjs` 断连与死锁自愈、`queue-test.mjs` 并发队列）
  - `packages/agentd/test/live/`（隔离私有守护进程集成测试，含 `interrupted-test.mjs` 崩溃恢复对账）
  - `packages/backend/test/api-test.mjs`、`packages/drivers/test/drivers-test.mjs`、`packages/preflight/test/preflight-test.mjs`
- **高风险三查与安全门禁归档**：`reports/risk-checks.md`、`reports/security-and-gates.md`
- **压测脚本与性能报告**：`scripts/bench.mjs`（支持环境变量配置并发数与时长）与 `reports/bench.md`
- **验证命令、跨端一键挂载、容器与 CI 流水线编排**：
  - 门禁与挂载编排：`Makefile`（`make check`、`make check-security`、`make bench`）、`scripts/check-security.mjs`、`scripts/security-allowlist.json`、`packages/agentd/scripts/mcp-install.mjs`（`npm run mcp:install` 六端幂等挂载）
  - 容器与持续集成：`Dockerfile`、`docker-compose.yml`、`docker/nginx.conf`、`.github/workflows/ci.yml`（支撑与反馈记录见 `reports/delivery-and-ops.md`）
- **自述与架构手册**：`README.md`、`ARCHITECTURE.md`
- **七类代码核查问题与检查手段**（完整判据见 `AGENTS.md` 第 3 节）：

| 类 | 核查问题 | 检查手段 |
| --- | --- | --- |
| 接口入口 | 参数必填校验、本地 `Host`/`Origin` 拦截、项目作用域绑定、跨端嵌套深度与防环检查、响应脱敏是否完整 | 脚本 `packages/backend/test/api-test.mjs` + `security-audit-test.mjs` + `ops-test.mjs` + `mcp-server-test.mjs` |
| 业务逻辑 | 免建项委托、多路并发、排队取消、原地换型、会话切换与交接是否完整；包间单向依赖是否越界 | AI 自审对照 `ARCHITECTURE.md` + 脚本 `layers-test.mjs`、`mcp-server-test.mjs`、`presets-test.mjs`、`reports-test.mjs` |
| 数据库与持久化 | 预写日志（`journal.mjs`）崩溃对账、配置与六端挂载原子重命名写盘、实例唯一键与游标分页是否可靠 | 脚本 `data-layout-test.mjs`、`interrupted-test.mjs`、`pi-models-test.mjs` |
| 公共函数 | 进程树销毁、RPC 通信、模型目录思考格式推导、路径校验是否收敛至公共模块且未吞掉异常 | 脚本 `drivers-test.mjs`、`preflight-test.mjs`、`acp-small-parts-test.mjs` |
| 错误处理 | CLI 启动重试、上游流闪断退避续跑、僵尸会话锁重启自愈、双向审批防碰撞、工具卡死强停与在途停机保护是否闭环 | 脚本故障注入用例 `forced-stop-test.mjs`、`stuck-tool-test.mjs`、`nudge-test.mjs`、`start-retry-test.mjs`、`stop-guard-test.mjs` |
| 安全 | 跨项目越权、路径穿越、`!` 前缀命令注入、CSRF/XSS、明文密钥泄漏与依赖漏洞是否受控 | 脚本 `make check-security`（`scripts/check-security.mjs` + `security-audit-test.mjs`） |
| 性能 | 长对话裁剪、日志降噪模式、事件驱动等待（零轮询空等）、进程池上限与高频回执检索吞吐 P95 是否达标 | 脚本 `reply-test.mjs`、`compaction-test.mjs` + 压测脚本 `scripts/bench.mjs` |

---

## 3. 审核记录

完整四要素归档见 `reports/code-review.md` 第二部分：

| # | 用什么手段查 | 查了什么 | 怎么判的 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | 脚本门禁执行 `npm --prefix packages/agentd run test:queue` | `packages/agentd/test/unit/queue-test.mjs` 并发排队取消后的收尾状态断言与进程退出清理 | 取消排队任务并跑完后续任务后 `inflight === 0` 且等待队列为空，脚本退出码须为 `0` | 初跑为红：引用了重构前的旧私有字段抛出 `TypeError` 且同步 `process.exit` 触发句柄异常 → 对齐公开方法 `waitingJobs()` 并自然排空事件循环后转绿常驻 |
| 2 | AI 自审按 `AGENTS.md` 第 3 节「接口入口」与「安全」类审查 `daemon/ops/system.mjs`、`guard.mjs`、`receipts.mjs` | 多项目回执查询单侧过滤、回执调用来源字段及越权拒绝审计留痕 | 带 `project` 查询回执须 0 跨项目泄漏；被 `guard.mjs` 拦截的越权请求须单行 JSON 落盘可查 | 自审报出「`system.mjs` 漏透传 `project` 致跨项目回执混出」及「越权拦截无审计记录」→ 补齐单侧过滤、`caller` 字段与 `audit.jsonl` 落盘，新增 `security-audit-test.mjs` 常驻转绿 |
| 3 | AI 自审按 `AGENTS.md` 第 3 节「性能」类审查 `daemon/receipts.mjs` 并配合 `scripts/bench.mjs`（`VUS=20`）压测 | 1,200 条历史回执场景下 `GET /api/receipts` 并发检索延迟与事件循环阻塞情况 | 20 并发下回执检索 P95 应 `< 25 ms`、错误率 `0%`，且缓存失效不得产生脏读 | 压测暴露每次请求全文件同步读盘与 `JSON.parse` 致吞吐仅 `464.5 QPS`、P95 `61.34 ms` → 增加基于 `(size, mtimeMs)` 校验与写穿失效的项目级缓存，复测升至 `2,465.0 QPS`、P95 `15.71 ms` |
| 4 | 人工确认复核 `core/records/journal.mjs` 与 `daemon/startup.mjs` 的崩溃恢复语义 | 守护进程异常中断后，未闭合的在途编码任务应否后台自动重新投递执行 | 结合编码 CLI 可能已在工作区写出半截文件的副作用风险裁决恢复策略 | 确认「不静默自动重跑，仅单次对账记入 `interrupted` 回执并通知会话交由人/调度器决定」，同时将该结论补入 `AGENTS.md` 第 4 节第 7 条并由 `interrupted-test.mjs` 守卫 |

---

## 4. 高风险三查

完整复测命令与关键断言输出见 `reports/risk-checks.md`：

- **并发**（脚本复跑：`npm --prefix packages/agentd run test:queue`、`test:start` 与 `test:mcp`）：对同一执行者连续并发投递多条慢速与快速任务并在中途取消等待项，同时通过 `agent_fanout` 同轮并发派发多客户端任务并校验嵌套调用深度与防环拦截。结果：单实例严格串行单飞、同轮并发自动扩容兄弟席位、自环回调 100% 阻断、同名实例重复创建稳定返回 `400`，结束后 `inflight === 0`。
- **事务与崩溃一致性**（脚本复跑：`npm --prefix packages/agentd run test:interrupted` 与 `test:models-json`）：向 `journal.jsonl` 注入未闭合在途任务与半截损坏 JSON 行并模拟守护进程两次重启，同时校验项目配置、模型配置及六端全局 MCP 挂载的临时文件写入加原子 `rename` 机制。结果：半截脏行被安全忽略，未完成任务恰好生成 1 条 `interrupted` 回执与 1 次会话通知，二次重启绝不重复记账。
- **权限**（脚本复跑：`npm --prefix packages/agentd run test:security`）：以 `projA` 调度器身份尝试跨项目调用 `projB~coder`、传入 `../outside-dir` 逃逸项目根、调用 `provider.save` / `audits` 管理接口及按项目查询回执。结果：跨项目与越权调用 100% 在守护进程入口被拒并记入 `audit.jsonl`，`project=projA` 回执单侧过滤实现 0 跨项目泄漏。

---

## 5. 门禁与演示

- **验证命令（本地与 CI 完全同源）**：
  - 安全门禁：`npm run check:security`（等价于 `make check-security`：全量历史/产物/日志密钥扫描 0 命中、未登记高危依赖 0 条、越权与注入反例全绿，退出码 `0`）
  - 质量总门禁：`npm run check`（等价于 `make check`：安全门禁 + `drivers` + `preflight` + `agentd` 全部 **38 套**单元与分层契约套件全绿，退出码 `0`）
  - 跨端挂载状态核验：`npm run mcp:status`（展示本机六款编码客户端全局 `harness-bus` MCP 挂载状态）
  - 容器一键启动与流水线：`docker compose up -d --wait`（三服务健康探针就绪链与 GitHub Actions `gitSha` 反查见 `reports/delivery-and-ops.md`）
- **门禁先红后绿证据**：安全门禁拦截未登记依赖（退出码 `1` → `0`）与功能总门禁拦截流式分片回归（`pieces-test.mjs` 退出码 `1` → `0`）的完整终端输出均归档于 `reports/security-and-gates.md`。
- **3 分钟演示录屏顺序**：① 开场展示 `README.md` 架构图说明跨端互调总线与多场景协同定位（15s）→ ② 终端实跑 `npm run check:security`、`npm run check`、`npm run mcp:status`、`npm --prefix packages/agentd run test:interrupted` 与 `npm run bench` 展示全绿门禁与压测输出（75s）→ ③ 在客户端经 `harness-bus` 发起跨 CLI 一步委托/并发会审，并在 Web 看板展示四套预设、原地换型与 `/api/metrics` 观测告警视图（90s）。

---

## 6. 复盘

- **代价最大的一次性能返工**：历史回执查询 `GET /api/receipts` 与运行态流式轮询最初采用「每次请求全量同步读取磁盘 `receipts.jsonl` 逐行 `JSON.parse`、每次 `tail` 轮询携带完整累积文本」的直白实现；单人短会话自测正常，但在预置 1,200 条回执、20 并发压测下，`GET /api/receipts` 阻塞守护进程事件循环，吞吐跌至 `464.5 QPS`、P95 升至 `61.34 ms`。返工将运行中 `tail` 改为仅返回未落盘增量 `pendingText`，并为 `readReceipts` 引入基于文件 `(size, mtimeMs)` 校验与 `appendReceipt` 写穿失效的项目级内存缓存；用同一脚本 `scripts/bench.mjs`（`VUS=20`）复测，回执检索吞吐提升至 `2,465.0 QPS`（提升 5.31 倍），P95 降至 `15.71 ms`（下降 74.4%，详据 `reports/bench.md`）。
- **最隐蔽的一次协议层缺陷排查**：在多轮跨客户端真实评测中，`dsh` 执行器的前四次沙盒提权审批均在 1 秒内自动放行，唯独第五次提权永久挂死。溯源运行转录与 `transport.mjs` 发现，双向 JSON-RPC 通道中客户端与子进程各自独立递增请求 `id`，原接收分支未先判断 `!msg.method` 即查询 `pending` 挂起表——当子进程递增发出的 `session/request_permission` 编号恰好追平当前在途 `session/prompt` 编号时，入站审批请求被误判为 `session/prompt` 空响应吞掉。修复后改为严格按 `method` 优先分流入站请求并为无头 `dsh` 默认启用免审批全权限模式，同时将规则与复现单测固化进 `AGENTS.md` 第 4 节第 8、10 条及 `stuck-tool-test.mjs`（详据 `reports/delivery-and-ops.md` 第四部分）。
