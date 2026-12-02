# AI 生成代码审核标准与闭环记录

本文件合并定义 Harness Bus 对 AI 生成代码的准入规程、七类核查清单及四份真实发现问题的闭环审核记录，与根目录 [AGENTS.md](../AGENTS.md) 配套使用。

---

## 第一部分：审核标准与主干准入规程

### 0. 七类核查问题与自动化判据

| 核查类 | 具体核查问题 | 检查手段 | 可观测判据 |
| --- | --- | --- | --- |
| **1. 接口入口** | 参数必填项与类型是否校验？是否拦截非本地 `Host` 与跨站 `Origin`？调用方身份（`caller: "dispatcher"` / `callerAgent`）是否校验作用域与嵌套深度？返回体是否剔除敏感字段？ | `packages/backend/test/api-test.mjs`、`ops-test.mjs`、`mcp-server-test.mjs` | 缺必填参数返回 `400`；未知路由 `404`；非本地 `Host` / 跨站写请求 `403`；越权、超深度与自环委托一律拒绝 |
| **2. 业务逻辑** | 任务派发、免建项委托、多路并发、排队取消、原地换型、会话切换与交接状态流转是否完整？分层依赖是否破坏单向图？ | 对照 `ARCHITECTURE.md` + `layers-test.mjs`、`mcp-server-test.mjs`、`presets-test.mjs` 及队列/会话单测 | `layers-test.mjs` 越界为 `0`；状态流转各分支全绿 |
| **3. 数据库与持久化** | 配置与状态落盘是否复用 `core/base/fs.mjs` 原子写盘或预写日志（`journal.mjs`）对账？并发创建是否有全局锁与唯一键保护？增量读取是否走顺序游标（`afterSeq`）？ | `atomic-fs-test.mjs`、`data-layout-test.mjs`、`mcp-server-test.mjs`、`interrupted-test.mjs`、`transcript-test.mjs` | 同名实例返回 `400`；多端并发不抢占；原子落盘零残余临时文件；崩溃重启准确记入 `interrupted` |
| **4. 公共函数** | 进程树销毁、RPC 通信、模型目录转换、配置读写等公共逻辑是否收敛至基础/公共模块而非跨文件复制？空值、超时与异常是否显式抛出？ | `packages/agentd/test/unit/`、`drivers-test.mjs`、`preflight-test.mjs` | 公共模块无重复拷贝；边界值与空输入单测全绿 |
| **5. 错误处理** | CLI 启动失败、流闪断、僵尸锁、工具卡死、守护进程停机是否有明确自愈或清理出口？报错是否避免泄漏路径与密钥？ | `forced-stop-test.mjs`、`stuck-tool-test.mjs`、`nudge-test.mjs`、`start-retry-test.mjs`、`stop-guard-test.mjs` | 闪断/僵尸锁按上限退避或重启重挂；卡死触发强停与进程树回收；有在途任务拒绝不安全重启 |
| **6. 安全** | 是否防范跨项目越权与目录穿越？是否拦截 `!` 前缀 API Key 命令注入？凭证落盘与返回是否脱敏？漏洞与明文密钥是否清零？ | `npm run check:security`（`check-security.mjs` + `security-audit-test.mjs` + `mcp-test.mjs`） | 未登记高危漏洞 `0` 条；历史/产物/日志明文密钥 `0` 命中；接口仅返回掩码 `keyHint` |
| **7. 性能** | 长对话与长回复是否支持游标分页与头尾裁剪（`reply.mjs` / `afterSeq`）？日志与巡检是否过滤思考噪声？进程池是否有上限、启动锁与回执缓存？ | `reply-test.mjs`、`compaction-test.mjs`、`stream-test.mjs`、`scripts/bench.mjs` | 严格受 `maxProcesses` 限制，同类型启动互斥；20 并发回执检索 P95 `< 25 ms` |

### 1. 三层核查分工

遵循「机器能判的交给机器，人工只聚焦机器给不出判据的语义与取舍」原则：

| 层级 | 执行主体 | 负责范围 | 交付产物 |
| --- | --- | --- | --- |
| **1. AI 自审** | Harness 按 `AGENTS.md` 执行 | 对照七类核查清单与分层约束逐段审查初稿，指出潜在并发、越权、失败出口与分层越界问题并附依据 | 审核闭环记录；共性缺陷反哺写入 `AGENTS.md` 第 4 节 |
| **2. 脚本门禁** | 自动化检查命令与 CI | 分层依赖检查、单元与隔离守护进程回归用例、网关安全反例、密钥泄漏扫描、依赖漏洞审计、并发压测 | 检查命令退出码（非 `0` 直接阻断合入）及基线/三查记录 |
| **3. 人工确认** | 组内交叉评审人 | 仅裁决机器无法自动判定的三类事项：业务意图合理性、跨包契约变更影响、故障恢复策略取舍 | 确认结论转化为新自动化用例或 `AGENTS.md` 新禁令，同类问题不再二次耗费人工 |

### 2. 高风险代码四步拆解法

审核涉及状态变更、进程控制、文件落盘与权限边界的代码时，必须按以下四步拆解：

