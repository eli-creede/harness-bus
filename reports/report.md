# 项目报告 · Harness Bus

- **项目**：Harness Bus——跨客户端编码代理互调总线与多场景协同编排系统
- **成员与分工**：
  - 架构、守护进程与跨端 MCP 总线（提交集中在 `packages/agentd/`、`packages/drivers/`、`ARCHITECTURE.md`）
  - 网关、实时看板、多场景预设与环境预检（提交集中在 `packages/backend/`、`packages/web/`、`packages/preflight/`）
  - 安全审计、门禁与容器化交付验证（提交集中在 `AGENTS.md`、`scripts/`、`Makefile`、`Dockerfile`、`docker-compose.yml`、`.github/workflows/ci.yml`）
  > 注：提交前可将上方括号前替换为组内成员真实姓名与组号。
- **仓库地址**：`https://github.com/leaveWhite9088/harness-bus.git`
- **演示视频下载地址**：`【汇报当天填入网盘链接】`
- **接入与使用的 Harness**：Google Antigravity、Claude Code、OpenAI Codex、DeepSeek Harness、Kimi Code、MiniMax Code、OpenCode、pi（覆盖 Gemini、Claude、GPT、DeepSeek、Kimi、GLM、MiniMax 等多模型协同）
- **更新日期**：2026-12-03

> 本文档为全仓唯一质量、评审、安全与交付总报告，已完整合并原 `code-review.md`、`risk-checks.md`、`security-and-gates.md`、`delivery-and-ops.md` 全部内容并同步至最新架构与门禁状态。

---

## 1. 一句话介绍

Harness Bus 将八款异构原生编码 CLI 统一收编至同一个本地常驻守护进程池，同时提供**跨客户端标准输入输出 MCP 互调总线**（任意客户端一键全局挂载后即可在任意目录一步委托或并发会审其他客户端）与**多场景可视化协同看板**（内置软件研发、多智能体竞技场、媒体工坊、评测基准进化四套预设及十八个只读内置角色模板，并支持接入 SpecLock Core 实施锁定规格与独立测试验收门禁）。

---

## 2. AI 写了什么与工程治理体系

本组全部业务代码、跨端协议层、前端界面与工程文档均由 AI 在规格与规则约束下生成。除业务代码外，工程治理与验证产出完整清单如下：

- **规则与架构手册**：
  - 根目录 [AGENTS.md](../AGENTS.md)（五层十组严格单向分层、全仓子目录单入口 + 零静态循环、单一写入者、零导入期副作用、代码即唯一真相、十条历史踩坑铁律）
  - 根目录 [ARCHITECTURE.md](../ARCHITECTURE.md) 与 [README.md](../README.md)
- **自动化测试与安全反例套件**：
  - `packages/agentd/test/unit/`（**42 套**自动发现单元与契约测试，由 `scripts/run-unit.mjs` 全量执行）：含 `layers-test.mjs`（五层十组单向白名单、全仓子目录单入口、`mcp/`+`extension/` 零 `core/`、`daemon/` 零业务 `fs`、全图 DFS 零静态循环）、`ops-test.mjs`（82 项守护进程操作表 + 前端 ↔ 后端 ↔ 守护进程全自动零手工契约扫描）、`boot-purity-test.mjs`（导入期零读盘/零填池/零钩子与显式 `boot()` 守卫）、`security-audit-test.mjs`（越权与注入反例）、`mcp-server-test.mjs`（跨端总线/并发席位锁/防套娃防环/六端挂载回归）、`audit-fixes-test.mjs`（独立评审缺陷回归、模板隔离与符号链接逃逸防线）、`atomic-fs-test.mjs`、`stuck-tool-test.mjs`、`nudge-test.mjs`、`queue-test.mjs`
  - `packages/agentd/test/live/`（隔离私有守护进程集成测试，含 `interrupted-test.mjs` 崩溃恢复对账）
  - `packages/backend/test/api-test.mjs`、`packages/drivers/test/drivers-test.mjs`、`packages/preflight/test/preflight-test.mjs`
