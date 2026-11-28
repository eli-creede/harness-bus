# 容器可复现交付、CI 流水线、观测告警与试用反馈记录

本文件归档容器化一键启动、GitHub Actions 同源流水线、Prometheus 三段式告警以及真实多端试用反馈闭环。

---

## 一、多阶段容器构建与三服务就绪链

- **编排文件**：`Dockerfile`、`.dockerignore`、`docker-compose.yml`、`docker/nginx.conf`
- **构建与零密钥隔离**：`Stage 1 (web-builder)` 基于 `node:22-alpine` 编译静态前端产物；`Stage 2 (runtime)` 仅拷入零第三方运行时依赖的四个后端包与静态产物，以非特权用户 `node` 运行。`.dockerignore` 排除 `.git`、`.env*` 与本地 `data/`，凭证仅在运行期经环境变量或卷挂载注入。
- **Compose 健康探针依赖链**：`agentd`（`hello` 协议握手探针）→ `gateway`（`depends_on: service_healthy`，探针校验 `/api/health`）→ `web`（Nginx 非特权入口，统一在 `127.0.0.1:8080` 暴露看板与 `/api` 流式反代）。
- **干净环境一键启动命令**：
  ```bash
  GIT_SHA=$(git rev-parse --short HEAD) docker compose up -d --wait
  curl -fsS http://127.0.0.1:8080/api/health
  # 返回 {"agents":[],"ok":true,"gitSha":"<当前提交号>"}
  ```

---

## 二、持续集成流水线与提交号反查（`.github/workflows/ci.yml`）

每次推送 `main` 或发起 `pull_request` 自动顺序执行：① 全量历史检出（`fetch-depth: 0` 供历史密钥扫描）→ ② `make check` 质量总门禁 → ③ `make check-security` 安全门禁 → ④ 构建镜像写入 OCI 标签 `org.opencontainers.image.revision=${{ github.sha }}` → ⑤ `docker compose up -d --wait` 拉起整栈并断言 `/api/health` 返回的 `gitSha` 与当前提交号严格一致，同时校验 `/api/metrics?format=prom` 抓取正常。持久化字段演进（如 `receipts.jsonl` 新增 `caller`）统一采用向后兼容扩展步（Expand），读写双侧兼容历史存量记录。

---

## 三、运行观测指标与三段式告警验证

观测指标直接聚合自 `receipts.jsonl`、`audit.jsonl` 与执行者池实时队列（`GET /api/metrics` 与 `GET /api/metrics?format=prom`），由 `security-audit-test.mjs` 第 6 组断言常驻核验：

- **核心指标**：各执行者分状态计数 `agent_invocations_total{agent,status}`（错误率由失败数除以总数导出，不在上报侧冗余存储）、耗时分位数 `agent_invocation_p95_ms`、实时队列深度 `agent_queue_depth{agent}`、窗口越权拦截数 `security_audit_denied_recent`。
- **三段式告警规则**：最近 `5 分钟`（`windowSec=300`）内 `越权拒绝 >= 3 次` 或样本 `>= 5` 时 `任务错误率 > 5%` → `system_alert_firing` 置 `1`、状态切为 `FIRING`，并输出动作指引 `notify-maintainer: inspect /api/audits and /api/receipts`。
- **故障注入实测载荷**：连续重放跨项目越权调用后查询 `/api/metrics`，状态准确跳变为 `"state": "FIRING", "recentDenied": 7` 且 Prometheus 输出 `system_alert_firing 1`。

---

## 四、真实使用者与跨端编排试用反馈闭环

| 编号与场景 | 观察到的现象（期望 vs 实际） | 闭环去向（提交 / 常驻用例） |
| --- | --- | --- |
| **FB-01** 看板配置第三方自定义供应商 | 早期将「CLI 原生不支持自定义供应商」与「连通性失败」混同展示，易被误判为网络故障 | 提交 `0e6fd69` 拆分明确状态说明，在 `packages/backend/test/api-test.mjs` 固化 `prow.support` 断言 |
| **FB-02** 多项目并行查询历史回执 | 查询 `GET /api/receipts?project=demo-mall` 时混入了另一项目的回执条目 | 提交 `467348c` 修复 `system.mjs` 漏传 `project` 参数，写入 `security-audit-test.mjs` 常驻回归 |
| **FB-03** 移动端浏览长对话与千条回执 | 超长对话渲染发卡，且历史回执超千条后高频刷新延迟升至约 `60 ms` | 提交 `2834ea7` 限制单屏节点数；`2ec6bd6` 增加 `(size, mtimeMs)` 项目级回执缓存，P95 降至 `15.71 ms`（见 [bench.md](bench.md)） |
| **FB-04** 多模型并行跑长程评测基准 | 智谱自定义通道丢失思考格式断连、Kimi 异常停摆锁死会话、巡检只能定时轮询且思考噪声大 | 提交 `3f4c990`～`8fb2de2` 补齐思考格式推导、断连续跑与重启自愈（`nudge-test.mjs`），新增原地换型、`agent_wait_any`、`agent_overview`、`agent_tail` 降噪与 `agent_delegate` / `agent_fanout` 跨端总线（`mcp-server-test.mjs`） |
| **FB-05** Windows 下调用 `dsh` 多次提权 | 默认低完整性容器阻断命名管道与临时目录；前四次提权秒过，第五次提权永久卡死 | 定位到 `transport.mjs` 未先判 `!msg.method` 致双向 JSON-RPC 审批 `id` 与在途 `session/prompt` 重合吞包；修复分流顺序、为无头 `dsh` 默认注入免审批全权限并透出 `openToolMs`（固化于 `stuck-tool-test.mjs` 与 `AGENTS.md` 第 4 节） |
