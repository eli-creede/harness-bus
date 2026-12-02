# Harness Bus 架构手册

## 一、总体拓扑

一个本地常驻守护进程（`agentd`）统一持有全部编码代理子进程连接、会话状态与运行日志，向上同时服务**三大接入面**，向下通过统一协议驱动**八款原生编码 CLI**。

```
┌──────────────────────────────┐  ┌──────────────────────────────┐  ┌──────────────────────────────┐
│ 任意外部 CLI（六端全局挂载）   │  │ Web 实时看板（React + Vite）  │  │ 项目内置调度器（pi RPC）       │
│ mcp/server.mjs（stdio MCP）  │  │   ── /api + SSE ──► backend  │  │ extension: agent-router.ts   │
│ · 精简模式 7 高阶互调工具     │  │   （Host/Origin 安全薄网关）  │  │ · 项目内席位/会话/异步回报    │
│ · 完整模式 20 精细编排工具    │  │                              │  │                              │
└──────────────┬───────────────┘  └──────────────┬───────────────┘  └──────────────┬───────────────┘
               │                                 │                                 │
               └─────────────────────────────────┼─────────────────────────────────┘
                                                 │ 命名管道 / Unix Socket（@harness-bus/agentd/client）
                                                 ▼
┌──────────────────────────────────────────────────────────────────────────────────────────────────┐
│ agentd（单例常驻守护进程，按需后台自启，空闲回收，有在途任务拒绝停机）                               │
│                                                                                                  │
│  · core/projects   项目与执行者席位注册表（目录防逃逸、原地切换 CLI 类型、交接文档流转）              │
│  · core/pool       AcpClient 常驻进程池（串行队列、活跃会话集、供应商热注入、断连与死锁自愈）         │
│  · core/prompts    4 套内置场景预设 + 18 个角色模板 + 规格角色规则拼装                             │
│  · core/records    转录 JSONL、预写日志（journal.mjs）、任务重试计数、长回复头尾裁剪               │
│  · core/specs      可选对接外部 SpecLock Core（项目与四角色令牌签发、吊销与生命周期托管）           │
│  · daemon/         83 个受控操作、权限护栏与审计日志、跨端调用深度与防环检查、事件环与 Prometheus 指标 │
└────┬───────────┬───────────┬───────────┬───────────┬───────────┬───────────┬───────────┬─────────┘
     │ ACP       │ ACP       │ ACP       │ ACP       │ ACP       │ ACP→RPC   │ ACP       │ ACP
     ▼           ▼           ▼           ▼           ▼           ▼           ▼           ▼
   mcode        dsh       opencode    claude       codex        pi         kimi        agy
```

### 为什么采用单例常驻守护进程
编码代理进程的生命周期不应绑死在某一个终端窗口或一次 MCP 调用上：没有常驻守护进程时，打开多个客户端窗口会重复拉起多套重型子进程、会话指针彼此隔离且并发写盘互相覆盖；收敛至单例 `agentd` 后，无论是从 Claude Code 经 MCP 调 Codex 审代码，还是在 Web 看板盯盘评测，看到的都是同一份实时进程池、会话标签与工具调用流。

---

## 二、单仓五包与模块分层

### 1. 五个 Workspace 子包

| 包名 | 路径与唯一入口 | 职责边界 |
| --- | --- | --- |
| `@harness-bus/drivers` | `packages/drivers/index.mjs` | **零内部/外部依赖驱动层**：每款 CLI 一个独立模块（`mcode`、`dsh`、`opencode`、`claude`、`codex`、`pi`、`kimi`、`agy`），声明已验证版本、启动命令、规则注入通道、第三方供应商配置生成（含模型族思考格式推导）、磁盘会话与旁路用量读取。执行者池仅查询驱动声明的能力与钩子，不写 CLI 分支判断 |
| `@harness-bus/preflight` | `packages/preflight/bin/preflight.mjs`、`src/index.mjs` | **离线探测与行为探针**：在守护进程外运行，只读检查本机已安装的 Node 包与独立二进制版本并产出 `data/global/clis.json` 清单；仅当显式传入 `--yes` 时下载安装工具链或 SpecLock Core |
| `@harness-bus/agentd` | 守护进程 `daemon/agentd.mjs`；客户端 `client/index.mjs`；MCP 总线 `mcp/server.mjs`；调度扩展 `extension/agent-router.ts` | **核心调度与跨端总线**：包含 `core/` 八组核心领域模块、`daemon/` 服务组装与操作表、`mcp/` 模块化协议适配与六端全局挂载器、`pi-adapter/` ACP↔RPC 转换器及隔离回归测试套件 |
| `@harness-bus/backend` | `packages/backend/src/server.mjs` | **HTTP + SSE 薄网关**：仅监听本地回环地址，执行 `Host` / `Origin` 安全校验并将 REST 路由一对一映射为 `agentd` 客户端调用，原样转发 SSE 实时事件流，自身不保存业务状态 |
| `@harness-bus/web` | `packages/web/src/main.tsx` | **可视化协同看板**：React + TypeScript + Vite 单页应用，支持项目与预设管理、执行者原地换型与探针预检、实时工具与思考流查看、排队插队/清空与人工接管 |

