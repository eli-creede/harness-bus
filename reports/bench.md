# 并发压测与性能优化前后对比报告

- **压测脚本**：`scripts/bench.mjs`（仓库内置，通过环境变量 `VUS`、`DURATION_SEC`、`SEED_RECEIPTS` 外置参数，隔离临时数据目录运行，不污染 `~/.harness-bus`）
- **一键复跑命令**：`npm run bench`（等价 `make bench` 或 `node scripts/bench.mjs`）
- **压测档位与口径**：预置 `1,200` 条历史回执记录，并发 `VUS=20`，分别对 `POST /api/threads`、`GET /api/threads` 与 `GET /api/receipts?workspace=bench&limit=50` 施压；压测重点度量网关与守护进程对历史回执与工作线元数据的高并发查询承载能力（不包含外部大模型推理耗时）。

---

## 一、历史性能返工前后同脚本对比（提交 `2ec6bd6`）

- **瓶颈归因**：早期版本 `GET /api/receipts` 在每次 HTTP 请求到来时都全量同步读取磁盘 `receipts.jsonl` 并逐行 `JSON.parse`，同时运行态轮询接口每次携带完整累积输出文本；在 `1,200` 条记录、20 并发查询下频繁阻塞 Node.js 事件循环，吞吐到达饱和点后延迟飙升至 `61.34 ms`。
- **改进措施**：
  1. 在 `packages/agentd/core/records/receipts.mjs` 中为 `readReceipts` 引入工作区级内存缓存，按文件 `(size, mtimeMs)` 校验一致性并在写入时执行写穿失效（提交 `2ec6bd6`）；
  2. 将运行态流式轮询 `tail` 改造为仅推送未落盘增量 `pendingText`，同时前端会话列表引入单屏窗口切片渲染（提交 `2834ea7`）。

| 场景（同脚本 `VUS=20`，1,200 条回执） | 吞吐 (QPS) | P95 延迟 (ms) | 错误率 | 变化幅度 |
| --- | ---: | ---: | ---: | --- |
| 优化前：`GET /api/receipts` 全量同步读盘解析 | `464.5` | `61.34` | `0.00%` | 基线 |
| 优化后（`2ec6bd6`）：`(size, mtimeMs)` 写穿缓存 | `2,465.0` | `15.71` | `0.00%` | 吞吐 **+430.7%（5.31×）**，P95 **-74.4%** |

---

## 二、当前主干复跑实测结果（2026-12-08 · 提交 `4780a73`）

执行命令：`node scripts/bench.mjs`（`VUS=20`，`duration=4s/endpoint`，`seededReceipts=1200`），原始输出如下：

```text
=== Load Benchmark (VUS=20, duration=4s/endpoint, seededReceipts=1200) ===

| 接口场景 | 并发 VUS | 完成请求数 | 吞吐 (QPS) | P50 (ms) | P95 (ms) | 错误率 |
| --- | --- | --- | --- | --- | --- | --- |
| POST /api/threads (工作线解析) | 20 | 2232 | 552.6 | 35.59 | 39.97 | 0.00% |
| GET /api/threads (工作线池查询) | 20 | 568 | 139.1 | 138.81 | 158.95 | 0.00% |
| GET /api/receipts?workspace=bench (回执检索) | 20 | 22425 | 5602.4 | 3.26 | 6.46 | 0.00% |
```

- **结论**：当前主干在 20 并发下三个核心管理与检索接口错误率均为 `0.00%`，历史回执检索接口稳定维持高吞吐（`5,602.4 QPS`）与低尾延迟（P95 `6.46 ms`）。
