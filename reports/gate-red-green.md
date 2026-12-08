# 门禁「先红后绿」全程证据与持续集成记录

- **核验日期与提交**：2026-12-08 · 当前主干提交 `4780a73`（GitHub Actions `CI & Delivery Gate` Run `#90`）
- **门禁入口**：本地与云端持续集成（`.github/workflows/ci.yml`）执行同一组命令：`npm run release:check`、`npm run check`（等价 `make check`，含 `npm run check:security` / `make check-security`）、`npm run typecheck -w @harness-bus/web`、`npm test -w @harness-bus/web`、`npm test -w @harness-bus/backend`。

---

## 一、安全门禁「先红后绿」实证（依赖漏洞基线阻断）

1. **红灯阻断**：在前端构建链曾依赖 `picomatch <= 4.0.7` 时，以忽略豁免登记表模式运行 `node scripts/check-security.mjs --no-allowlist`，门禁精准拦出 6 条传导高危漏洞并以退出码 `1` 阻断合入：
   ```text
   === [2/3] SEC-06 依赖漏洞基线审计 ===
     ✗ 发现未登记处置的高危/严重依赖项 6 条: picomatch(high), fdir(high), tinyglobby(high), vite(high), @vitejs/plugin-react(high), @tailwindcss/vite(high)
   => ✗ CHECK-SECURITY FAILED (退出码 1)
   ```
2. **处置与转绿**：隔离并书面登记构建期豁免至 `scripts/security-allowlist.json`，随后跟进上游依赖升级清零；2026-12-08 在提交 `4780a73` 实跑 `npm run check:security`，退出码 `0`：
   ```text
   === [1/3] SEC-05 明文密钥泄漏扫描 ===
     ✓ 扫描提交历史 …… 通过（0 命中）
     ✓ 扫描工作区与前端产物 …… 通过（0 命中）
     ✓ 扫描运行日志 …… 通过（0 命中）
   === [2/3] SEC-06 依赖漏洞基线审计 ===
     ✓ 未登记高危/严重漏洞 0 条（已书面登记受控构建期依赖 0 条，复审有效期内）
   === [3/3] SEC-01..04 / SEC-07..08 与注入反例回归 ===
   => ✓ SECURITY & AUDIT OK
   => ✓ CHECK-SECURITY PASSED (退出码 0)
   ```

---

## 二、本地单元与云端 CI「先红后绿」实证

1. **本地流式增量改造红灯拦截 → 转绿**：
   - **红灯**：将运行态流式轮询由全量文本改为增量 `pendingText` 时，`packages/agentd/test/unit/pieces-test.mjs` 立即报红（退出码 `1`），拦住契约失配。
   - **修复与转绿**：提交 `7ff86b0` 对齐运行态增量文本契约后复跑全绿。
2. **云端 GitHub Actions Linux 环境红灯拦截 → 转绿**：
   - **红灯**：架构重构推送至 GitHub Actions（Ubuntu runner）时，Run `#46877608923` 在无 `codex` 二进制的 Linux 环境下暴露并发预热时序竞态并阻断合入；后续 PR #10/#13/#20 亦在云端 Linux runner 暴露非 PID 1 下子进程变僵尸导致存活误判。
   - **修复与转绿**：提交 `e1da76f`、`7b73609` 修复跨平台 IPC 与确定性预热后 Run `#46900889451` 全栈转绿；PR #13（`fb855d2`）落地共享僵尸感知探针与 Docker Compose `init: true` 标配。
3. **当前主干全栈门禁与镜像反查验证（2026-12-08 · 提交 `4780a73`）**：
   - GitHub Actions `CI & Delivery Gate` Run `#90`（耗时 `2m 7s`）全绿通过：含全历史密钥扫描、`npm run release:check`、`npm run check`（43/43 核心单测）、Web 类型检查与 9 项单测、Backend 39 项测试、公开单包构建校验、多阶段 Docker 镜像 OCI 标签 `org.opencontainers.image.revision=4780a73...` 校验，以及 `docker compose -f docker/docker-compose.yml up -d --wait` 拉起三服务并校验 `/api/health` 返回一致 `gitSha`。

## 可原样复跑命令

```bash
npm run release:check
npm run check
npm run typecheck -w @harness-bus/web
npm test -w @harness-bus/web
npm test -w @harness-bus/backend
```
