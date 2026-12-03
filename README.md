<p align="center">
  <img src="assets/logo.png" width="140" alt="Harness Bus" />
</p>

<h1 align="center">Harness Bus</h1>

<p align="center">
  <strong>模型自己的 Harness，总是最适合自己的。</strong>
</p>

<p align="center">
  架构交给 Claude Code、疑难交给 Codex、并行评审拉 DeepSeek 和 Kimi——把各家模型的原生 Harness 连成本地协作总线，任意入口皆可总控派活，保留完整原装实力，告别切窗口复制粘贴与套壳妥协。
</p>

---

大多数多模型编排工具要么造一个通用套壳抹平各家差异，要么做成一个重型桌面软件逼你搬家。

**Harness Bus** 走的是另一条路：**隐身在后台的本地原生 Harness 运行时与协作总线。** 它不取代你正在使用的任何终端、编辑器或原生客户端，而是通过一条统一命令行（`hbus`）+ 一份极简技能，把本机八款原生工具（Claude Code、Codex、DeepSeek Harness、Kimi Code、MiniMax Code、Antigravity、OpenCode、Pi）连成一个稳定、有记忆、看得见、随时可接管的协作团队。

![核心理念：保留原生，总线互联](assets/philosophy.png)

## 为什么不能只靠让 AI 裸调另一个 CLI？

偶尔问一句小问题，裸调 CLI 确实能跑通；但一旦进入真实项目的日常重活，裸调会立刻撞上六堵硬墙——这正是 Harness Bus 存在的理由：

1. **有连续记忆的命名工作线 vs 一次性失忆**：裸调跑完即销毁，八家会话恢复参数各异极易失忆；Harness Bus 通过常驻池与按需自建的命名工作线（`--topic`），让同一模块的连续开发与排障无缝续聊并稳稳命中上游提示词缓存。
2. **工业级无头避坑与四层自愈 vs 动辄卡死翻车**：裸调必撞无头沙盒死锁、交互审批挂死、异常中断锁会话、网络闪断半途停摆、超时留孤儿僵尸进程；Harness Bus 通过原生协议（ACP）直连、无头权限对齐、四层异常自愈与整棵子进程树回收，跑重活不翻车。
3. **守住主代理干净上下文 vs 几万字日志淹死总控**：裸调会把海量思考过程、报错堆栈和终端乱码直接灌回主对话框；Harness Bus 精准分离思考、工具轨迹与最终结论，自动头尾裁剪提纯、完整现场落盘留档。
4. **可控并行与“看得见、停得住、接得上” vs 彻底黑盒失控**：提供多路并行扇出对比（`hbus fanout`）、跨端防套娃熔断、终端即时状态表（`hbus ps`），以及按需随开随关的左树全展开仪表盘（`hbus ui`），随时切入原装主会话人工接管。
5. **第三方渠道一次配置跨端透明注入 vs 八端反复折腾**：在本地配一次即可透明注入多款原生工具且不覆盖原账号，并按模型族自动适配思考格式。
6. **沉淀即插即用的角色与协作打法 vs 每次从头拼提示词**：主技能内置精炼的官方推荐角色菜单与经典协作打法（会诊、交叉会审、架构—实现—独立验收、赛马对照），点名 `--role` 即由后台自动注入细则，不占主总控上下文。

## 黄金 60 秒上手

> **动嘴不动手（推荐）**：直接把本仓库或包名发给你正在用的 Claude Code、Codex、Antigravity 等原生代理，对它说：**“请按照 `SETUP_FOR_AI.md` 帮我装好并初始化 Harness Bus。”**

前置：[Node.js](https://nodejs.org)（22+）及本机已登录的任意一款或多款原生编码 CLI。

```bash
npm install -g harness-bus   # 1. 全局安装（源码开发可在仓库根目录 npm install 后使用 npm run hbus --）
hbus init                    # 2. 一键体检本机 CLI、分发极简技能、自检守护进程并生成破冰指令
```

随后直接回到你平时最顺手的客户端，无需改私有配置、无需重启，直接对话即可跨端派活或并行评审。

### 常用命令速览（平时也可直接让你的 AI 代劳）

```bash
hbus list                                                        # 查看本机可用工具、角色与当前目录工作线
hbus models codex                                                # 查看某款工具实际可用模型、推理强度与适配渠道
hbus run --cli codex --role reviewer --topic auth "审查鉴权逻辑"   # 按命名工作线派活（长内容用 --stdin 或 --file）
hbus fanout --targets claude,codex,dsh --role reviewer "并行评审" # 多模型并行会审并汇总对比
hbus ps                                                          # 一眼看清全部活跃子代理数量与实时阶段（加 --watch 实时刷新）
hbus ui                                                          # 随手弹开轻量浏览器仪表盘（左树全展开 · 渠道密钥配置 · 人工接管）
hbus upgrade                                                     # 一键无痛升级到最新 npm 版本（保留个人选型手册并平滑重启）
hbus uninstall                                                   # 一秒无痕卸载分发的技能并停止守护进程
```

---

[AI 全自动安装指南](SETUP_FOR_AI.md) · [架构设计](ARCHITECTURE.md) · [工程规范](AGENTS.md) · [质量与安全验证报告](reports/report.md)