- **压测、门禁、跨端挂载与容器编排**：
  - `scripts/bench.mjs`、`scripts/check-security.mjs`、`scripts/security-allowlist.json`、`Makefile`（`make check`、`make check-security`、`make bench`）
  - `packages/agentd/scripts/mcp-install.mjs`（`npm run mcp:install` 六端幂等挂载）、`packages/agentd/scripts/run-isolated.mjs`（跨平台隔离测试运行器）
  - `Dockerfile`、`.dockerignore`、`docker-compose.yml`、`docker/nginx.conf`、`.github/workflows/ci.yml`

---

## 3. AI 生成代码审核标准与闭环记录

### 3.1 七类核查问题与自动化判据

| 核查类 | 具体核查问题 | 检查手段 | 可观测判据 |
| --- | --- | --- | --- |
| **1. 接口入口** | 参数必填项与类型是否校验？是否拦截非本地 `Host` 与跨站 `Origin`？调用方身份（`caller: "dispatcher"` / `callerAgent`）是否走默认拒绝白名单、作用域与嵌套深度检查？返回体是否剔除敏感字段？ | `packages/backend/test/api-test.mjs`、`ops-test.mjs`、`security-audit-test.mjs`、`mcp-server-test.mjs` | 缺必填参数返回 `400`；未知路由 `404`；非本地 `Host` / 跨站写请求 `403`；前后端路由与操作表 100% 对齐；越权、超深度与自环委托一律拒绝 |
| **2. 业务逻辑** | 免建项委托、多路并发、排队取消、原地换型、会话切换与交接、护前缀缓存隐式名单注入是否完整？五层十组及池内三级单向依赖是否越界？ | 对照 `ARCHITECTURE.md` + `layers-test.mjs`、`boot-purity-test.mjs`、`mcp-server-test.mjs`、`presets-test.mjs`、`router-test.mjs` | `layers-test.mjs` 越界与静态循环均为 `0`；导入期零隐式读盘/填池；状态流转各分支全绿 |
| **3. 数据与持久化** | 落盘是否统一复用 `core/base/fs.mjs` 原子写盘或预写日志（`journal.mjs`）对账？并发抢占是否有全局锁与预占保护？`daemon/` 是否零业务磁盘读写、模板修改是否隔离于 `~/.harness-bus/global/templates/`？ | `atomic-fs-test.mjs`、`data-layout-test.mjs`、`audit-fixes-test.mjs`、`mcp-server-test.mjs`、`interrupted-test.mjs`、`transcript-test.mjs` | 同名实例返回 `400`；多端并发不抢占；原子落盘零残余临时文件；用户模板不污染源码树；崩溃重启准确记入 `interrupted` |
| **4. 公共函数** | 进程树销毁（`killTree`）、共享客户端工具箱（`client/`）、跨平台二进制探测（`drivers/bin.mjs`）、跨平台 IPC 管道/套接字与模型目录推导是否收敛至公共模块且未吞掉异常？ | `packages/agentd/test/unit/`、`drivers-test.mjs`、`preflight-test.mjs` | 公共逻辑零重复拷贝；`mcp/` 与 `extension/` 仅经 `client/index.mjs` 通信；边界值与空输入单测全绿 |
| **5. 错误处理** | CLI 启动重试、上游流闪断退避续跑、僵尸会话锁重启自愈、双向审批防碰撞、工具卡死强停、失效 Unix 套接字清理与在途停机保护是否闭环？ | `forced-stop-test.mjs`、`stuck-tool-test.mjs`、`nudge-test.mjs`、`start-retry-test.mjs`、`stop-guard-test.mjs` | 闪断/僵尸锁按上限退避或重启重挂；卡死触发强停与整树回收；有在途任务拒绝不安全重启 |
| **6. 安全** | 是否防范跨项目越权、符号链接建目录逃逸与 `!` 前缀 API Key 命令注入？凭证落盘与返回是否脱敏？漏洞与明文密钥是否清零？ | `npm run check:security`（`check-security.mjs` + `security-audit-test.mjs` + `mcp-test.mjs`） | 未登记高危漏洞 `0` 条；历史/产物/日志明文密钥 `0` 命中；接口仅返回掩码 `keyHint` |
| **7. 性能** | 长对话与超长回复是否支持游标分页与服务端统一 3000 字头尾裁剪（`core/records/reply.mjs`）？日志与巡检是否过滤思考噪声？进程池是否有上限、启动锁与回执缓存？ | `reply-test.mjs`、`compaction-test.mjs`、`stream-test.mjs`、`scripts/bench.mjs` | 严格受 `maxProcesses()` 限制，同类型启动互斥；20 并发回执检索 P95 `< 25 ms` |

