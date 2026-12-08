# 高风险三查 · 权限隔离（跨工作区零越权、符号链接防逃逸与默认拒绝留痕）

- **核验日期与提交**：2026-12-08 · 提交 `4780a73`

## 四要件记录

- **用什么手段查**：安全门禁脚本 `npm run check:security`（等价 `make check-security`），核心由 `packages/agentd/test/unit/security-audit-test.mjs`（32 项权限与注入反例断言）与 `packages/backend/test/api-test.mjs`（39 项本地网关路由与安全头断言）自动执行。
- **查了什么**：
  1. 本地 HTTP 网关外层防护（SEC-01 & CSRF）：非本地 `Host`、跨站 `Sec-Fetch-Site`、非 JSON 写请求及缺失自定义头 `X-Harness-Bus: 1`；
  2. 多工作区隔离（SEC-02）：`wsA` 与 `wsB` 并存时，受管子代理查询回执、线程列表、健康状态、`provider.list` 占用 `usedBy` 与事件订阅是否存在跨工作区泄漏；
  3. 受管子代理默认拒绝与令牌鉴权（SEC-03 & SEC-08）：无令牌、错令牌、过期/已回收令牌、自提 `maxDepth=99`、修改已有工作线模型、借 `reset: true` 绕过 `thread.new` 禁用，以及调用 `provider.*`/`role.*`/`thread.remove`/`daemon.shutdown`/`audits` 等越权指令；
  4. 路径与凭证边界（Injection）：`../outside-dir` 逃逸、悬空符号链接/Windows 联接点逃逸工作区根、`!` 前缀 API Key 命令注入、复用已存 API Key 篡改不同 Origin 端点外带密钥、前端源码 XSS 原始 HTML 汇点；
  5. 审计与告警联动（SEC-07）：所有越权拒绝写入 `~/.harness-bus/global/audit.jsonl`（隔离目录），连续越权触发三段式告警进入 `FIRING` 状态。
- **怎么判的**：
  1. 非本地 `Host` 与跨站写一律 `403`、非 JSON 写 `415`；
  2. 多工作区查询跨工作区泄漏条数为 `0`，无令牌/错令牌/越权与悬空符号链接越界 100% 拒绝；
  3. 越权拒绝 100% 单行 JSON 落盘 `audit.jsonl`（含操作人、操作类型与拒绝状态），连续越权触发 `/api/metrics` 返回 `system_alert_firing 1`。
- **结果**：32 项安全与审计反例断言全部通过（全绿，退出码 `0`）。

## 可原样复跑命令与实测输出

```bash
npm run check:security
# 或直接运行单测套件：
node packages/agentd/test/unit/security-audit-test.mjs
```

```text
=== security & audit ===
  ✓ SEC-01 non-local Host is refused with 403 across all 5 protected endpoints
  ✓ CSRF cross-site Origin write is refused with 403
  ✓ SEC-02 receipts query scoped by workspace returns only that workspace records (0 cross-workspace leak)
  ✓ SEC-03 & SEC-08 managed child agent is blocked from provider/role/thread-resolve/thread-delete/shutdown/audits ops
  ✓ Injection-1: apiKey starting with "!" (command prefix) is refused
  ✓ Hardening #2: reusing stored API key refuses different endpoint origin on discover/save while allowing same-origin endpoints
  ✓ Injection-2: cwd escaping workspace root ("../outside-dir") is refused
  ✓ Gate 2a: managed token attests identity, blocks tokenless/mismatched/invalid/revoked requests, and never leaks callerToken
  ✓ Gate 2d: refused managed run/fanout creates zero orphan threads and audits depth/cycle/mutate/idle-turn denials
  ✓ Gate 2f: managed child agent cannot bypass thread.new block via reset:true in run or fanout
  ✓ P0-5: dangling symlink/junction escaping workspace root is refused while in-workspace symlink stays allowed
  ✓ Injection-3 (XSS): web frontend source contains zero raw HTML injection sinks
  ✓ SEC-07 rejected unauthorized calls are recorded in audit.jsonl with actor, op and denied status
  ✓ Alerting: repeated unauthorized calls trigger 3-part alert into FIRING state with action

=> ✓ SECURITY & AUDIT OK
=> ✓ CHECK-SECURITY PASSED (退出码 0)
```
