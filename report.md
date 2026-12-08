# 项目报告 · Harness Bus

- **项目**：Harness Bus——本地原生 AI 编程 Harness 运行时与协议协作总线（已发布公开 npm 包 `@leavewhite9088/harness-bus` v0.2.4）
- **成员与分工**（与 Git 提交历史 404 次提交、6 个版本标签完全对应）：
  - `leaveWhite9088`（核心架构、守护进程与交付——提交覆盖 `packages/agentd/`、`packages/drivers/`、`packages/backend/`、`packages/web/`、`scripts/`、`docker/`、`.github/workflows/` 及 `AGENTS.md` / `ARCHITECTURE.md` / `reports/`）
  - `lilcreed789`（命令行参数守卫与登录态探测协作——提交集中在 PR #33 `adbbd58` 与 PR #35 `d5a444f`，涵盖 `packages/agentd/cli/`、`packages/drivers/` 与 `packages/agentd/test/unit/cli-arg-guard-test.mjs`、`auth-probe-test.mjs`）
  - `myw2333`（跨平台兼容与文档核查协作——对应提交历史跨平台验证与文档修订）
- **仓库地址**：`https://github.com/leaveWhite9088/harness-bus`（当前核验提交：`4780a73`，分支 `main`）
- **演示视频下载地址**：[百度网盘 · Harness_Bus_3分钟演示录屏.mp4](https://pan.baidu.com/s/1l1GyReq0ewSz2k4JvVI-qw?pwd=k2an)（链接：`https://pan.baidu.com/s/1l1GyReq0ewSz2k4JvVI-qw?pwd=k2an`，提取码：`k2an`）
- **使用的 Harness**：主力开发与多模型交叉审计使用 Claude Code、OpenAI Codex、DeepSeek Harness、Google Antigravity（并接入验证 11 款原生编程 Harness：`claude`、`codex`、`dsh`、`agy`、`kimi`、`mcode`、`opencode`、`pi`、`qoder`、`grok`、`stepcode`）
- **支撑记录目录**：`reports/`（评审记录 `review-01.md`～`review-04.md`、高风险三查 `risk-*.md`、门禁先红后绿 `gate-red-green.md`、安全基线 `security-baseline.md`、压测对比 `bench.md`、真实反馈 `feedback.md` 及全量质量台账 `report.md`）
- **提交日期**：2026-12-08

---

## 1. 一句话介绍

Harness Bus 面向同时使用多款原生 AI 编程 CLI 的开发者与工程团队，解决切窗口复制粘贴、会话一次性失忆、无头子进程挂死与多代理越权套娃问题：通过本地常驻守护进程统一托管 11 款原生编程工具的协议连接池与命名工作线，用户留在顺手的客户端内即可一句话调度多工具接力排障、并行交叉会审，并随时打开轻量仪表盘观测与人工接管。

---

## 2. AI 写了什么

本项目**全部业务代码、架构文档与大部分规约均由 AI 在工程规则约束下生成**。除业务代码与规约外，AI 生成并沉淀进仓库的工程产物逐项如下：

- **规则与架构手册**：`AGENTS.md`（模块分层红线、编码测试纪律、十条历史踩坑铁律与品牌视觉规范）、`ARCHITECTURE.md`（总体拓扑、单向依赖图与 39 项守护操作/30 条 API 契约）、`README.md`、`SETUP_FOR_AI.md`。
- **单元、契约与接口测试套件**：`packages/agentd/test/unit/`（**43 套**自动发现单测，含静态分层守卫 `layers-test.mjs`、全链路契约双向扫描 `ops-test.mjs`、零导入副作用守卫 `boot-purity-test.mjs` 与 32 项安全反例 `security-audit-test.mjs`）、`packages/drivers/test/drivers-test.mjs`、`packages/preflight/test/preflight-test.mjs`、`packages/backend/test/api-test.mjs`（**39 项**网关与安全头断言）、`packages/web/test/web.test.ts`（**9 项**前端单测）。
- **审核记录与高风险三查**：`reports/review-01.md`～`review-04.md`、`reports/risk-concurrency.md`、`reports/risk-transaction.md`、`reports/risk-authz.md`（完整 13 轮演进台账见 `reports/report.md`）。
- **安全门禁与压测脚本**：`scripts/check-security.mjs`、`scripts/security-allowlist.json`、`scripts/bench.mjs` 及实证报告 `reports/gate-red-green.md`、`reports/security-baseline.md`、`reports/bench.md`、`reports/feedback.md`。
- **验证命令编排、发包与容器 CI**：`Makefile`（`make check`、`make check-security`、`make bench`）、`package.json`、`scripts/release.mjs`、`scripts/build-release.mjs`、`docker/`（多阶段 `Dockerfile`、`docker-compose.yml`、`nginx.conf`）与 `.github/workflows/ci.yml`。

**七类核查清单**落点：`AGENTS.md`（第 1–3 节工程红线与十条铁律）及 `reports/report.md`（第 3.1 节），每类问题与自动化检查手段如下：

| 核查类 | 核查问题 | 检查手段与可观测判据 |
| --- | --- | --- |
| 接口入口 | 参数必填/未知参数校验、本地 `Host`/`Sec-Fetch-Site`/`X-Harness-Bus` 防护、受管代理令牌与白名单、响应脱敏 | 脚本：`packages/backend/test/api-test.mjs`、`ops-test.mjs`、`security-audit-test.mjs`、`cli-arg-guard-test.mjs`；缺参 400、跨站/非本地 403、30 路由/26 前端调用/39 守护操作 100% 对齐 |
| 业务逻辑 | 命名工作线 1:1 会话、忙碌态拒改配/拒重置、渠道解绑强制重选、核心单向依赖与零导入期副作用 | AI 自审对照 `ARCHITECTURE.md` + 脚本：`layers-test.mjs`、`boot-purity-test.mjs`、`threads-test.mjs`、`cli-test.mjs`；越界依赖与静态循环为 0 |
| 数据与持久化 | 原子写盘、预写日志崩溃对账、日志 5 MB 轮转与 512 KB 尾读、`daemon/` 零业务磁盘读写、`custom.md` 升级保留 | 脚本：`atomic-fs-test.mjs`、`data-layout-test.mjs`、`interrupted-recovery-test.mjs`、`layers-test.mjs`；崩溃重启仅记 `interrupted` 且零临时文件残留 |
| 公共函数 | 跨平台进程树销毁 `killTree`、二进制探测、长路径 Unix Socket 哈希、僵尸感知存活探针是否收敛 | 脚本：`packages/agentd/test/unit/`、`drivers-test.mjs`、`preflight-test.mjs`、`unix-socket-path-test.mjs`、`apfs-case-path-test.mjs`；边界输入与跨平台回归全绿 |
| 错误处理 | 启动重试、上游重连可见性与 `AGENTD_MAX_UPSTREAM_RETRIES` 熔断、静默卡死追问、双向 JSON-RPC `method` 优先分流 | 脚本：`forced-stop-test.mjs`、`stuck-tool-test.mjs`、`nudge-test.mjs`、`run-tracker-test.mjs`、`start-retry-test.mjs`、`acp-transport-test.mjs`；故障注入断言全绿 |
| 安全 | 跨工作区越权、受管代理提权/重置绕过、悬空符号链接逃逸、`!` 密钥注入、进程级渠道隔离、历史与产物明文密钥 | 脚本：`npm run check:security`（等价 `make check-security`）+ `security-audit-test.mjs`；未登记高危漏洞 0 条、历史/源码/产物/日志明文密钥 0 命中 |
| 性能 | 3000 字回复头尾裁剪、前端会话窗口切片、事件订阅去重、双 LRU 上限与高并发回执缓存 | 脚本：`reply-test.mjs`、`compaction-test.mjs`、`web.test.ts`、`scripts/bench.mjs`；20 并发压测错误率 0%、`GET /api/receipts` P95 `< 16 ms` |

---

## 3. 审核记录

全项目共完成 13 轮闭环审核（全量台账见 `reports/report.md` 第 3.2 节），以下四份典型评审按四要件独立归档（3 份由脚本门禁与 AI 自审/多模型并行交叉审计发现，仅第 4 份为机器无法判定的业务风险取舍，人工拍板后立即固化进规则与用例）：

| # | 用什么手段查 | 查了什么 | 怎么判的 | 结果与归档 |
| --- | --- | --- | --- | --- |
| 1 | 脚本门禁：`npm run check`（`queue-test.mjs`、`layers-test.mjs`、`ops-test.mjs`） | 并发排队取消收尾、核心单向分层与全链路操作契约 | 取消排空后 `inflight === 0`；越界/循环导入为 0；39 守护操作与 30 条 API 100% 匹配 | 暴露旧私有字段引用与 Windows 退出句柄异常，修复后转绿并常驻门禁。记录：`reports/review-01.md` |
| 2 | AI 自审 + 多模型并行交叉审计（Claude / Codex 独立只读审计，PR #2 & PR #28） | 主干 CLI、探活、事件重连、临时线程池回收与 Web 交互 | 逐项编写复现脚本，要求 18/18 缺陷复现全数转绿并固化回归 | 清零 `hbus tail/cancel` 误判、受管代理 3 处越权绕过、超 20 临时线程池回收及 Web 懒加载旧块 404 等缺陷。记录：`reports/review-02.md` |
| 3 | AI 自审对照 `AGENTS.md` 安全红线 + 脚本 `npm run check:security` | 多工作区回执隔离、受管子代理鉴权与外围总闸门 | 跨工作区泄漏为 0；无令牌/越权/符号链接逃逸 100% 拒绝并记入 `audit.jsonl` | 升级 `daemon/guard.mjs` 为一次性随机令牌哈希校验 + 19 项 fail-closed 白名单并补全 32 项常驻反例。记录：`reports/review-03.md` |
| 4 | 人工确认（需求与风险取舍） | 守护进程崩溃重启后，未闭合编码任务是否应自动后台重投 | 编码任务自带文件修改副作用，自动重投存在覆盖与重复执行风险 | 人工拍板严禁静默重跑，仅幂等记录 `interrupted` 回执；立即写入 `AGENTS.md` 铁律第 7 条并固化 `interrupted-recovery-test.mjs`。记录：`reports/review-04.md` |

---

## 4. 高风险三查

三条高风险核查全部固化为脚本用例并挂进 `npm run check`（`make check`），可随时一键复跑：

- **并发**（脚本：`queue-test.mjs`、`prompt-queue-test.mjs`、`start-retry-test.mjs`、`threads-test.mjs`）：核查同工作线并发串行排队、中途取消排队项、多路并发 `thread.resolve` / `fanout` 不重创工作区、以及嵌套深度（默认 `maxDepth=1`）与自环（`A -> B -> A`）拦截。判据：严格单飞、结束后 `inflight === 0`、无重复工作区、零孤儿线程。结果：全绿。记录：`reports/risk-concurrency.md`。
- **事务与崩溃一致性**（脚本：`interrupted-recovery-test.mjs`、`atomic-fs-test.mjs`、`stop-guard-test.mjs`、`data-layout-test.mjs`）：核查预写日志 `journal.jsonl` 崩溃对账、半截损坏 JSON 容错、二次重启幂等性、全仓原子写盘与在途任务停机/改配保护。判据：强杀后重启仅生成 1 条 `interrupted` 回执、二次重启不重复记账、原子写盘零临时文件残留。结果：全绿。记录：`reports/risk-transaction.md`。
- **权限隔离**（脚本：`npm run check:security` / `security-audit-test.mjs` 32 项断言）：核查非本地 `Host`/跨站写拦截、多工作区零越权、`daemon/guard.mjs` 一次性令牌与 19 项默认拒绝白名单、悬空符号链接防逃逸及拒绝事件写入 `audit.jsonl`。判据：32 项反例全部按预期拒绝（403/拒绝+审计）、跨工作区泄漏为 0、明文密钥扫描 0 命中。结果：全绿。记录：`reports/risk-authz.md`。

---

## 5. 门禁与演示

- **一键验证命令**（2026-12-08 提交 `4780a73` 实测全绿，退出码均为 `0`）：
  - 安全门禁：`npm run check:security`（等价 `make check-security`）——明文密钥 0 命中、高危/严重依赖 0 条、32 项安全反例全绿。
  - 质量总门禁：`npm run check`（等价 `make check`）——安全门禁 + `drivers` + `preflight` + **43/43** 核心单测全绿。
  - 前端与网关：`npm run release:check && npm run typecheck -w @harness-bus/web && npm test -w @harness-bus/web && npm test -w @harness-bus/backend`（14 处版本一致、类型检查 0 错、前端 9/9、后端 39/39 全绿）。
- **门禁「先红后绿」与 CI 流水线**：本地安全门禁红灯阻断转绿与云端 GitHub Actions（`.github/workflows/ci.yml`，累计 90+ 次运行，最新 Run `#90` 提交 `4780a73` 全绿）先红后绿全程证据归档在 `reports/gate-red-green.md` 与 `reports/security-baseline.md`；流水线包含多阶段 Docker 镜像构建、OCI `revision` 提交号标签断言、三服务 Compose 健康探针拉起及 `/api/health` 提交号反查。
- **观测告警与真实用户反馈**：`/api/metrics?format=prom` 暴露按执行者分组计数、P95 延迟与三段式告警（5 分钟内越权拒绝 `>= 3` 次或错误率 `> 5%` 置为 `FIRING`，故障注入实测通过）；开源仓库已获 64 Star 与外部社区 PR 贡献，7 项真实试用反馈闭环见 `reports/feedback.md`。
- **3 分钟演示录屏**：依次实跑 `npm run check:security`、`npm run check`、前后端测试与 `hbus doctor`，再现场演示命名工作线续聊、`hbus fanout` 多工具并行会审与 `hbus ui` 工程方格纸笔记本仪表盘观测接管。

---

## 6. 复盘

- **代价最大的一次性能返工**：历史回执查询 `GET /api/receipts` 与运行态轮询最初采用每次请求全量同步读盘 `receipts.jsonl` 逐行解析、每次轮询携带完整累积文本的直白实现；预置 1,200 条回执、20 并发压测下事件循环被阻塞，吞吐跌至 `464.5 QPS`、P95 升至 `61.34 ms`。返工将运行态轮询改为增量 `pendingText`，并在 `core/records/receipts.mjs` 引入按 `(size, mtimeMs)` 校验的写穿缓存（提交 `2ec6bd6`）；用同一脚本 `scripts/bench.mjs`（`VUS=20`）复测，吞吐升至 `2,465.0 QPS`（提升 **5.31 倍**）、P95 降至 `15.71 ms`（下降 **74.4%**），在当前提交 `4780a73` 复跑达 `5,602.4 QPS`、P95 `6.46 ms`、错误率 `0.00%`。完整前后对照与归因见 `reports/bench.md`。
- **最隐蔽的一次协议层返工**：多轮实战中发现无头 `dsh` 执行器前四次提权秒过、第五次永久挂死；溯源 `transport.mjs` 发现双向 JSON-RPC 各自递增 `id`，未先判断 `!msg.method` 导致入站权限请求编号撞上在途 `session/prompt` 被吞包。修复后严格 `method` 优先分流并固化为 `AGENTS.md` 铁律第 8、10 条及 `acp-transport-test.mjs` / `stuck-tool-test.mjs` 永久回归。
