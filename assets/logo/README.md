# Harness Bus 标志提案（设计归档）

**已选定 B 悬空总线**，正式资源在上一级 `assets/`：

| 文件 | 用途 |
| --- | --- |
| `logo.svg` | 标志矢量，透明底，内置 `prefers-color-scheme` |
| `logo.png` / `logo-dark.png` | 512px 透明底位图，供不支持 SVG 的场合使用 |
| `logo-lockup.svg` | 标志 + 字标横排组合 |
| `favicon.svg` | 16px 专用：墨色底板 + 去间隙加粗版 |
| `favicon-32.png` / `favicon-64.png` | 浏览器图标 |
| `apple-touch-icon.png` | 180px，iOS 主屏图标 |
| `icon-512.png` | 512px 圆角底板，社交头像 / PWA |

PNG 由 `build.py` 生成（与 `logo.svg` 同一套 64 网格坐标），改了几何就重跑：

```powershell
python assets/logo/build.py
```

## 看板里的用法

- 侧栏底栏最左是 `packages/web/src/components/ui/logo.tsx` 的内联 SVG（跟随主题 token），横梁兼作连接状态灯：已连接赤陶色、连接中灰色呼吸、未连接灰色。
- 浏览器图标在 `packages/web/public/`（`favicon.svg`、`favicon-32.png`、`apple-touch-icon.png`），由 `build.py` 从 `assets/` 同步过去，不要手改。

## 本目录

打开 `proposals.html` 看四个方向的对比、尺寸表现与落地预览（纯静态，双击即可）。
地址后加 `#a` / `#b` / `#c` / `#d` / `#context` 可只看其中一屏。

| 文件 | 内容 |
| --- | --- |
| `proposals.html` | 提案页（自包含，无外链） |
| `marks/a-nodes.svg`、`c-signal.svg`、`d-lanes.svg` | 未采用的三个方向，留作备选 |
| `marks/b-clearance.svg`、`favicon.svg`、`wordmark.svg` | B 的早期版本，正式版见 `assets/` |
| `shots/*.png` | 提案页各屏截图；`final.png` 是定稿成品核对图 |
