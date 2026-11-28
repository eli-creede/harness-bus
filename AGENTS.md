# AGENTS.md — Harness Bus 工程与审核规则

本文件是仓库级 Harness 工程规则（适用于 Antigravity、Claude Code、Codex、Kimi Code、OpenCode、DeepSeek Harness、MiniMax Code、pi 等编码代理）。所有由 AI 生成或修改的代码、配置、测试与文档，在生成与自审阶段均须严格遵守本规则。

---

## 1. 架构与模块分层硬约束

仓库采用 npm workspaces 单仓五包结构（`@harness-bus/*`），职责与依赖方向受 `packages/agentd/test/unit/layers-test.mjs` 与 `ops-test.mjs` 静态门禁保护，任何越界导入均视为违规：

1. **`packages/drivers`（零依赖驱动层）**
   - 八款外部 CLI（`mcode`、`dsh`、`opencode`、`claude`、`codex`、`pi`、`kimi`、`agy`）各独立一个文件，仅通过 `packages/drivers/index.mjs` 唯一入口导出。
   - 严禁导入仓库内任何其他包；执行者池只能查询驱动声明的 `capabilities` 与钩子，严禁在池或守护进程代码中硬编码判断具体 CLI 名称。
2. **`packages/agentd`（核心调度守护进程与跨端 MCP 总线）**
   - `core/` 按职责划分为 `base`、`records`、`prompts`、`pi`、`pool`、`specs`、`dispatcher`、`projects` **八组**，**每组有且仅有 `index.mjs` 一个重导出入口**，组外代码严禁绕过 `index.mjs` 直接导入组内私有文件。
   - `core/` 内部严格保持单向依赖（如 `core/base` 零内部依赖），严禁反向导入 `daemon/`、`client/`、`mcp/`、`extension/` 或 `pi-adapter/`。
   - `daemon/` 操作模块（`ops/` 下七个领域文件）之间严禁相互导入，且任何外部目录严禁直接导入 `daemon/`；业务规则统一收敛在 `agentd` 内。
   - `mcp/`（标准输入输出跨客户端总线服务与全局挂载器）零第三方运行时依赖，仅允许通过 `client/index.mjs` 与守护进程通信及调用 `core/records/index.mjs` 裁剪输出，调用的操作名受 `ops-test.mjs` 静态核验。
3. **`packages/preflight`（环境预检与工具链安装）**
   - 运行在守护进程之外，与 `agentd` 仅通过清单文件（`clis.json`）交互；未显式传入 `--yes` 时只做只读探测，不得写入或改动宿主环境。
4. **`packages/backend`（HTTP + SSE 薄网关）**
   - 仅作为 `@harness-bus/agentd/client` 的客户端做路由映射、请求头安全拦截与 SSE 事件转发，严禁在网关层编写调度或状态机业务逻辑。
5. **`packages/web`（React + Vite 看板）**
   - 仅通过 `/api` 与网关通信，严禁直接读写后端数据目录，前端源码禁止引入未过滤的原始 HTML 注入汇点。

---

## 2. 编码、测试与提交约定

- **语言与模块规范**：后端、守护进程与 MCP 服务统一使用 Node.js 原生 ESM（`.mjs`），前端与扩展使用 TypeScript（`.ts` / `.tsx`）；优先使用 Node 内置模块，非必要不引入第三方运行时依赖。
- **测试隔离原则**：回归测试必须通过隔离数据目录（`AGENTD_DATA_DIR` / `packages/agentd/scripts/run-isolated.mjs`）在私有守护进程与临时 `HOME` 目录上执行，严禁污染开发者正在运行的共享 `data/` 目录或宿主客户端配置。
- **命名与提交规范**：提交信息采用 Conventional Commits 格式（如 `feat(agentd): ...`、`fix(drivers,agentd): ...`、`test(backend): ...`、`docs: ...`）；安全与缺陷修复提交须在说明中注明对应的核查项编号。
- **主干准入红线**：未经「AI 自审 + 脚本门禁 + 交叉评审」流程确认的 AI 原生代码，严禁直接合入 `main` 分支。评审维度与三分法判定见 `reports/code-review.md`。

