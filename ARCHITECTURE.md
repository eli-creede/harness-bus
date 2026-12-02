# Harness Bus 架构手册

## 一、总体拓扑

一个本地常驻守护进程（`agentd`）独占数据目录读写权，统一持有全部编码代理子进程连接、会话状态与运行记录，向上同时服务**三大接入面**，向下通过统一协议驱动**八款原生编码 CLI**。

```
┌──────────────────────────────┐  ┌──────────────────────────────┐  ┌──────────────────────────────┐
│ 任意外部 CLI（六端全局挂载）   │  │ Web 实时看板（React + Vite）  │  │ 项目内置调度器（pi RPC）       │
│ mcp/server.mjs（stdio MCP）  │  │   ── /api + SSE ──► backend  │  │ extension: agent-router.ts   │
│ · 精简模式 7 高阶互调工具     │  │   （Host/Origin 安全薄网关）  │  │ · 拍平扩展 + 护前缀缓存名单    │
│ · 完整模式 20 精细编排工具    │  │                              │  │                              │
└──────────────┬───────────────┘  └──────────────┬───────────────┘  └──────────────┬───────────────┘
               │                                 │                                 │
               └─────────────────────────────────┼─────────────────────────────────┘
                                                 │ 共享客户端工具箱（packages/agentd/client/index.mjs）
                                                 ▼
┌──────────────────────────────────────────────────────────────────────────────────────────────────┐
│ agentd（单例常驻守护进程，显式 boot() 装配，按需后台自启，空闲回收，有在途任务拒绝停机）           │
│                                                                                                  │
│  · core/base & env & providers  路径/配置/进程树、本机工具清单与驱动规格、全局供应商与脱敏        │
│  · core/records                 运行记录与审计落盘（转录/流水/任务/回执/审计/指标/回报/3000字裁剪） │
│  · core/pool                    三级单向常驻进程池（support -> acp -> 顶层池管与连通探针）        │
│  · core/prompts & specs         4 套场景预设 + 18 个角色模板、可选 SpecLock Core 托管             │
│  · core/dispatcher & projects   内置调度器生命周期、项目注册表、防逃逸与并发席位调度              │
│  · daemon/                      82 项薄操作路由、权限护栏、事件广播、后台回报投递（零业务落盘）    │
└────┬───────────┬───────────┬───────────┬───────────┬───────────┬───────────┬───────────┬─────────┘
     │ ACP       │ ACP       │ ACP       │ ACP       │ ACP       │ ACP→RPC   │ ACP       │ ACP
     ▼           ▼           ▼           ▼           ▼           ▼           ▼           ▼
   mcode        dsh       opencode    claude       codex        pi         kimi        agy
```

### 为什么采用单例常驻守护进程与单一写入者
编码代理进程的生命周期不应绑死在单个终端或一次 MCP 调用上；同时若多个外围入口同时直连核心层或写盘，极易出现状态漂移、缓存失效与文件竞争。收敛至单例 `agentd` 后，各 `core/` 领域按职责自行管理持久化，而 `daemon/` 不执行任何业务数据 I/O（其中 `core/records/` 负责转录、预写日志、任务、回执、安全审计、指标、待回报清单、超长回复归档与日志清理），外围入口（`mcp/`、`extension/`、`backend/`）统一经 `client/index.mjs` 通信，确保全端看到的都是同一份实时进程池、会话标签与工具调用流。

---

## 二、单仓五包与五层十组单向架构

### 1. 五个 Workspace 子包

| 包名 | 路径与唯一入口 | 职责边界 |
| --- | --- | --- |
| `@harness-bus/drivers` | `packages/drivers/index.mjs` | **零依赖驱动层**：八款 CLI 一工具一文件（`mcode`、`dsh`、`opencode`、`claude`、`codex`、`pi`、`kimi`、`agy`），声明启动命令、规则注入、供应商配置生成与旁路用量读取，并承接跨平台可执行文件自动探测；`pi` 适配器路径由上层注入，零跨包路径硬编码 |
| `@harness-bus/preflight` | `packages/preflight/bin/preflight.mjs`、`src/index.mjs` | **离线探测与行为探针**：与守护进程共用 `~/.harness-bus` 数据目录定位与 `@harness-bus/drivers` 探测逻辑，只读检查本机 Node 包与独立二进制版本并产出 `global/clis.json`；仅显式传入 `--yes` 时下载安装工具链或 SpecLock Core |
| `@harness-bus/agentd` | `daemon/agentd.mjs`、`client/index.mjs`、`mcp/server.mjs`、`extension/agent-router.ts`、`pi-adapter/index.mjs` | **核心调度与跨端总线**：包含五层十组 `core/`、零业务落盘的 `daemon/`、五文件共享 `client/` 工具箱、零 `core/` 依赖的 `mcp/` 与拍平后的 `extension/`，以及 `pi-adapter/` |
| `@harness-bus/backend` | `packages/backend/src/server.mjs` | **HTTP + SSE 薄网关**：仅监听本地回环地址，执行 `Host` / `Origin` 安全校验并将 REST 路由一对一映射为 `agentd` 客户端调用，原样转发 SSE 实时事件流，自身不保存业务状态 |
| `@harness-bus/web` | `packages/web/src/main.tsx` | **可视化协同看板**：React + TypeScript + Vite 单页应用，支持项目与预设管理、执行者原地换型与探针预检、实时工具与思考流查看、排队插队/清空与人工接管 |