### 2. `packages/agentd` 内部目录与单向依赖图

```
packages/agentd/
├─ core/          核心领域逻辑，分八组，每组有且仅有 index.mjs 一个重导出入口
├─ daemon/        守护进程外壳：socket 服务、83 项操作（ops/ 七文件）、guard 权限与审计、事件环、回报投递、崩溃对账
├─ client/        守护进程连接客户端（自动按需拉起守护进程、事件订阅与断线游标续传）
├─ mcp/           跨客户端标准输入输出 MCP 总线（薄入口 server.mjs、config.mjs、context.mjs、stdio.mjs、tools/ 五领域工具模块、install.mjs）
├─ extension/     项目内置调度器 pi 加载的 agent-router 扩展（席位目录查询、创建、派发、会话与交接工具）
├─ pi-adapter/    将无原生 ACP 的 pi（--mode rpc）包装为标准 ACP 子进程（acp-adapter.mjs + mcp-bridge.ts）
├─ contexts/      内置提示词资产：4 套场景预设（presets/）、18 个角色模板（templates/）、规格角色与交接提示词
├─ scripts/       restart-daemon.mjs（安全热重启）、run-isolated.mjs（隔离测试运行器）、run-unit.mjs（全量单测自动运行器）、mcp-install.mjs（六端一键挂载）
└─ test/          40 套 unit/ 单元与契约门禁（自动全量发现执行）+ live/ 私有守护进程端到端集成测试
```

`core/` 八组严格保持单向有向无环依赖（由 `test/unit/layers-test.mjs` 静态扫描源码 `import` 强制守卫）：

```
core/base      ◄── records, prompts, pi, specs
core/base + core/records                     ◄── pool（含内部子组 pool/acp）
core/base + core/pi + core/prompts + pool    ◄── dispatcher
core/base + core/prompts + pool + records    ◄── projects
```

| 核心组 | 职责摘要 |
| --- | --- |
| `core/base` | 零内部依赖基础设施：数据目录解析（支持 `AGENTD_DATA_DIR` 隔离重定向）、统一原子落盘原语（`fs.mjs`，带进程号防并发与私有权限收紧）、`agentd.config.json` 读取、跨平台整棵子进程树销毁（`killTree`）、文本工具调用标记正则 |
| `core/records` | 会话转录追加与游标分页读取（`transcripts.mjs`）、任务身份与最多 3 次重试计数（`tasks.mjs`）、在途任务预写日志（`journal.mjs`）、超长回复头尾裁剪与落盘（`reply.mjs`） |
| `core/prompts` | 四套场景预设（`software-dev`、`multi-agent-arena`、`media-studio`、`benchmark-evolution`）与十八个执行者模板的解析、覆写与规则拼装 |
| `core/pi` | 与 `pi --mode rpc` 通信的唯一实现（`PiRpc`，供项目调度器与 `pi-adapter` 共用）及 `models.json` 原子备份读写 |
| `core/pool` | 执行者常驻池、进程总数上限与同类型并发启动互斥锁、全局自定义供应商存取与脱敏、离线模型与推理强度探测缓存（`probe.mjs`）、会话旁路元数据存储，以及 `pool/acp/`（`AcpClient`、`turn-runner.mjs`、`AcpTransport`、`Sessions`、`RunTracker`、`RunLog`、`PromptQueue`、`RulesChannel`、`StopHealth`） |
| `core/specs` | 对接外部独立服务 SpecLock Core 的唯一适配层：服务定位与进程托管、项目与四类规格角色（`requirements` / `executor` / `tester` / `scanner`）专属密钥签发与吊销 |
| `core/dispatcher` | 项目内置调度器 `pi` 进程的生命周期、回合队列、会话文件耗时统计与上下文自动压缩 |
| `core/projects` | 按单向依赖拆分的项目管理域：路径防逃逸与目录扫描（`paths.mjs`）、单项目原子落盘注册表（`store.mjs`）、席位生命周期与原地换型（`instances.mjs`）、项目与调度器配置门面（`manager.mjs`）、守护进程级全局锁工作区解析与并发席位准备（`seat-resolver.mjs`）、会话交接归档（`handoff.mjs`） |

---

## 三、跨客户端 MCP 总线设计（`packages/agentd/mcp/`）