### 3.2 三层核查分工、高风险四步拆解法与准入规程

遵循「机器能判的交给机器，人工只聚焦机器给不出判据的语义与取舍」原则：

| 层级 | 执行主体 | 负责范围 | 交付产物 |
| --- | --- | --- | --- |
| **1. AI 自审** | Harness 按 `AGENTS.md` 执行 | 对照七类核查清单与分层约束逐段审查，指出潜在并发、越权、失败出口与分层越界问题并附源码依据 | 审核闭环记录；共性缺陷反哺写入 `AGENTS.md` |
| **2. 脚本门禁** | 自动化检查命令与 CI | 分层依赖与零循环校验、全链路契约扫描、纯净导入校验、单元与隔离守护进程回归、安全反例、密钥与漏洞扫描、并发压测 | 检查命令退出码（非 `0` 直接阻断合入） |
| **3. 人工确认** | 评审人 | 仅裁决机器无法自动判定的事项：业务意图合理性、跨包契约变更影响、故障恢复策略取舍 | 确认结论转化为常驻自动化用例或 `AGENTS.md` 铁律 |

审核涉及状态变更、进程控制、文件落盘与权限边界的高风险代码时，统一按四步拆解：**① 它想保证什么**（明确不变量）→ **② 它实际靠什么保证**（审视底层机制）→ **③ 什么情况下会失效**（推演并发、强杀、闪断、编号重合、路径逃逸）→ **④ 挡得住的改法**（替换为底层硬约束并补齐常驻反例测试）。

每次合入按七维度（需求与规格覆盖、架构与契约一致性、失败路径覆盖、性能与资源边界、重复代码控制、安全与隐私合规、高风险核查）给出三分法裁决：**可用**（全绿准入 `main`）、**待修改**（定位修复并补测重审）、**风险无效**（存在越权、注入、密钥泄漏或并发错乱直接打回重写）。

### 3.3 闭环代码审核记录（五份实证）