### 2. `packages/agentd` 目录结构与五层十组单向依赖图

```
packages/agentd/
├─ core/          五层十组核心领域层，每个子目录有且仅有 index.mjs 唯一出口
├─ daemon/        守护进程外壳：显式 boot() 装配、socket 服务、82 项薄操作（ops/ 七文件）、guard 权限护栏、事件环、回报聚合推送（零业务落盘）
├─ client/        五文件共享客户端工具箱（index.mjs / protocol.mjs / connection.mjs / wait.mjs / format.mjs）
├─ mcp/           跨客户端 stdio MCP 总线（仅依赖 client/index.mjs；含 index.mjs、server.mjs、config.mjs、context.mjs、stdio.mjs、install.mjs、tools/）
├─ extension/     拍平后的内置调度器扩展（仅依赖 client/index.mjs；含 agent-router.ts、index.ts、daemon.ts、roster.ts、commands.ts、failure.ts、format.ts、params.ts、tools/）
├─ pi-adapter/    将 pi（--mode rpc）包装为标准 ACP 子进程（index.mjs + acp-adapter.mjs + mcp-bridge.ts，仅依赖 core/pi/index.mjs）
├─ contexts/      内置提示词资产：4 套场景预设（presets/）、18 个角色模板（templates/）、规格角色与交接提示词
├─ scripts/       restart-daemon.mjs、run-isolated.mjs、run-unit.mjs、mcp-install.mjs
└─ test/          42 套 unit/ 单元与静态门禁（全自动发现执行）+ live/ 隔离端到端回归测试
```

全仓严格执行**子目录单入口（Barrel Index）+ 零静态循环 + 五层十组单向依赖**（由 `test/unit/layers-test.mjs`、`ops-test.mjs`、`boot-purity-test.mjs` 自动静态与运行时守卫）：

```
第 0 层：core/base（零内部依赖）  +  packages/drivers（零内部依赖）
第 1 层：core/records（-> base）
         core/prompts（-> base）
         core/pi（-> base）
         core/specs（-> base）
         core/env（-> base + drivers）
第 2 层：core/providers（-> base, env + drivers）
第 3 层：core/pool（-> base, records, env, providers + drivers）
         └── 内部严格三级单向：support/ -> acp/ -> 顶层池管（registry / instances / probe）
第 4 层：core/dispatcher（-> base, pi, prompts, env, providers, pool）
         core/projects（-> base, prompts, records, env, providers, pool）
外围层： daemon/（-> core/* 唯一出口，零业务落盘）
         client/（-> core/base 协议常量）
         mcp/ & extension/（-> 仅允许 client/index.mjs，严禁导入任何 core/ 模块）
         pi-adapter/（-> 仅允许 core/pi/index.mjs）
```

