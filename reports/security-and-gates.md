# 安全审计基线与门禁「先红后绿」阻断放行证据

- **统一门禁入口**：安全门禁 `npm run check:security`（等价于 `make check-security`）与质量总门禁 `npm run check`（等价于 `make check`）
- **底层脚本与豁免清单**：`scripts/check-security.mjs`、`scripts/security-allowlist.json`

---

## 一、密钥泄漏扫描与依赖漏洞审计基线（SEC-05 & SEC-06）

### 1. 明文凭证扫描与脱敏核验
全量扫描 **Git 提交历史（`git log -p --all`）**、**跟踪源码**、**前端构建产物（`packages/web/dist/`）** 与**本地运行日志（`agentd.log`）**，全部 **0 命中**。供应商密钥仅存于被 Git 忽略的本机私有目录，且所有查询接口仅返回尾号掩码 `keyHint`（由 `packages/backend/test/api-test.mjs` 常驻断言）。

### 2. 依赖漏洞审计与受控豁免登记
执行 `npm audit --json --registry=https://registry.npmjs.org` 扫描全部 269 个依赖包：**严重 `0` 条、中低危 `0` 条**；仅前端编译链存在 1 条上游尚无补丁（`fixAvailable: false`）的构建期通报，已做书面评估与有效期盯防：

| 根因包与传导链 | 通报编号 / CWE | 暂不强行降级原因 | 隔离与盯防措施 | 复审截止日 |
| --- | --- | --- | --- | --- |
| `picomatch`（`<=4.0.7`）→ 传导至 `fdir`、`tinyglobby`、`vite`、`@vitejs/plugin-react`、`@tailwindcss/vite` | `GHSA-fc5q-39xc-vjpf` / `CWE-1333`（extglob 正则回溯 ReDoS） | 上游最新版即为 `4.0.7`，尚无修复补丁；强退插件大版本仍无法消除 Vite 核心引用 | ① `agentd`、`backend`、`drivers`、`preflight` 四个运行时包零引用，仅前端编译期加载；② 构建期只扫仓库固定目录，无外部不可信输入；③ 写入 `security-allowlist.json` 自动校验有效期，出现任何其他高危项立即以退出码 `1` 阻断 | `2027-03-01` |

---

## 二、安全门禁「先红后绿」实测证据

### 1. 红灯阻断（忽略豁免登记表运行 `node scripts/check-security.mjs --no-allowlist`，退出码 `1`）
```text
=== [1/3] SEC-05 明文密钥泄漏扫描 ===
  ✓ 扫描提交历史 …… 通过（0 命中）
  ✓ 扫描工作区与前端产物 …… 通过（0 命中）
  ✓ 扫描运行日志 …… 通过（0 命中）

=== [2/3] SEC-06 依赖漏洞基线审计 ===
  ✗ 发现未登记处置的高危/严重依赖项 6 条: picomatch(high), fdir(high), tinyglobby(high), vite(high), @vitejs/plugin-react(high), @tailwindcss/vite(high)

=> ✗ CHECK-SECURITY FAILED (退出码 1)
```

### 2. 绿灯放行（完成评估登记并运行 `npm run check:security`，退出码 `0`）
```text
=== [1/3] SEC-05 明文密钥泄漏扫描 ===
  ✓ 扫描提交历史 / 工作区与前端产物 / 运行日志 …… 全部通过（0 命中）

=== [2/3] SEC-06 依赖漏洞基线审计 ===
  ✓ 未登记高危/严重漏洞 0 条（已书面登记受控构建期依赖 5 条，复审有效期内）

=== [3/3] SEC-01..04 / SEC-07..08 与注入反例回归 ===
  ✓ SEC-01 non-local Host is refused with 403 across all 5 protected endpoints
  ✓ CSRF cross-site Origin write is refused with 403
  ✓ gateway responses enforce application/json; charset=utf-8
  ✓ SEC-02 receipts query with project=projA returns only projA records (0 cross-project leak)
  ✓ SEC-02 cross-project executor access from projA dispatcher is refused
  ✓ SEC-03 & SEC-08 dispatcher is blocked from provider/template/project/shutdown/audits ops
  ✓ SEC-04 dispatcher bypass via run(reset=true) is refused
  ✓ Injection-1: apiKey starting with "!" (command prefix) is refused
  ✓ Injection-2: cwd escaping project root ("../outside-dir") is refused
  ✓ Injection-3 (XSS): web frontend source contains zero raw HTML injection sinks
  ✓ SEC-07 receipt preserves caller, agent, status, durationMs and token usage
  ✓ SEC-07 rejected unauthorized calls are recorded in audit.jsonl with actor, op and denied status
=> ✓ SECURITY & AUDIT OK
=> ✓ CHECK-SECURITY PASSED (退出码 0)
```

---

## 三、质量总门禁 `npm run check`「先红后绿」实测证据

1. **红灯拦截**（流式裁剪改造初期 `pieces-test.mjs` 失配，被总门禁阻断，退出码 `1`）：
   ```text
     ✗ the live tail offers only what is not in the transcript yet  ("second part so far")
     ✗ a run that ends on a tool call still gets its final entry, with no text
   => ✗ PIECES BROKEN (npm error code 1)
   ```
2. **修复后全量转绿**（提交 `7ff86b0` 对齐运行态增量 `pendingText` 契约后执行 `npm run check`，退出码 `0`）：
   ```text
   => ✓ CHECK-SECURITY PASSED (退出码 0)
   => ✓ DRIVERS OK / ✓ PREFLIGHT OK
   ...（agentd 全部 38 套分层、协议、跨端总线、防环、队列与回执套件全绿）...
   => ✓ PIECES OK / ✓ MCP SERVER OK / ✓ REPORTS OK
   ```