| # | 用什么手段查 | 查了什么 | 怎么判的 | 发现与闭环结果 |
| --- | --- | --- | --- | --- |
| **01** | 脚本门禁执行 `npm --prefix packages/agentd run test:queue` | `queue-test.mjs` 并发排队取消后的收尾状态断言与进程退出清理 | 取消排队任务并跑完后续队列后 `inflight === 0` 且等待队列为空，退出码须为 `0` 且无句柄异常 | 初跑为红：引用了旧私有字段 `queuedJobs` 抛 `TypeError` 且同步 `process.exit` 偶发句柄异常 → 对齐公开方法 `waitingJobs()` 并改用 `process.exitCode` 自然排空后 26 项断言全绿常驻 |
| **02** | AI 自审按「接口入口」与「安全」类审查 `daemon/ops/system.mjs`、`guard.mjs`、回执存储 | 多项目回执查询单侧过滤、回执调用来源字段及越权拒绝审计留痕 | 带 `project` 查询回执须 0 跨项目泄漏；被 `guard.mjs` 拦截的越权请求须单行 JSON 落盘且审计查询对 `dispatcher` 不可见 | 自审发现漏透传 `project` 参数及越权无审计落盘 → 补齐单侧过滤、`caller` 字段、`audit.jsonl` 落盘，并将 `guard.mjs` 进一步升级为默认拒绝的 `DISPATCHER_ALLOWED` 白名单，由 `security-audit-test.mjs` 常驻转绿 |
| **03** | AI 自审与 `scripts/bench.mjs`（`VUS=20`）定量压测 | 1,200 条历史回执场景下 `GET /api/receipts` 并发检索延迟与事件循环阻塞 | 20 并发下回执检索 P95 `< 25 ms`、错误率 `0%`，缓存失效零脏读 | 压测暴露原同步读盘与全量 `JSON.parse` 吞吐仅 `464.5 QPS`、P95 `61.34 ms` → 在 `core/records/receipts.mjs` 引入 `(size, mtimeMs)` 校验与写穿失效的项目级缓存，复测升至 `2,465.0 QPS`（+430.7%）、P95 `15.71 ms`（-74.4%） |
| **04** | 人工确认复核 `core/records/journal.mjs` 与崩溃恢复逻辑（现归位 `core/records/recovery.mjs`） | 守护进程异常中断后，未闭合在途编码任务应否后台自动重投执行 | 结合编码 CLI 可能已在工作区写出半截代码的副作用风险裁决恢复策略 | 确认「严禁静默自动重跑，仅启动单次对账写入 `interrupted` 回执 + 向会话写入一次中断提示，交由人或调度器核实工作区后决定」，固化为 `AGENTS.md` 铁律第 7 条并由 `interrupted-test.mjs` 守卫 |
| **05** | 独立只读架构审查子代理（前后两轮）+ 全仓静态与单测复验 | 拆包、五层十组边界、导入期副作用、跨平台可移植性、模板写盘与资源回收 | 零静态循环、全仓子目录单入口、`daemon/` 零业务写盘、`mcp/`+`extension/` 零 `core/` 导入、导入期零配置读盘、跨三平台 IPC 与测试隔离 | 连续完成四批架构重构与三项 P1 收尾：拆出 `core/env/` 与 `core/providers/`、重排 `core/pool/` 三级单向并注入配额/锁、下沉全部记录存储与 3000 字截断至 `core/records/`、名单改为隐式本轮消息护前缀缓存、建设五文件 `client/` 工具箱并拍平 `extension/`、收口 `~/.harness-bus` 与用户模板覆盖层、补齐跨平台 Unix 套接字清理与 `boot-purity-test.mjs` / 全链路 `ops-test.mjs`；最终复审综合稳居 **7.8+ / 10**（分层 `8.3`、模块化 `8.1`），42/42 单测与云端 Linux CI 全绿 |

---

## 4. 高风险三查（并发 · 事务崩溃一致性 · 权限隔离）

### 4.1 并发核查（单实例串行单飞、多端并发抢席位与防环拦截）
- **检查脚本**：`queue-test.mjs`、`prompt-queue-test.mjs`、`start-retry-test.mjs`、`mcp-server-test.mjs`、`packages/backend/test/api-test.mjs`
- **核查场景**：
  1. 同实例并发投递串行化与中途取消排队项，验证严格单飞、`ahead` 序号准确、结束后 `inflight === 0`。
  2. 两路独立客户端并发请求 `project.provisionSeat` 及 `agent_fanout` 同轮并发派发多客户端任务，验证守护进程级序列化锁与 60 秒席位预占自动分配不同兄弟席位（`auto-<cli>-2`），不抢占、不重创工作区。
  3. 跨端嵌套深度（默认 `maxDepth=1` 返回空工具表）与调用链自环（`A -> B -> A`）100% 拦截；同名实例重复创建稳定返回 `400`；子进程冷启动最多重试 `3` 次防重试风暴。
- **关键通过输出**：
  ```text
    ✓ both finish in order & the second really started only after the first finished
    ✓ a waiting run can be cancelled & the cancelled prompt never reached the CLI
    ✓ two independent clients concurrently calling project.provisionSeat share one ws-* project and receive distinct reserved seats
    ✓ daemon refuses circular self/ancestor delegation even when --max-depth 2 is enabled
  => ✓ QUEUED PROMPTS OK / ✓ START RETRY OK / ✓ MCP SERVER OK
  ```