| 核心组 | 职责摘要 |
| --- | --- |
| `core/base` | 零内部依赖基础设施：`~/.harness-bus` 数据目录解析（支持 `AGENTD_DATA_DIR` 覆盖）、统一原子落盘（`fs.mjs`）、`agentd.config.json` 懒加载配置（`loadConfig`/`CONFIG`）、跨平台整棵子进程树销毁（`killTree`）与主入口判定（`isMainModule`）、本地通信协议常量 |
| `core/records` | 运行记录、审计、清理与统计大本营（各 `core/` 领域自行管理专属配置持久化，`daemon/` 零业务数据 I/O）：转录分页（`transcripts.mjs`）、任务重试计数（`tasks.mjs`）、在途预写日志（`journal.mjs`）、崩溃任务对账与显式初始化（`recovery.mjs`）、回执与安全审计（`receipts.mjs`）、监控指标聚合（`metrics.mjs`）、待回报清单持久化（`reports.mjs`）、超长回复头尾裁剪与归档（`reply.mjs`，默认阈值 **3000 字**）、14 天日志清理与删项清理（`cleanup.mjs`） |
| `core/prompts` | 四套场景预设（`software-dev`、`multi-agent-arena`、`media-studio`、`benchmark-evolution`）、十八个执行者模板、规格规则与统一执行者名单视图拼装（`roster.mjs`） |
| `core/pi` | 与 `pi --mode rpc` 通信的唯一实现（`PiRpc`，供调度器与 `pi-adapter` 共用）及 `models.json` 原子读写 |
| `core/specs` | 对接外部 SpecLock Core 的唯一适配层：服务托管、项目与四类规格角色令牌签发与吊销 |
| `core/env` | 本机 CLI 安装清单读取（`install.mjs`）、驱动运行规格与超时/默认模型/思考选项工具（`config.mjs`，含 `PI_ADAPTER_PATH` 注入）、MCP 配置清洗与摘要（`mcp.mjs`） |
| `core/providers` | 全局第三方供应商注册表、API Key 尾号脱敏、端点可达检测与按实例隔离的供应商配置生成（`store.mjs`） |
| `core/pool` | 三级单向进程池：`support/`（会话元数据惰性刷盘、上下文指标、压缩、系统提示词、工具文本摘要）→ `acp/`（`AcpClient`、`process`、`transport`、`turn-runner`、`sessions`、`runs`、`log-writer`、`run-tracker`、`prompt-queue`、`rules-channel`、`health`，通过回调注入并发配额与同类型启动锁，不反向依赖全局池）→ 顶层池管（`registry`、`instances`、`probe`） |
| `core/dispatcher` | 项目内置调度器 `pi` 进程生命周期、回合队列、会话文件耗时统计与上下文自动压缩 |
| `core/projects` | 路径防逃逸与目录扫描（`paths.mjs`）、项目原子注册表（`store.mjs`）、席位生命周期与原地换型（`instances.mjs`）、显式初始化门面（`manager.mjs`）、全局锁工作区解析与并发席位扩容（`seat-resolver.mjs`）、会话交接归档（`handoff.mjs`） |

### 3. 零导入期副作用与显式启动流水线（`daemon/agentd.mjs`）

所有核心与外围模块在 `import` 阶段严格遵守**零隐式读盘、零填池、零进程退出钩子**（`store.mjs` 与 `log-writer.mjs` 的 `exit` 刷盘钩子均在首次脏写/写日志时惰性注册一次；`journal.mjs` 与 `tasks.mjs` 支持按需懒加载与显式初始化）。守护进程仅在作为主入口运行时执行 `boot()`，按确定顺序完成全量装配：

1. 加载配置（`loadConfig()`）并清理超过 14 天的运行日志（`pruneAllRunLogs()`）；
2. 初始化记录层（`initRecords()`：载入 `journal`、`tasks` 与待回报状态）；
3. 注入跨组回调（`projects.setSpecMcpResolver(...)`）；
4. 从磁盘水合项目与执行者席位入池（`projects.initProjects()`）；
5. 对账上次异常退出留下的未闭合任务并标记中断回报（`recordInterruptedJobs()` + `interruptReports()`）；
6. 接线后台回报与池内全部执行者事件回调（`initDispatchers()`）；
7. 构建 82 项操作表、启动本地通信监听与空闲回收定时器（`startServer()` + `startLifecycle()`），并在退出时停止托管 SpecLock 服务。

---

## 三、跨端协议、前缀缓存与 MCP 总线

1. **共享客户端工具箱（`packages/agentd/client/`）**
   将通信端点解析（`protocol.mjs`）、断线自愈连接与按需拉起守护进程（`connection.mjs`）、统一事件+轮询任务等待器（`wait.mjs`，支持取消信号与进度回调）以及时长/指标格式化（`format.mjs`）收口到 `client/index.mjs`，供 `mcp/`、`extension/` 与 `backend/` 复用；超长回复截断统一在守护进程侧经 `fitReply` 完成并返回裁剪正文、原文路径与省略字数，外围进程完全不碰数据目录。
2. **内置调度器前缀缓存保护（`extension/roster.ts`）**
   静态调度规则固定留在顶层系统提示词中永不变动；动态执行者名单由守护进程 `instances` 操作统一产出（内置调度器与外部 MCP 共用同一数据源），`extension/roster.ts` 在每轮发送前以隐藏消息插在本轮用户输入之前，既保证名单实时准确又彻底保住模型侧系统提示词前缀缓存。
