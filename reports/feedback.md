# 真实试用与社区协作反馈记录

- **项目开源与公开分发状态**：已公开发布 npm 包 `@leavewhite9088/harness-bus`（v0.2.4），GitHub 仓库 `leaveWhite9088/harness-bus` 已获 **64 Star**、**4 Fork**，累计接收外部社区贡献者 PR（PR #26 跨平台 macOS/POSIX 四项修复、PR #33 CLI 未知参数拦截与子命令 `--help`、PR #35 全 11 款 CLI 登录态探测 `hbus auth`）。
- **反馈处理原则**：每一条真实试用或社区反馈均记录「场景 / 期望与实际差异 / 闭环去向」，全部转化为仓库提交与常驻回归用例。

---

## 真实反馈闭环台账（FB-01 ～ FB-08）

| 编号 | 试用场景与使用者反馈 | 期望 vs 实际差异 | 闭环去向（提交 / 常驻用例） |
| --- | --- | --- | --- |
| **FB-01** | 看板配置第三方自定义供应商 | 期望区分「不支持自定义渠道」与「网络连通失败」；早期将两者混同展示易误导排查 | 提交 `0e6fd69` 拆出明确状态文案，固化断言至 `packages/backend/test/api-test.mjs` |
| **FB-02** | 多工作区并行查询历史回执 | 期望只见当前工作区回执；早期查询单工作区时混入另一工作区条目 | 提交 `467348c` 修复作用域透传，写入 `security-audit-test.mjs` SEC-02 常驻回归 |
| **FB-03** | 移动端/浏览器浏览长对话与千条回执 | 期望流畅滚动与毫秒级刷新；早期长对话卡顿、回执刷新延迟升至 `60+ ms` | 提交 `2834ea7` 前端窗口切片（`web.test.ts` 守卫）；`2ec6bd6` 加写穿缓存，P95 降至 `15.71 ms` 以下 |
| **FB-04** | 多模型长程并行评测任务 | 期望稳定续跑并可见重试状态；早期智谱丢思考格式断连、Kimi 停摆锁会话、Codex 静默重连挂起 | 补齐思考格式推导与断连自愈（`nudge-test.mjs`）；PR #24 透传重连告警并加 `AGENTD_MAX_UPSTREAM_RETRIES` 熔断（`run-tracker-test.mjs`） |
| **FB-05** | Windows 下调用 `dsh` 多次提权 | 期望每次审批正常放行；实际前 4 次秒过、第 5 次永久卡死 | 定位 `transport.mjs` 双向 JSON-RPC 未先判 `!msg.method` 导致编号碰撞吞包；修复分流并写进 `AGENTS.md` 铁律第 8 条与 `stuck-tool-test.mjs` |
| **FB-06** | macOS 与自定义 npm 前缀用户升级/启动（社区 PR #26） | 期望长目录与 APFS 卷稳定启动并保留 `--prefix`；实际触发 Unix Socket 104 字节上限、大小写路径错配 | PR #26（`9ddaa60`）哈希缩短 socket 路径、用 `realpathSync.native` 归一化并保留安装前缀；新增 `unix-socket-path-test.mjs`、`apfs-case-path-test.mjs`、`upgrade-prefix-test.mjs` |
| **FB-07** | Web 仪表盘升级后交互与 Step Code 接入验收 | 期望升级后设置正常打开、本地文件路径不误开空标签、Step Code 规则稳定生效 | PR #28（`f6a2256`）改为静态面板 + `index.html` `no-store`，新增本地路径一键复制（`web.test.ts`），`stepcode` 切 `rules: 'prompt'`（`stepcode-adapter-test.mjs`） |
| **FB-08** | 命令行误传参数与排查各 CLI 登录状态（社区 PR #33 / #35） | 期望传错参数立即报错并能一键查看各 CLI 登录状态；早期未知参数易被静默忽略 | PR #33（`adbbd58`）、PR #35（`d5a444f`）与 PR #38（`4780a73`）落地全命令未知参数守卫与 `hbus auth` 11 端并行登录探测，新增 `cli-arg-guard-test.mjs` 与 `auth-probe-test.mjs` |