### 4.2 事务与崩溃一致性核查（预写日志对账、原子写盘与停机保护）
- **检查脚本**：`interrupted-test.mjs`、`atomic-fs-test.mjs`、`pi-models-test.mjs`、`stop-guard-test.mjs`、`audit-fixes-test.mjs`
- **核查场景**：
  1. 任务启动先写 `journal.jsonl` 的 `start` 帧，结束写 `end` 与 `receipts.jsonl`；启动对账先原子落盘 `interrupted.json` 再截断 `journal.jsonl`，注入强杀与半截损坏 JSON 行并连续两次重启验证幂等对账（仅生成 1 条 `interrupted` 回执与 1 次会话提示，二次重启绝不重复记账）。
  2. 全仓配置、模型列表、项目元信息、供应商配置、用户模板及六端全局 MCP 挂载统一经 `core/base/fs.mjs` 原子写盘（PID+序号临时文件加原子 `renameSync`，失败清理残留）。
  3. 存在活跃或排队任务时拒绝不安全停机与热重启，保护现场。
- **关键通过输出**：
  ```text
    ✓ only tasks without an end are reported  (j1,j3)
    ✓ a half-written line is ignored
    ✓ the daemon records the lost task as an interrupted receipt  ([["lost-1","interrupted"]])
    ✓ a second restart does not record it again  (1)
    ✓ repeated atomic overwrites keep latest value and leave zero temp files
  => ✓ INTERRUPTED TASKS OK / ✓ ATOMIC FS OK / ✓ STOP GUARD OK
  ```

### 4.3 权限隔离核查（跨项目零越权、符号链接防逃逸与默认拒绝留痕）
- **检查脚本**：`security-audit-test.mjs`、`audit-fixes-test.mjs`（随 `npm run check:security` 与 `npm run check` 常驻执行）
- **核查场景**：
  1. 跨项目执行者与目录逃逸防护：`projA` 调度器尝试调用 `projB~coder`、传入 `../outside-dir` 或通过符号链接/联接点在 `ensureInside()` 建目录逃逸项目根，均在 `mkdirSync` 前即通过最深存在祖先 `realpathSync` 拦截。
  2. 跨项目回执单侧过滤：`projA` 与 `projB` 并存时带 `project=projA` 查询回执实现 `0` 跨项目泄漏。
  3. 默认拒绝白名单与审计落盘：`daemon/guard.mjs` 采用 `DISPATCHER_ALLOWED` 闭环白名单，受限角色调用未授权管理/变更操作 100% 拒绝并单行 JSON 落盘至 `~/.harness-bus/global/audit.jsonl`。
- **关键通过输出**：
  ```text
    ✓ SEC-01 non-local Host is refused with 403 across all 5 protected endpoints
    ✓ SEC-02 receipts query with project=projA returns only projA records (0 cross-project leak)
    ✓ SEC-02 cross-project executor access from projA dispatcher is refused
    ✓ SEC-03 & SEC-08 dispatcher is blocked from provider/template/project/shutdown/audits ops
    ✓ SEC-07 rejected unauthorized calls are recorded in audit.jsonl with actor, op and denied status
  => ✓ SECURITY & AUDIT OK
  ```

---

## 5. 安全审计基线与门禁「先红后绿」证据

### 5.1 密钥泄漏扫描与依赖漏洞审计基线（SEC-05 & SEC-06）
- **统一门禁入口**：安全门禁 `npm run check:security`（等价 `make check-security`）与质量总门禁 `npm run check`（等价 `make check`），底层脚本为 `scripts/check-security.mjs` 与 `scripts/security-allowlist.json`。
- **明文凭证扫描与脱敏**：全量扫描 **Git 全提交历史（`git log -p --all`）**、**跟踪源码**、**前端构建产物（`packages/web/dist/`）** 与**运行日志（`~/.harness-bus/global/*.log` 及遗留目录）**，全部 **0 命中**。供应商密钥仅存于用户主目录私有数据目录，所有查询接口仅返回尾号掩码 `keyHint`，并拒绝 `!` 开头密钥防命令注入。
- **依赖漏洞审计与受控豁免基线**：`agentd`、`backend`、`drivers`、`preflight` 四个运行时包零第三方运行时依赖；仅前端编译链曾出现 1 条上游无补丁构建期通报并登记受控有效期，最新审计未登记高危/严重漏洞 **0 条**：

