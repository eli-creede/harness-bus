# 安全资产基线报告（SEC-05 密钥扫描 & SEC-06 依赖漏洞审计）

- **扫描日期**：2026-12-08
- **扫描提交**：`4780a73`（`main` 分支，v0.2.4）
- **一键常驻入口**：`npm run check:security`（等价 `make check-security`，底层脚本 `scripts/check-security.mjs` + `scripts/security-allowlist.json`）

---

## 一、SEC-05 明文密钥泄漏扫描

扫描范围覆盖四个位置：**全量 Git 提交历史（`git log -p --all`）**、**全部受跟踪工作区源码**、**前端构建产物（`packages/web/dist/`）**、**本机与隔离数据目录运行日志**。匹配规则涵盖厂商 `sk-` 密钥、Google `AIza` 密钥、GitHub Token、AWS `AKIA` 与 PEM 私钥。

- **实跑输出原文（2026-12-08）**：
  ```text
  === [1/3] SEC-05 明文密钥泄漏扫描 ===
    ✓ 扫描提交历史 …… 通过（0 命中）
    ✓ 扫描工作区与前端产物 …… 通过（0 命中）
    ✓ 扫描运行日志 …… 通过（0 命中）
  ```
- **凭证存放边界**：第三方供应商 API Key 仅存于用户主目录私有数据目录（`~/.harness-bus/global/`，可通过 `AGENTD_DATA_DIR` 覆盖），接口响应仅返回尾号掩码 `keyHint`；渠道注入严格限定为进程级隔离（`scope: 'process'`），绝不改写宿主全局配置。

---

## 二、SEC-06 依赖漏洞基线审计

- **运行时零第三方依赖边界**：四个核心运行时包（`@harness-bus/agentd`、`@harness-bus/backend`、`@harness-bus/drivers`、`@harness-bus/preflight`）均为原生 Node.js 22 ESM 实现，第三方运行时依赖数为 `0`；依赖审计主要覆盖前端构建与测试工具链。
- **实跑输出原文（2026-12-08）**：
  ```text
  === [2/3] SEC-06 依赖漏洞基线审计 ===
    ✓ 未登记高危/严重漏洞 0 条（已书面登记受控构建期依赖 0 条，复审有效期内）
  ```
- **受控离线回退登记表**（`scripts/security-allowlist.json`）：

| 根因包与传导链 | 通报编号 / CWE | 登记原因 | 隔离与降险措施 | 复审截止日 |
| --- | --- | --- | --- | --- |
| `picomatch`（`<=4.0.7`）→ `fdir`、`tinyglobby`、`vite`、`@vitejs/plugin-react`、`@tailwindcss/vite` | `GHSA-fc5q-39xc-vjpf` / `CWE-1333` | 历史登记时上游无补丁；保留为构建期受控离线回退基线 | 仅前端构建期加载、四运行时包零引用；构建只扫固定仓库目录无不可信输入；超期或新增未登记高危立即以退出码 `1` 阻断 | `2027-03-01` |

## 复测命令

```bash
npm run check:security
```