1. **它想保证什么**：明确业务或系统不变量（如同一实例同时间只跑一轮任务、跨项目零越权、守护进程崩溃不丢在途记录）。
2. **它实际靠什么保证**：审视当前依赖机制（靠内存互斥锁、`guard.mjs` 入口校验，还是仅靠前端隐藏按钮）。
3. **什么情况下会失效**：推演并发穿插、进程强杀、网络闪断、编号重合或路径逃逸（`..`）时的边界表现。
4. **挡得住的改法**：替换为底层硬约束（唯一键检查、`journal.mjs` 预写日志启动对账、`resolveInside` 绝对路径收敛、网关与守护进程双层拦截），并补齐常驻反例测试。

### 3. 七维度评审表与三分法结论

每次合入评审逐项核对：**需求与规格覆盖率**、**架构与契约一致性**（`layers-test.mjs` 与 `ops-test.mjs` 全绿）、**失败路径覆盖**、**性能与资源边界**、**重复代码控制**、**安全与隐私合规**、**高风险场景核查**。

- **可用**：七个维度全部通过，自动化门禁全绿 → 准予合入 `main`。
- **待修改**：方向正确但存在边界漏判、分层越界或覆盖不足 → 列出位置修复并补测后重审。
- **风险无效**：存在跨项目越权、命令注入、明文密钥泄漏、并发数据错乱或偏离需求 → 直接打回重写。

---

## 第二部分：四份闭环代码审核记录

### 记录 #01（脚本门禁发现 · 并发队列收尾契约与句柄清理）

- **检查手段**：执行单元测试门禁 `npm --prefix packages/agentd run test:queue`（纳入 `npm run check` 总门禁）。
- **检查对象**：`packages/agentd/test/unit/queue-test.mjs` 对 `AcpClient` 并发排队取消后的收尾状态断言及 Windows 进程退出句柄清理。
- **判定依据**：取消排队任务并跑完后续队列后，`a.inflight === 0` 且等待队列为空，退出码须为 `0` 且不触发 Windows libuv `UV_HANDLE_CLOSING` 异常。
- **发现与闭环结果**：初跑为红——第 95 行仍引用队列重构前的旧私有字段 `a.queuedJobs.size` 抛出 `TypeError`，且末尾同步 `process.exit()` 偶发触发句柄未关闭异常；对齐公开方法 `a.waitingJobs().length === 0` 并改为设置 `process.exitCode` 自然排空事件循环后，26 项断言全绿常驻。

### 记录 #02（AI 自审发现 · 跨项目回执过滤与越权拒绝审计留痕）

- **检查手段**：加载 `AGENTS.md` 第 3 节「接口入口」与「安全」核查清单，对 `daemon/ops/system.mjs`、`daemon/guard.mjs`、`daemon/receipts.mjs` 逐段自审。
- **检查对象**：多项目并存时 `receipts` 查询是否按 `project` 单侧过滤；`guard.mjs` 拦截 `caller: "dispatcher"` 越权请求时是否落盘审计日志。
- **判定依据**：带 `project` 查询回执须 0 跨项目泄漏；回执须记录 `caller` 来源；越权拒绝须单行 JSON 落盘可查且审计查询对 `dispatcher` 不可见。
- **发现与闭环结果**：自审报出 `system.mjs` 入口漏解构透传 `project` 参数（致返回全量项目回执）及越权拒绝无审计记录两处缺陷；补齐 `project` 透传、`caller` 字段、`data/global/audit.jsonl` 写入及 `DISPATCHER_DENIED` 黑名单，新增 `security-audit-test.mjs` 挂入 `npm run check:security` 常驻全绿。

### 记录 #03（AI 自审与压测脚本联合发现 · 回执检索全量同步读盘瓶颈）

- **检查手段**：对照 `AGENTS.md` 第 3 节「数据库与持久化」及「性能」清单审查 `daemon/receipts.mjs`，配合 `scripts/bench.mjs`（`VUS=20`）定量压测。
- **检查对象**：`readReceipts(limit, project)` 在千条历史回执下的同步磁盘读取阻塞及缓存一致性失效边界。
- **判定依据**：20 并发下回执检索 P95 应 `< 25 ms`、错误率 `0%`，且新写入立即可读、删除项目无残留脏读。
- **发现与闭环结果**：压测暴露原实现每次同步 `readFileSync` 并全量 `JSON.parse`，吞吐仅 `464.5 QPS`、P95 达 `61.34 ms`；引入基于 `statSync` `(size, mtimeMs)` 校验与 `appendReceipt` 写穿失效的项目级缓存后，复测吞吐升至 `2,465.0 QPS`（+430.7%），P95 降至 `15.71 ms`（-74.4%，见 [bench.md](bench.md)）。

### 记录 #04（人工确认业务语义 · 守护进程崩溃后在途编码任务的恢复取舍）

- **检查手段**：人工交叉复核 `core/records/journal.mjs` 与 `daemon/startup.mjs` 的异常中断恢复策略。
- **检查对象**：守护进程崩溃重启后，预写日志中有 `start` 无 `end` 的在途编码任务应否后台自动重投执行。
- **判定依据**：外部编码 CLI 在中断前可能已在项目目录写出半截代码，恢复策略不得造成工作区二次覆盖破坏，且状态须显式可见、幂等不重复。
- **发现与闭环结果**：人工裁决严禁静默自动重跑，确认为「启动单次对账写入 `interrupted` 回执 + 向会话写入一次中断提示 + 交由用户或调度器核实工作区后决定」；同步固化为 `AGENTS.md` 第 4 节第 7 条强制禁令并由 `interrupted-test.mjs` 常驻守卫。