3. **跨客户端 MCP 总线（`packages/agentd/mcp/`）**
   - 双帧兼容（换行分隔 JSON-RPC 2.0 与 `Content-Length` 头分帧），单轮多工具并发执行；`--mode lite` 暴露 7 个高频工具，`--mode full` 暴露全部 20 个编排工具。
   - `agent_delegate` / `agent_fanout` 经守护进程全局锁 `project.provisionSeat` 原子完成工作区匹配、供应商反查与忙席位自动扩容，跨端并发调用互不撞车。
   - 受管子进程必注 `HARNESS_BUS_MANAGED_AGENT`；默认 `maxDepth = 1` 下 `tools/list` 返回空数组 `[]` 防套娃，多跳时 `daemon/ops/run.mjs` 强制校验深度与祖先环。
   - `install.mjs` 支持 Antigravity、Claude Code、Codex、Kimi Code、OpenCode 与 Pi 六端一键幂等挂载与卸载。
4. **全自动全链路契约校验（`test/unit/ops-test.mjs`）**
   零手工维护契约对照表：直接静态扫描 `packages/web/src` 全部 `/api` 与 `EventSource` 请求碰撞 `packages/backend/src/server.mjs` 路由表，并扫描 `backend/`、`extension/`、`mcp/` 全部守护进程调用与 `guard.mjs` 权限白名单碰撞 `daemon/ops/` 实际操作表。

---

## 四、双向协议、高可靠自愈与可观测机制

1. **双向 JSON-RPC 方法优先分流与无头沙盒对齐（`transport.mjs` + `drivers/`）**
   `AcpTransport._onLine` 严格先分流含 `msg.method` 的入站请求/通知，再匹配不含 `method` 的挂起响应，避免双向编号碰撞。收到权限审批优先放行；无头驱动对齐完全访问并避开沙盒阻塞（`dsh` 设 `DSH_PERMISSION_MODE=danger-full-access`，`codex` 设 `INITIAL_AGENT_MODE=agent-full-access`、关闭沙盒与自动审批并双通道透传 `PLAYWRIGHT_BROWSERS_PATH`），工作区边界统一由 `resolveInside` 把关。
2. **四层异常自愈与超时保护（`turn-runner.mjs` + `client.mjs` + `env/config.mjs`）**
   - 僵尸会话锁自愈（三次退避仍忙则重启子进程并带原 `cwd` 执行 `session/resume` 挂载原会话）；
   - 上游流闪断指数退避续跑（`2s` / `5s`，最多 2 次）；
   - 半途停摆或误输出文本工具标记（`<｜DSML｜`、`<function=…>`）时自动同会话追问（最多 2 次）；
   - 无工具静默（4 分钟）、挂起工具（5 分钟）与总时长（2 小时）软硬双阶段超时（先 `session/cancel` 给 15 秒宽限，再 `killTree` 整树回收），30 分钟强杀满 3 次自动熔断为 `unstable`。
3. **实时阶段追踪与崩溃对账**
   `RunTracker` 与 `RunLog.tail` 持续追踪 `idleMs`、当前阶段、未闭合工具挂起时长与最近 40 条工具轨迹；`journal.jsonl` 异常重启时仅补写一次 `interrupted` 回执与会话提示，绝不后台静默重跑半成品编码任务。

---

## 五、数据目录布局

默认使用用户主目录下的 `~/.harness-bus`（可通过 `AGENTD_DATA_DIR` 重定向，测试必须隔离指向临时目录）：

```
~/.harness-bus/
├─ agentd.endpoint.json          客户端发现当前守护进程端点与 PID
├─ global/                       设备级共享配置（删单个项目不影响）
│   ├─ providers.json            全局第三方供应商配置（接口查询仅回显尾号掩码 keyHint）
│   ├─ presets.json              用户自定义或覆写的场景预设
│   ├─ templates/                用户自定义、覆写或删除标记的角色模板（内置模板目录严格只读）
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
    ├─ reports.json              待投递至内置调度器的后台回报清单
    ├─ results/                  超 3000 字长回复的完整原文归档（按项目滚动保留最新 200 份）
    ├─ handoffs/<执行者>/        人工确认后的会话交接文档归档
    ├─ rules/ & provider-config/ 每次启动按需重写的进程级规则与供应商临时配置
    └─ runs/                     单次运行的流式文本日志（超 14 天自动清理）
```
