# Harness Bus

**跨客户端编码代理互调总线与多场景协同编排系统。**

把八款异构编码客户端（Claude Code、Codex、DeepSeek Harness、Kimi Code、MiniMax Code、OpenCode、Pi、Google Antigravity）统一接入同一个本地常驻守护进程池：既能作为**跨端 MCP 总线**让任意客户端在任意目录一句话直调或并发会审其他客户端，也能通过**可视化看板与多场景预设**编排软件研发、多智能体竞技场、媒体工坊与评测基准进化，并可按需接入 [SpecLock Core](https://github.com/leaveWhite9088/speclock-core) 实施锁定规格与独立测试验收门禁。

```mermaid
flowchart TB
  subgraph Clients["三大接入面（共享同一套常驻池与实时状态）"]
    MCP["任意外部 CLI（Antigravity / Claude / Codex / Kimi / OpenCode / Pi）<br/>挂载 harness-bus MCP（精简 7 工具 / 完整 20 工具）"]
    WEB["Web 实时看板（React + Vite）<br/>── /api + SSE ──► HTTP 薄网关"]
    DISP["项目内置调度器（pi RPC + agent-router 扩展）"]
  end

  MCP -->|"stdio JSON-RPC ──► client"| AGENTD
  WEB -->|"client"| AGENTD
  DISP -->|"client"| AGENTD

  subgraph AGENTD["agentd 单例常驻守护进程（会话持久化 · 供应商热注入 · 预写日志对账 · 断连与死锁自愈 · 防套娃防环）"]
    POOL["执行者连接池（AcpClient × 项目席位）"]
  end

  POOL --> C1["Claude Code"]
  POOL --> C2["OpenAI Codex"]
  POOL --> C3["DeepSeek Harness"]
  POOL --> C4["Kimi Code"]
  POOL --> C5["MiniMax Code"]
  POOL --> C6["OpenCode"]
  POOL --> C7["Pi"]
  POOL --> C8["Antigravity"]
```

---

## 核心特性

1. **每个模型跑在自己原生的 Harness 里，一套供应商全局复用**
   MiniMax 用 `mcode`，DeepSeek 用 `dsh`，Kimi 用 `kimi`，Claude 用 `claude`，GPT 用 `codex`，Gemini 用 `agy`，外加多模型通用的 `opencode` 与 `pi`。配置一次第三方兼容供应商地址与密钥（密钥只写不回显），自动按模型族适配思考格式参数（如智谱 `zai`、深度求索 `deepseek`）并注入各客户端，互不污染本地原生登录态。
2. **厚服务层跨客户端互调总线（免建项一步委托 & 多路并发）**
   一键将 `harness-bus` 挂载到本机已安装的各款客户端后，在任意目录都能直接用 `agent_delegate` 单发/续聊任意其他客户端，或用 `agent_fanout` 同时拉起多路客户端与模型并行会审、同题竞技。服务层自动按目录纳管工作区、匹配供应商、复用或扩容空闲席位，并通过受管进程身份标记（`HARNESS_BUS_MANAGED_AGENT`）与调用链防环机制根绝递归套娃死锁。
3. **长任务高可靠自愈与细粒度可观测**
   内置上游流式闪断指数退避自动续跑、僵尸会话锁（“上一轮仍在进行中”）子进程重启原位重挂、双向 JSON-RPC 审批帧防碰撞放行与未闭合工具卡死保护；支持零轮询延迟的多任务事件等待（`agent_wait_any`）、项目全局总览（`agent_overview`）以及过滤长篇思考噪声的工具轨迹模式（`agent_tail`）。
4. **四套内置场景预设 + 十八个即插即用角色模板 + 可选规格锁门禁**
   - **软件研发（`software-dev`）**：业务分析、产品经理、前后端/数据开发、独立测试、规格审查员，可选接入 SpecLock Core 实现「需求审核单 → 用户批准 → 并行实现 → 独立验收」严密闭环。
   - **多智能体竞技场（`multi-agent-arena`）**：多选手同题盲测与裁判横向对比。
   - **媒体工坊（`media-studio`）**：调研、撰稿、分镜、动画与审校流水线。
   - **评测基准进化（`benchmark-evolution`）**：基准架构师、受测选手、盲评主审官、换代清场员四角色代际演进闭环。

---

## 快速上手

前置环境：[Node.js](https://nodejs.org)（v22+），以及本机已安装并登录的任意一款或多款编码 CLI。

### 方式一：跨客户端一键全局挂载（在任意 CLI 中互调其他 CLI）

```powershell
npm install                # 建立本地 workspaces 链接（核心运行时零第三方依赖）
npm run preflight          # 只读探测本机已安装的 CLI 与版本
npm run mcp:install        # 一键将 harness-bus 幂等挂载到本机已检测到的全部客户端（默认精简 7 工具）
npm run mcp:status         # 查看六端（Antigravity / Claude / Codex / Kimi / OpenCode / Pi）挂载状态
```

> 如需在所有客户端暴露包含项目/实例/会话精细编排在内的完整 20 项工具，执行 `npm run mcp:install:full`；卸载执行 `npm run mcp:uninstall`。守护进程在首次工具调用时按需后台自启，无需手工常驻终端。

| 暴露模式 | 工具数 | 包含工具 | 适用场景 |
| --- | --- | --- | --- |
| **精简互调（`--mode lite`）** | 7 | `agent_catalog`、`agent_delegate`、`agent_fanout`、`agent_overview`、`agent_wait_any`、`agent_tail`、`agent_queue` | 日常挂载至各款 CLI 随手跨端委托、并发审查、查进度与强停，极省上下文 |
| **完整编排（`--mode full`）** | 20 | 精简模式全部工具 + 项目创建/停机、实例增删改与原地换型、探针预检、会话新建/切换/重命名/换代清理、底层 `agent_run` | 评测总控、多阶段自动化流水线与精细工作区席位管理 |

### 方式二：启动 Web 可视化看板（或容器化一键拉起）

```powershell
npm run backend            # 终端 1：HTTP + SSE 网关（http://127.0.0.1:8787），自动拉起 agentd
npm run web                # 终端 2：Web 看板，浏览器访问 http://127.0.0.1:5234
```

也可以通过 Docker Compose 按健康探针顺序一键启动守护进程、网关与看板（浏览器访问 `http://127.0.0.1:8080`）：

```powershell
docker compose up -d --wait
```

如需启用可选的 SpecLock Core 规格库门禁（需本机装有 `git` 与 `uv`），执行一次初始化即可由守护进程按需托管启停：

```powershell
npm run preflight -- core --yes
```

---

## 仓库结构与质量门禁

仓库采用 npm workspaces 单仓五包架构，模块边界由静态分层测试硬性守卫：

| 包路径 | 职责说明 |
| --- | --- |
| `packages/drivers` | 零依赖 CLI 驱动层（8 款 CLI 各自独立成文：启动命令、规则注入通道、自定义供应商映射、会话旁路解析） |
| `packages/preflight` | 独立于守护进程的环境只读探测、CLI 行为探针与工具链清单生成 |
| `packages/agentd` | 核心调度守护进程（`core/` 八组单向分层、`daemon/` 81 项操作、跨端 `mcp/` 总线服务、内置调度器 `extension/` 与 `pi-adapter/`） |
| `packages/backend` | 本地安全拦截（`Host` / `Origin`）与 HTTP + SSE 薄网关 |
| `packages/web` | React + TypeScript + Vite 实时多智能体协同看板 |

常用开发与门禁校验命令（本地与 GitHub Actions CI 完全同源）：

```powershell
npm run check:security     # 安全门禁（等价于 make check-security：历史/产物/日志密钥扫描 + 依赖审计 + 越权与注入反例）
npm run check              # 质量总门禁（等价于 make check：安全门禁 + drivers + preflight + agentd 全量 38 套单元与契约回归）
npm run bench              # 隔离守护进程与网关 20 并发压测（输出 QPS、P50/P95 延迟与错误率）
npm test                   # 在隔离私有守护进程上运行完整端到端回归，绝不污染本地 data/ 目录
npm run restart-daemon     # 热重启本地守护进程（若检测到在途运行任务会自动拒绝保护现场）
```

## 核心工程文档

| 文档 | 内容 |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 架构设计、八组核心分层、双向协议映射、自愈机制与跨客户端总线防环细节 |
| [AGENTS.md](AGENTS.md) | 仓库级 AI 编码规则、模块单向依赖红线、七类代码核查清单与十条历史踩坑强制禁令 |
| [reports/report.md](reports/report.md) | 课程工程治理总报告及代码评审、高风险三查、安全门禁、性能压测与运维交付支撑记录 |