| 根因包与传导链 | 通报编号 / CWE | 暂不强行降级原因 | 隔离与盯防措施 | 复审截止日 |
| --- | --- | --- | --- | --- |
| `picomatch`（`<=4.0.7`）→ `fdir`、`tinyglobby`、`vite`、`@vitejs/plugin-react`、`@tailwindcss/vite` | `GHSA-fc5q-39xc-vjpf` / `CWE-1333`（extglob 正则回溯 ReDoS） | 当时上游无修复补丁；强退大版本无法消除 Vite 核心引用 | ① 四个运行时包零引用，仅前端编译期加载；② 构建期只扫仓库固定目录，无外部不可信输入；③ 写入 `security-allowlist.json` 自动校验有效期，出现任何未登记高危项立即以退出码 `1` 阻断 | `2027-03-01` |

### 5.2 安全门禁「先红后绿」实测证据
1. **红灯阻断**（忽略豁免登记表运行 `node scripts/check-security.mjs --no-allowlist`，退出码 `1`）：
   ```text
   === [2/3] SEC-06 依赖漏洞基线审计 ===
     ✗ 发现未登记处置的高危/严重依赖项 6 条: picomatch(high), fdir(high), tinyglobby(high), vite(high), @vitejs/plugin-react(high), @tailwindcss/vite(high)
   => ✗ CHECK-SECURITY FAILED (退出码 1)
   ```
2. **绿灯放行**（运行 `npm run check:security`，退出码 `0`）：
   ```text
   === [1/3] SEC-05 明文密钥泄漏扫描 ===
     ✓ 扫描提交历史 / 工作区与前端产物 / 运行日志 …… 全部通过（0 命中）
   === [2/3] SEC-06 依赖漏洞基线审计 ===
     ✓ 未登记高危/严重漏洞 0 条（复审有效期内）
   === [3/3] SEC-01..04 / SEC-07..08 与注入反例回归 ===
   => ✓ SECURITY & AUDIT OK
   => ✓ CHECK-SECURITY PASSED (退出码 0)
   ```

### 5.3 质量总门禁与云端 CI「先红后绿」实测证据
1. **本地流式分片红灯拦截 → 转绿**：流式裁剪改造初期 `pieces-test.mjs` 失配（退出码 `1`），提交 `7ff86b0` 对齐运行态增量 `pendingText` 契约后全绿。
2. **云端 Linux CI 竞态红灯拦截 → 转绿**：四批架构重构推送至 GitHub Actions（Ubuntu 26.04 runner）时，Run `#46877608923` 在 `mcp-server-test.mjs` 第 22/42 套精准拦出「无 `codex` 环境下未预热子进程导致的并发抢席位时序竞态」（退出码 `2`）；提交 `f5f7f12` 改为双独立客户端确定性并发压测 `project.provisionSeat` 并预热 MCP 进程，连同跨平台 IPC 修复（`e1da76f`）与模板隔离/真懒加载配置（`7b73609`）推送后，Run **`#46900889451`** 全栈转绿（用时 `2m11s`，**42/42** 单元套件 + 安全门禁 + Docker 多阶段构建 + Compose 健康探针全过）。

---

## 6. 容器交付、CI 流水线、观测告警与演示清单

### 6.1 多阶段容器构建与三服务就绪链
- **编排文件**：`Dockerfile`、`.dockerignore`、`docker-compose.yml`、`docker/nginx.conf`
- **构建与零密钥隔离**：`Stage 1 (web-builder)` 基于 `node:22-alpine` 编译静态前端产物；`Stage 2 (runtime)` 仅拷入零第三方运行时依赖的四个后端包与静态产物，以非特权用户 `node` 运行。`.dockerignore` 排除 `.git`、`.env*` 与本地数据目录，凭证仅在运行期经环境变量或卷挂载注入。
- **Compose 健康探针依赖链**：`agentd`（`hello` 协议握手探针）→ `gateway`（`depends_on: service_healthy`，探针校验 `/api/health`）→ `web`（Nginx 非特权入口，在 `127.0.0.1:8080` 暴露看板与 `/api` 流式反代）。
- **干净环境一键启动命令**：
  ```bash
  GIT_SHA=$(git rev-parse --short HEAD) docker compose up -d --wait
  curl -fsS http://127.0.0.1:8080/api/health
  # 返回 {"agents":[],"ok":true,"gitSha":"<当前提交号>"}
  ```

