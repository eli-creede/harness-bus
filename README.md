<p align="center">
  <img src="assets/logo.svg" width="140" alt="Harness Bus" />
</p>

<h1 align="center">Harness Bus</h1>

<p align="center">
  <strong>模型自己的 Harness，总是最适合自己的。</strong>
</p>

---

大多数多模型编排工具都在造一个通用外壳，把所有模型硬塞进去——代价是抹平了各家原生 Harness 针对自家模型深度打磨的工具链、提示词结构与交互习惯。

**Harness Bus** 选择了另一条路：**不替代任何原生客户端，而是把它们连成一条本地协同总线。** Claude 留在 Claude Code，GPT 留在 Codex，DeepSeek 留在 DeepSeek Harness，Kimi 留在 Kimi Code，MiniMax 留在 MiniMax Code，Gemini 留在 Antigravity，再以 OpenCode 与 Pi 承接更广泛的开放模型。你不再需要在「原生体验」与「多模型协同」之间二选一。

![核心理念：保留原生，总线互联](assets/philosophy.png)

## 轻总控，强执行

- **调度与执行分离，守住干净上下文与人的注意力**：调度器（或你手头的主 Agent）只管理解目标、拆解派活与汇总把关，不亲自下场淹没在代码与报错细节里。始终轻盈的上下文让长程任务不易跑偏，你也只需与单一入口对话，把注意力留给真正需要拍板的决策。
- **每个执行者都是完整的主代理会话**：执行者不是用完即弃的受限子代理，而是各自原生 Harness 中的一等主会话——需要提速时，执行者仍可在内部自由拉起原装子代理并行作业；同时每个主会话独立留档、随时可切入对话或交接上下文，兼顾效率上限与清晰管理。
- **一次配置，本地常驻**：第三方兼容渠道只需配置一次，即可透明注入多款客户端且不覆盖原账号；会话、产物与凭证全部留在本地，长任务断连可自动续跑。

![极简架构总览](assets/overview.png)

## 协作形态由你定义

- **总线即入口，随处协同**：一键挂载后，任意客户端都能成为总控台——无需切换窗口，在当前目录一句话即可委托另一款工具，或拉起多款异构客户端并行会审与对照。
- **高度可定制的协作拓扑**：角色、职责、工作目录、底层工具、模型与规则彼此解耦，可按需自由拼装与原地热替换。无论是即兴会审还是长周期流水线，协作形态完全由你定义；需要严密契约时，可按需接入 [SpecLock Core](https://github.com/leaveWhite9088/speclock-core) 引入规格审核与独立验收门禁。

![协作形态由你定义](assets/workflows.png)

## 上手

> **让你的 AI 帮你一键装好（推荐）**：把本仓库地址发给正在使用的 Claude Code、Codex、Antigravity 等编码代理，直接对它说：**“请按照 `SETUP_FOR_AI.md` 帮我检测本机环境并挂载 Harness Bus。”**

手动安装前置：[Node.js](https://nodejs.org)（22+）及本机已登录的任意一款或多款编码 CLI。

```powershell
npm install
npm run preflight          # 只读探测本机已安装的 CLI
```

**接入现有客户端（在任意 CLI 中互调其他 CLI）：**

```powershell
npm run mcp:install        # 精简版总线（完整编排用 mcp:install:full，卸载用 mcp:uninstall）
```

**启动可视化看板：**

```powershell
npm run backend            # 终端 1：本地服务
npm run web                # 终端 2：网页看板 http://127.0.0.1:5234（或 docker compose up -d --wait）
```

---

[AI 辅助安装指南](SETUP_FOR_AI.md) · [架构设计](ARCHITECTURE.md) · [工程规范](AGENTS.md) · [质量与安全验证报告](reports/report.md)