---

## 3. AI 生成代码核查清单（七类核查问题与检查手段）

AI 生成初稿后、提交评审前，必须对照以下七类清单逐项核查。每一类均绑定自动化脚本或规约断言，不允许以「看着没问题」代替可验证判据：

| 核查类 | 具体核查问题 | 检查手段 | 可观测判据 |
| --- | --- | --- | --- |
| **1. 接口入口** | 参数必填项与类型是否校验？是否拦截非本地 `Host` 与跨站 `Origin`？调用方身份（如 `caller: "dispatcher"` 或跨端受管代理 `callerAgent`）是否校验作用域与嵌套深度？返回体是否剔除了内部敏感字段？ | 脚本：`packages/backend/test/api-test.mjs` + `packages/agentd/test/unit/ops-test.mjs` + `mcp-server-test.mjs` | 缺失必填参数返回 `400`；未知路由返回 `404`；非本地 `Host` 或跨站写请求返回 `403`；跨项目访问、超深度嵌套与自环委托一律拒绝 |
| **2. 业务逻辑** | 任务派发、免建项委托、多路并发、排队取消、原地换型、会话切换与上下文交接状态流转是否完整？分层依赖是否破坏单向图？ | AI 自审（对照 `ARCHITECTURE.md`）+ 脚本：`packages/agentd/test/unit/layers-test.mjs`、`mcp-server-test.mjs`、`presets-test.mjs` 及队列/会话单测 | `layers-test.mjs` 越界为 `0`；状态流转各分支均有对应用例且退出码为 `0` |
| **3. 数据库与持久化** | 多步配置与状态落盘是否采用临时文件加原子重命名或预写日志（`journal.mjs`）对账？并发创建实例/工作区是否有互斥与唯一键保护？增量读取是否走顺序游标（`afterSeq`）？ | 脚本：`packages/agentd/test/unit/data-layout-test.mjs`、`packages/agentd/test/live/interrupted-test.mjs`、`transcript-test.mjs` | 重复创建同名实例稳定返回 `400`；守护进程异常终止重启后在途任务准确识别为 `interrupted`，无静默丢单或半截脏数据 |
| **4. 公共函数** | 进程树销毁、RPC 通信、模型目录转换、配置读写等公共逻辑是否收敛至 `core/base`、`core/pi` 或驱动公共模块而非跨文件复制？空值、超时与异常是否显式抛出？ | 脚本：`packages/agentd/test/unit/`、`packages/drivers/test/drivers-test.mjs`、`packages/preflight/test/preflight-test.mjs` | 公共模块无重复拷贝；边界值与空输入单测全绿 |
| **5. 错误处理** | 外部 CLI 启动失败、上游流闪断、僵尸会话死锁、工具卡死（stuck tool）、守护进程停机时是否有明确自愈或清理出口？报错信息是否避免泄漏隐私路径与密钥？ | 脚本：故障注入用例（`forced-stop-test.mjs`、`stuck-tool-test.mjs`、`nudge-test.mjs`、`start-retry-test.mjs`、`stop-guard-test.mjs`） | 闪断与僵尸锁可按上限退避续跑或重启重挂；卡死与超时触发强停及进程树回收；有在途任务时拒绝不安全重启 |
| **6. 安全** | 是否防范跨项目越权与目录穿越（`dir: '..'`）？是否拦截命令注入（如 `!` 前缀 API Key）？供应商与 MCP 密钥落盘及接口返回是否脱敏？依赖包高危漏洞与历史明文密钥是否清零？ | 脚本：`npm run check:security`（`scripts/check-security.mjs` + `security-audit-test.mjs` + `mcp-test.mjs`） | 未登记高危漏洞 `0` 条；历史/产物/日志明文密钥 `0` 命中；路径逃逸、`!` 注入、跨项目调用全部拦截；接口仅返回掩码提示 `keyHint` |
| **7. 性能** | 长对话与长回复是否支持游标分页与头尾裁剪（`reply.mjs` / `afterSeq`）？日志与巡检是否支持过滤思考噪声？执行者池是否有进程上限、启动锁与回执缓存？ | 脚本：`reply-test.mjs`、`compaction-test.mjs`、`stream-test.mjs` + 并发压测 `scripts/bench.mjs` | 进程池严格受 `maxProcesses` 限制，同类型并发启动互斥；20 并发回执检索 P95 `< 25 ms`，流式推送无阻塞 |