### 6.2 持续集成流水线与提交号反查（`.github/workflows/ci.yml`）
每次推送 `main` 或发起 `pull_request` 自动顺序执行：① 全量历史检出（`fetch-depth: 0` 供历史密钥扫描）→ ② `make check` 质量总门禁（含全部 42 套核心单测）→ ③ `make check-security` 安全门禁 → ④ 构建镜像写入 OCI 标签 `org.opencontainers.image.revision=${{ github.sha }}` → ⑤ `docker compose up -d --wait` 拉起整栈并断言 `/api/health` 返回的 `gitSha` 与当前提交号严格一致，同时校验 `/api/metrics?format=prom` 抓取正常。持久化字段演进统一采用向后兼容扩展步（Expand），读写双侧兼容历史存量记录。

### 6.3 运行观测指标与三段式告警验证
观测指标由 `core/records/metrics.mjs` 聚合自 `receipts.jsonl`、`audit.jsonl` 与执行者池实时队列（`GET /api/metrics` 与 `GET /api/metrics?format=prom`），由 `security-audit-test.mjs` 常驻核验：
- **核心指标**：各执行者分状态计数 `agent_invocations_total{agent,status}`、耗时分位数 `agent_invocation_p95_ms`、实时队列深度 `agent_queue_depth{agent}`、窗口越权拦截数 `security_audit_denied_recent`。
- **三段式告警规则**：最近 `5 分钟`（`windowSec=300`）内 `越权拒绝 >= 3 次` 或样本 `>= 5` 时 `任务错误率 > 5%` → `system_alert_firing` 置 `1`、状态切为 `FIRING`，并输出动作指引 `notify-maintainer: inspect /api/audits and /api/receipts`。
- **故障注入实测**：连续重放跨项目越权调用后查询 `/api/metrics`，状态准确跳变为 `"state": "FIRING", "recentDenied": 7` 且 Prometheus 输出 `system_alert_firing 1`。

### 6.4 本地验证命令与 3 分钟演示顺序
- **同源验证命令**：
  - 安全门禁：`npm run check:security`（`make check-security`）
  - 质量总门禁：`npm run check`（`make check`，安全门禁 + `drivers` + `preflight` + `agentd` 全部 **42 套**单元与契约套件）
  - 网关与前端验证：`npm test -w @harness-bus/backend`、`npm run typecheck -w @harness-bus/web`、`npm run build -w @harness-bus/web`
  - 跨端挂载核验：`npm run mcp:status`
- **3 分钟演示顺序**：① 开场展示 `README.md` 架构图说明跨端互调总线与多场景协同定位（15s）→ ② 终端实跑 `npm run check:security`、`npm run check`、`npm run mcp:status`、`npm --prefix packages/agentd run test:interrupted` 与 `npm run bench` 展示全绿门禁与压测输出（75s）→ ③ 在客户端经 `harness-bus` 发起跨 CLI 一步委托/并发会审，并在 Web 看板展示四套预设、原地换型与 `/api/metrics` 观测告警视图（90s）。

---

## 7. 真实试用反馈闭环与工程复盘

### 7.1 真实试用与跨端编排反馈闭环