1. **双帧兼容与模块化协议层（`server.mjs` + `stdio.mjs` + `context.mjs` + `tools/`）**
   标准输入输出同时兼容换行分隔 JSON-RPC 2.0（MCP 2024-11-05 / 2025-03-26）与 `Content-Length` 头分帧，按来包格式原样应答；多个工具调用在单轮内并发执行，互不串行阻塞。20 个对外工具按领域拆分在 `mcp/tools/`（`projects`、`instances`、`sessions`、`delegate`、`run`）下，共享 `context.mjs` 的守护进程连接与阻塞等待器，`server.mjs` 仅保留薄启动入口以兼容既有外部挂载路径。
2. **守护进程级免建项委托与多路并发（`core/projects/seat-resolver.mjs` + `mcp/tools/delegate.mjs`）**
   - `agent_delegate`：接收目标 `cli`、可选 `cwd`（默认取调用方当前工作目录）、可选 `model` / `provider` / `effort` / `template` 与 `prompt`。核心编排通过 `project.provisionSeat` 下沉在单例 `agentd` 的全局互斥锁与短周期占位表内原子完成（跨多个外部客户端并发委托亦不撞车）：① 匹配既有项目根目录或子目录，若无则自动创建 `ws-<目录名>-<短哈希>` 工作区项目；② 若仅指定 `model` 未指定 `provider`，自动反查支持该 CLI 且包含该模型的全局供应商；③ 优先复用同目录空闲席位，若席位正忙或已占位则自动扩容创建兄弟席位（如 `auto-codex-2`），确保同轮及跨端并发调用真正并行；④ 默认开启干净新会话（`session: "new"`），亦支持 `"reuse"` 或指定历史会话续聊。
   - `agent_fanout`：单次调用向 1～8 个目标 CLI/模型并行派发共享提示词或分项子任务，利用 `Promise.allSettled` 隔离单点故障并汇总对比耗时、工具步数与输出正文。
3. **精简 / 完整双模式与零开销防套娃护栏**
   - `--mode lite` 仅暴露 7 个高频互调与可观测工具（`agent_catalog`、`agent_delegate`、`agent_fanout`、`agent_overview`、`agent_wait_any`、`agent_tail`、`agent_queue`）；`--mode full` 暴露全部 20 项编排工具。
   - `AcpClient` 启动任何执行者子进程时自动注入环境变量 `HARNESS_BUS_MANAGED_AGENT=<project>~<id>`。默认单跳上限（`maxDepth = 1`）下，受管子进程内拉起的 `harness-bus` MCP 在 `tools/list` 直接返回空数组 `[]`（零上下文消耗、彻底杜绝子代理套娃）；当显式配置 `--max-depth 2` 开启受控多跳时，`daemon/ops/run.mjs` 强制校验 `callDepth < maxDepth` 与 `callChain` 祖先链，任何回调自身或上游祖先实例的环形请求立即拒绝。
4. **六端一键幂等挂载（`install.mjs`）**
   针对 Antigravity（`~/.gemini/config/mcp_config.json`）、Claude Code（`~/.claude.json`）、Codex（`~/.codex/config.toml`）、Kimi Code（`~/.kimi-code/mcp.json`）、OpenCode（`~/.config/opencode/opencode.json`）与 Pi（`~/.pi/agent/mcp.json`）各自的原生结构执行临时文件原子写盘，保留用户原有配置与其他 MCP 服务，并支持自动清理历史旧服务名与一键卸载。

---

## 四、双向协议、高可靠自愈与可观测机制

### 1. 双向 JSON-RPC 分流与无头权限策略（`transport.mjs` + `drivers/`）
- **方法优先分流**：ACP 标准输入输出是双向对等通道——守护进程向子进程发请求（`initialize`、`session/prompt`，编号 `1, 2, 3, 4...`），子进程在运行中也会向守护进程发入站请求（`session/request_permission`，编号 `0, 1, 2, 3, 4...`）。`AcpTransport._onLine` 严格先分流所有携带 `msg.method` 的入站请求与通知，再匹配不含 `method` 的挂起响应，避免双向编号重合时将入站审批误判为 `session/prompt` 响应而吞包挂死。
- **权限选项优选与无头沙盒对齐**：收到 `session/request_permission` 时优先匹配 `allow_always` / `allow_once` / `allow` 选项放行并刷新活跃信号；针对 `dsh` 在 Windows 下默认启用低完整性 AppContainer 导致命名管道与 Python `tempfile` 死锁的问题，驱动默认注入 `DSH_PERMISSION_MODE=danger-full-access`；针对 `codex` 默认工作区沙盒与 Guardian Review 自动审查阻断无头浏览器缓存目录的问题，驱动默认注入 `INITIAL_AGENT_MODE=agent-full-access`、在 `CODEX_CONFIG` 中关闭沙盒与审批审查，并将宿主机 `PLAYWRIGHT_BROWSERS_PATH` 同步注入子进程环境与 `shell_environment_policy` 白名单（宿主显式覆写环境变量时仍尊重宿主配置），与 `agy`、`kimi` 等无头执行器对齐，工作区边界统一由守护进程 `resolveInside` 把关。

