# Harness Bus — AI 辅助安装与接入指南

> **适用对象**：受用户委托、负责在本机安装、配置并接入 Harness Bus 的编码代理（Claude Code、Codex、Antigravity、OpenCode、Kimi Code、Pi 等）。
> **如果你要修改本仓库源码或开发新功能**，请改为阅读 [AGENTS.md](AGENTS.md) 与 [ARCHITECTURE.md](ARCHITECTURE.md)。

---

## 执行前必守的四条红线

1. **严禁索要或记录明文凭证**：不要向用户索要任何 API Key、Token 或账号密码；不要把密钥写进聊天记录或临时脚本。第三方渠道配置与 CLI 账号登录一律交给用户在本地界面或自己的终端完成。
2. **先只读探测，再征求确认**：未获用户明确同意前，不要静默下载全局软件包，不要擅自安装缺失 CLI，不要直接运行会消耗额度的真实模型探针。
3. **固定安装路径**：`mcp:install` 会把本仓库内 `packages/agentd/mcp/server.mjs` 的**绝对路径**写入各客户端配置。若仓库位于 `/tmp`、系统临时目录或一次性下载目录，请先提醒用户移动到长期保留的目录后再安装。
4. **默认走最轻接入路径**：默认安装精简版 MCP 总线（`--mode lite`，仅暴露 7 个高频工具以节省宿主上下文）；仅在用户明确需要完整编排工具或可视化看板时再开启对应项。

---

## 标准安装流程（按顺序执行）

### 第 1 步：核查环境与目录位置

1. 检查本机 Node.js 版本（要求 **22+**）：
   ```bash
   node -v
   ```
   - 若版本低于 22 或未安装，**暂停执行**并提示用户先升级/安装 Node.js 22+。
2. 确认当前仓库路径为长期保留目录，若处于临时目录，提示用户确认是否移动后再继续。
3. 在仓库根目录安装依赖：
   ```bash
   npm install
   ```

### 第 2 步：只读体检本机已安装的原生 CLI

运行只读预检（不会修改本机任何配置或下载包）：
```bash
npm run preflight -- --json
```
若需人眼可读摘要，可同时运行 `npm run preflight`。

解析探测结果并向用户清晰汇报（支持的 8 款原生 Harness：`claude`、`codex`、`dsh`、`kimi`、`mcode`、`opencode`、`pi`、`agy`）：
- **已就绪**：本机已检测到哪些工具及版本；
- **缺失项**：哪些工具未安装；
- **至少需要 1 款可用 CLI**（建议 2 款及以上以发挥跨工具协同优势）。

**分支决策（询问用户确认后再执行）**：
- 若用户已有足够可用的 CLI：执行一次清单落盘，供守护进程读取：
  ```bash
  npm run preflight -- write
  ```
- 若用户希望补装缺失的 npm 封装类 CLI：征得用户明确同意后，执行（仅安装至 Harness Bus 隔离目录 `data/global/tools`，不污染宿主全局环境；可用 `--type` 指定）：
  ```bash
  npm run preflight -- install --yes --type <cli1,cli2>
  ```
  > 独立二进制类工具需由用户按对应官方方式安装，`preflight install` 会自动提示。
- 若用户需要严格规格验收门禁（SpecLock Core，**默认不需要**）：仅在用户明确提出时运行：
  ```bash
  npm run preflight -- core --yes
  ```

### 第 3 步：人工接力点 —— 账号登录与第三方渠道（如需要）

`preflight` 只检测工具是否存在，不代为登录。请向用户确认以下两件事，若需要操作则**暂停等待用户完成**：

1. **原生 CLI 登录状态**：提醒用户确保准备参与协作的原生 CLI 已在本机完成官方登录（如在独立终端运行对应登录命令完成浏览器授权）。
2. **第三方兼容渠道配置（可选）**：
   - 若用户希望通过第三方兼容 API 渠道统一驱动多款客户端（一次配置、跨端生效且不覆盖原账号），**切勿在聊天框收集密钥**；
   - 引导用户按第 5 步启动本地可视化看板，在看板的「供应商/渠道」设置页中自行录入并测试连通性。