---

## 4. 历史踩坑沉淀的强制禁令（生成阶段即拦截）

以下十条禁令由多客户端实测故障与代码审计反哺沉淀，AI 生成或修改代码时必须无条件遵守：

1. **严禁吞掉会话切换错误**：切换或恢复会话（`session/resume`）必须携带工作目录 `cwd`；若底层 CLI 报错（已记录在内存 `live` 集合的活跃会话除外），必须立即中断并上抛错误，严禁忽略错误继续复用旧会话指针（会导致串会话答错内容）。
2. **严禁擅自解析或改写模型标识**：各家 CLI 的模型标识结构差异极大（扁平字符串、带编码前缀或 JSON 数组元组），模型值一律原样透传，嵌套分组选项仅通过 `describeModels()` 递归拍平展示。
3. **严禁路径越出项目根**：任何创建项目实例或指定执行目录的操作，必须经 `projects.resolveInside(projectRoot, dir)`（含真实符号链接解析）校验，拒绝 `..` 或绝对路径逃逸。
4. **严禁调度器越权操作宿主配置**：来自 `caller: "dispatcher"` 的内部调用必须经 `daemon/guard.mjs` 的 `scopeArgs` 与 `DISPATCHER_DENIED` 过滤，严禁调度器自行修改供应商密钥、变更实例目录或关闭守护进程，且所有越权拦截必须落盘写入 `audit.jsonl`。
5. **严禁回显任何明文凭证**：供应商 API Key、自定义 LLM 凭证与 MCP 环境变量密钥只写不读（状态查询只允许返回尾号掩码 `keyHint`；单测假密钥统一使用 `sk-test-` 前缀），且必须拒绝以 `!` 开头的密钥字符串以防子壳命令执行。
6. **子进程回收必须清理整棵进程树**：停止或强杀 CLI 实例时统一调用 `core/base` 的 `killTree`，防止在 Windows / POSIX 下残留孤儿孙进程占用端口与文件锁。
7. **崩溃中断的编码任务禁止后台静默自动重跑**：守护进程异常重启经 `journal.mjs` 对账发现未闭合任务时，只允许记入 `interrupted` 回执并向会话写入一次中断提示，交由用户或上层编排核实工作区后再决定是否重发，严禁后台自动重投覆盖半成品文件。
8. **双向 JSON-RPC 严禁未区分请求方法即匹配响应编号**：在双向标准输入输出通道（`transport.mjs`）中，客户端与子进程各自独立递增请求 `id`；凡携带 `method` 字段的入站帧（如 `session/request_permission`）必须优先进入入站请求或通知路由，仅当不含 `method` 时才允许匹配 `pending` 挂起表，防止编号重合引发吞包挂死。
9. **跨客户端全局挂载必须实施套娃深度与防环拦截**：守护进程拉起的执行者子进程必须注入 `HARNESS_BUS_MANAGED_AGENT` 标记；默认单跳（`maxDepth=1`）下对受管子进程返回空工具列表（零提示词开销、零递归），显式开启多跳时必须在 `daemon/ops/run.mjs` 校验最大深度并拒绝回调上游调用链实例。
10. **自定义供应商与无头沙盒配置须适配模型族与宿主特性**：生成第三方通道配置时须按模型族保留或推导思考兼容字段（如智谱 `thinkingFormat: "zai"`、深度求索 `thinkingFormat: "deepseek"`），严禁硬编码全局关闭思考导致强制自适应思考模型报错；Windows 下无头执行器应避开阻断命名管道与 Python `tempfile` 的低完整性交互容器（如 `dsh` 默认注入 `DSH_PERMISSION_MODE=danger-full-access`），目录边界统一由守护进程把关。
