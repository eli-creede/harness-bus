# 审核记录 02 · AI 自审与多模型并行交叉审计（18 项实虫清零与深度加固）

- **评审时间与对应 PR**：PR #2（`da20e78`）、PR #28（`f6a2256`）、PR #29–#31（`a2cde75`、`75ccd67`、`5dbb596`）
- **评审角色**：AI 自审（对照 `AGENTS.md` 与 `ARCHITECTURE.md`）+ 借助 Harness Bus 调度 Claude Code / OpenAI Codex 并行只读交叉审计

## 四要件记录

- **用什么手段查**：按 `AGENTS.md` 工程红线与 `ARCHITECTURE.md` 契约，以独立只读视角通过不同原生 Harness（Claude Code、Codex）对主干命令行、适配器探活、实时事件总线、进程池回收、Step Code 适配与 Web 前端开展多轮交叉审计，并要求每项发现附可独立复现的红灯用例。
- **查了什么**：
  1. `hbus tail` / `hbus cancel` 对真实 `jobId` 的匹配、`cli.effort` 传参顺序、`probe.mjs` 未捕获 Promise 拒绝；
  2. 受管子代理权限绕过点、事件回调回接与订阅去重、超过 20 条临时线程时的进程池与磁盘同步回收；
  3. Web 前端跨线程草稿串联、升级后懒加载旧块 404、Markdown 本地路径链接误开空白标签页、SSE 断线假死与主题色值散落问题；
  4. Step Code 独立二进制 RPC 适配与无头权限弹窗自动应答、`agent_settled.failure` 失败上报。
- **怎么判的**：
  1. 每条审计发现先写失败复现断言（先红），修复后断言全部转绿并固化入 `packages/agentd/test/unit/`、`packages/backend/test/api-test.mjs` 或 `packages/web/test/web.test.ts`；
  2. 合并前必须通过 GitHub Actions `CI & Delivery Gate` 全量门禁。
- **结果**：
  - PR #2 一次复现并清零 18/18 项实测缺陷；
  - PR #28–#31 补齐 Step Code 驱动、收口工程方格纸笔记本统一主题至 `packages/web/src/theme.css`、改为静态面板打包并给 `index.html` 加 `no-store` 防旧块 404、新增 `hardening-p0-test.mjs` / `hardening-batch2-test.mjs` / `hardening-batch3-test.mjs` / `stepcode-adapter-test.mjs` / `cli-arg-guard-test.mjs` 常驻回归；
  - 2026-12-08 提交 `4780a73` 全量回归 `43/43` 核心单测、`39/39` 后端接口、`9/9` 前端单测全绿。

## 可复跑命令

```bash
npm run check
npm run typecheck -w @harness-bus/web && npm test -w @harness-bus/web
npm test -w @harness-bus/backend
```