### 第 4 步：一键挂载跨客户端 MCP 总线

1. 先查看当前挂载状态：
   ```bash
   npm run mcp:status
   ```
2. 向用户确认要接入的客户端范围与模式，然后执行挂载（原子写盘，自动保留用户原有配置与其他 MCP 服务）：
   - **推荐默认（精简模式，7 个高频工具，自动匹配本机已检测到的客户端）**：
     ```bash
     npm run mcp:install
     ```
   - **仅挂载指定客户端**（支持：`agy`、`claude`、`codex`、`kimi`、`opencode`、`pi`）：
     ```bash
     node packages/agentd/scripts/mcp-install.mjs --targets claude,codex
     ```
   - **完整编排模式（20 个精细工具，仅当用户明确要求精细管理项目/席位/会话时使用）**：
     ```bash
     npm run mcp:install:full
     ```
3. 再次运行 `npm run mcp:status`，确认目标客户端显示 `✓ mounted`。

### 第 5 步：可选 —— 启动本地可视化看板

若用户需要网页看板（用于配置第三方渠道、多角色长程协作、实时围观工具流或人工接管会话），告知用户以下任一启动方式（默认仅监听本地回环 `127.0.0.1`）：

- **本地双终端启动**：
  - 终端 1（HTTP + SSE 网关，默认端口 `8787`）：`npm run backend`
  - 终端 2（网页看板，默认 `http://127.0.0.1:5234`）：`npm run web`
- **或使用 Docker 一键启动**（默认 `http://127.0.0.1:8080`）：
  ```bash
  docker compose up -d --wait
  ```

> 仅使用“跨客户端 MCP 互调”时，**无需**常开看板，也不必手动启动守护进程——客户端调用 MCP 时会自动按需拉起后台常驻的 `agentd`。

### 第 6 步：连通性自检与交付收尾

1. 执行无副作用的守护进程握手自检（会自动拉起并校验 `agentd` 正常响应）：
   ```bash
   node -e "import('@harness-bus/agentd/client').then(m => m.connect()).then(c => c.call('hello')).then(r => { console.log(JSON.stringify(r)); process.exit(0); })"
   ```
   - 若返回包含守护进程信息的 JSON，说明本地总线已就绪。
   - 若用户希望进一步实测某款 CLI 的端到端真实模型调用，征得同意后可运行：
     ```bash
     npm run preflight -- probe --type <cli>
     ```
2. **向用户清晰交付最后两步动作**：
   - **重启宿主客户端**：提醒用户重开刚刚挂载的客户端（如 Claude Code、Codex、Antigravity 等），新加载的 `harness-bus` MCP 服务才会生效。
   - **给出立即可试的第一句指令**：例如建议用户重启后直接发送：
     > “先查一下 Harness Bus 当前有哪些可用的本地工具，然后帮我叫另一个工具快速看一眼当前项目结构。”

---

## 常见故障自愈速查

| 现象 | 排查与处理方式 |
| --- | --- |
| 重启客户端后看不到 `harness-bus` 工具 | 运行 `npm run mcp:status` 检查对应客户端是否已显示 `✓ mounted`；若曾移动仓库目录，重新执行 `npm run mcp:install` 刷新路径。 |
| 守护进程连接异常或更新代码后行为未刷新 | 查看最近日志：`npm run daemon:log -w @harness-bus/agentd`；热重启守护进程：`npm run restart-daemon`。 |
| 某款 CLI 派活报未认证 / 登录失效 | 暂停并提示用户在独立终端重新登录该原生 CLI，或在看板中检查对应的第三方渠道配置。 |
| 端口冲突（`8787` 或 `5234` 被占用） | 启动时通过环境变量覆盖：`BACKEND_PORT`、`WEB_PORT` 与 `BACKEND_URL`。 |
| 需要彻底清理挂载或停机 | 卸载全部客户端 MCP 配置：`npm run mcp:uninstall`；停止后台守护进程：`npm run daemon:stop`。默认本地数据目录位于 `~/.harness-bus`（可用 `AGENTD_DATA_DIR` 重定向）。 |