| 编号与场景 | 观察到的现象（期望 vs 实际） | 闭环去向（提交 / 常驻用例） |
| --- | --- | --- |
| **FB-01** 看板配置第三方自定义供应商 | 早期将「CLI 原生不支持自定义供应商」与「连通性失败」混同展示，易被误判为网络故障 | 提交 `0e6fd69` 拆分明确状态说明，在 `packages/backend/test/api-test.mjs` 固化断言 |
| **FB-02** 多项目并行查询历史回执 | 查询 `GET /api/receipts?project=demo-mall` 时混入了另一项目的回执条目 | 提交 `467348c` 修复漏传 `project` 参数，写入 `security-audit-test.mjs` 常驻回归 |
| **FB-03** 移动端浏览长对话与千条回执 | 超长对话渲染发卡，且历史回执超千条后高频刷新延迟升至约 `60 ms` | 提交 `2834ea7` 限制单屏节点数；`2ec6bd6` 引入 `(size, mtimeMs)` 项目级回执缓存，P95 降至 `15.71 ms` |
| **FB-04** 多模型并行跑长程评测基准 | 智谱自定义通道丢失思考格式断连、Kimi 异常停摆锁死会话、巡检只能定时轮询且思考噪声大 | 提交 `3f4c990`～`8fb2de2` 补齐思考格式推导、断连续跑与重启自愈（`nudge-test.mjs`），新增原地换型、`agent_wait_any`、`agent_overview`、`agent_tail` 降噪与 `agent_delegate` / `agent_fanout` 跨端总线（`mcp-server-test.mjs`） |
| **FB-05** Windows 下调用 `dsh` 多次提权 | 默认低完整性容器阻断命名管道与临时目录；前四次提权秒过，第五次提权永久卡死 | 定位到 `transport.mjs` 未先判 `!msg.method` 致双向 JSON-RPC 审批 `id` 与在途 `session/prompt` 重合吞包；修复分流顺序、为无头 `dsh` 默认注入免审批全权限并透出 `openToolMs`（固化于 `stuck-tool-test.mjs` 与 `AGENTS.md`） |
| **FB-06** 无头 Codex 跑浏览器测试与跨平台交付 | 无头 `codex` 受沙盒与审批阻塞且丢失 Playwright 浏览器路径；后续架构复审还暴露 macOS/Linux 命名管道硬编码、用户模板写源码目录及顶层提前读配置 | 提交 `64660df` 对齐 Codex 全权限无头基线与 Playwright 环境变量双通道透传；提交 `369254c`～`7b73609` 完成四批架构单向化重构及跨平台 Unix 套接字、模板 `~/.harness-bus` 覆盖层与真懒加载配置收口，GitHub Actions Linux CI（`#46900889451`）全栈通过 |

### 7.2 两次最深刻的工程复盘

- **代价最大的一次性能返工**：历史回执查询 `GET /api/receipts` 与运行态流式轮询最初采用「每次请求全量同步读盘 `receipts.jsonl` 逐行 `JSON.parse`、每次 `tail` 携带完整累积文本」的直白实现；预置 1,200 条回执、20 并发压测下，`GET /api/receipts` 阻塞事件循环，吞吐跌至 `464.5 QPS`、P95 升至 `61.34 ms`。返工将运行中 `tail` 改为仅返回未落盘增量 `pendingText`，并在 `core/records/receipts.mjs` 为 `readReceipts` 引入 `(size, mtimeMs)` 校验与写穿失效的项目级内存缓存；用同一脚本 `scripts/bench.mjs`（`VUS=20`）复测，吞吐提升至 `2,465.0 QPS`（提升 **5.31 倍**），P95 降至 `15.71 ms`（下降 **74.4%**）。
- **最隐蔽的一次协议层缺陷排查**：多轮跨客户端真实评测中，`dsh` 执行器前四次提权 1 秒内放行，第五次永久挂死。溯源 `transport.mjs` 发现双向 JSON-RPC 中客户端与子进程各自独立递增请求 `id`，原接收分支未先判断 `!msg.method` 即查询 `pending` 挂起表——子进程发出的 `session/request_permission` 编号追平当前在途 `session/prompt` 编号时被误判为空响应吞掉。修复后严格按 `method` 优先分流入站请求，并为无头 `dsh`/`codex` 对齐免审批全权限基线，固化为 `AGENTS.md` 铁律第 8、10 条及 `stuck-tool-test.mjs` / `drivers-test.mjs` 永久回归用例。