### 2. 四层异常自愈与超时保护（`turn-runner.mjs` + `client.mjs` + `config.mjs`）
1. **僵尸会话锁自愈**：部分 CLI（如 Kimi）在异常中断后内部回合锁未释放，后续提问持续报错 `another turn is already in progress`。`AcpClient._promptTurn` 在三次退避重试仍遇忙锁冲突时，自动终止当前子进程、重新拉起并携带原工作目录 `session/resume` 挂载同一 `sessionId` 继续执行，避免原会话报废。
2. **上游流闪断指数退避续跑**：识别连接重置（`ECONNRESET`、`terminated`、`fetch failed`）、`502/503/504` 网关异常、过载及流中途子进程意外退出，自动按 `2s`、`5s` 退避重连并向原会话发送续接提示，最多自动续跑 2 次。
3. **半途停摆自动追问（Nudge）**：当模型停在纯思考或工具返回后未输出结论，或将工具调用误写为普通文本标记（`<｜DSML｜`、`<function=…>`）时，自动在同一会话内最多追问 2 次督促收尾。
4. **软硬双阶段超时与熔断**：常规无工具静默超限（默认 4 分钟）、未闭合工具无动静超限（`STUCK_TOOL_MS`，默认 5 分钟）或单轮总时长超限（2 小时）时，先发 `session/cancel` 给 15 秒宽限期，逾期未退则调用 `killTree` 强杀整棵进程树；30 分钟内强杀满 3 次自动熔断标记为 `unstable`，直至人工恢复。

### 3. 实时阶段追踪、事件等待与预写日志对账
- **细粒度运行态快照**：`RunTracker` 与 `RunLog.tail` 实时记录距上次信号毫秒数（`idleMs`）、当前阶段（`tool` / `thought` / `text` / `starting`）、未闭合工具数与已挂起毫秒数（`openToolMs` / `openToolSummary`）及最近 40 条有界工具调用轨迹（`toolTrace`）。`agent_tail` 支持 `tools`（仅看工具轨迹与错误，过滤数千字思考噪声）、`summary` 与 `full` 三种模式；`agent_wait_any` 基于实时事件订阅在任一任务结束、报错或超过静默预警阈值（`stallWarn`）时零延迟返回。
- **崩溃对账（不静默重跑）**：每次运行开始写 `journal.jsonl` 的 `start`，结束写 `end`；守护进程异常重启时对未闭合记录单次补写 `interrupted` 回执并通知对应会话，绝不后台静默重跑可能带有文件副作用的半成品编码任务。

---

## 五、数据目录布局

所有运行期状态集中在 `packages/agentd/data/`（已被 Git 忽略，测试通过 `AGENTD_DATA_DIR` 指向临时私有目录）：

```
data/
├─ agentd.endpoint.json          客户端发现当前守护进程端点与 PID
├─ global/                       设备级共享配置（删单个项目不影响）
│   ├─ providers.json            全局第三方供应商配置（落盘含密钥，接口查询仅回显尾号掩码 keyHint）
│   ├─ presets.json              用户自定义或覆写的场景预设
│   ├─ clis.json                 preflight 生成的本机 CLI 路径与版本清单
│   ├─ audit.jsonl               guard.mjs 拦截越权调用的安全审计记录
│   ├─ .speclock/                可选托管的外部 SpecLock Core 数据目录
│   └─ agentd.log                守护进程运行日志
└─ projects/<项目id>/            项目级完全自包含目录（删项目即删此目录，零孤儿残留）
    ├─ project.json              项目根路径、场景预设、执行者席位清单
    ├─ transcripts/<执行者>/     按会话分文件的结构化对话与工具调用记录（<sessionId>.jsonl）
    ├─ session-labels.json       会话标签、模型与推理强度记忆、上下文占用与压缩计数
    ├─ tasks.json                任务身份与尝试次数记录
    ├─ receipts.jsonl            历史运行回执（带基于 size+mtimeMs 校验与写穿失效的内存缓存）
    ├─ journal.jsonl             在途任务预写日志（配合 interrupted.json 启动对账）
    ├─ results/                  超 6000 字长回复的完整原文归档
    ├─ handoffs/<执行者>/        人工确认后的会话交接文档归档
    ├─ rules/ & provider-config/ 每次启动按需重写的进程级规则与供应商临时配置
    └─ runs/                     单次运行的流式文本日志（超 14 天自动清理）
```
