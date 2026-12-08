# 梨课程 · 引导页

[![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

南京理工大学课表查询工具「梨课程」的移动端引导页面，提供 APK 下载、功能介绍与使用指引。

## 功能

- **动态版本展示** — 从 CDN 拉取 `latest.json`，实时显示最新 APK 版本号并构造下载链接
- **下载确认弹窗** — 点击下载后弹出 5 步使用指引，3 秒倒计时后方可确认下载
- **截图轮播** — 四张应用截图，窄屏双图并排滑动，宽屏四图展开
- **Bento 卡片** — 登录、设置、隐私、边界说明等模块化引导卡片，关键图片支持灯箱放大
- **隐私政策** — 按应用版本与平台分为独立页面，入口页供用户选择对应版本
- **服务条款** — 完整条款文本，首页、下载弹窗、隐私政策页与联系页均设有入口

## 技术栈

纯静态 HTML / CSS / JS，可直接部署至任意静态托管服务（Nginx、CDN、GitHub Pages 等）。

## 文件结构

```
├── index.html             # 主页面
├── style.css              # 样式（Apple 设计风格）
├── script.js              # 交互逻辑
├── privacy.html           # 隐私政策入口（按版本选择）
├── privacy-android.html   # Android 客户端政策（1.1.9 及以后）
├── privacy-web.html       # 网页版政策（1.1.9 及以后）
├── privacy-old.html       # 1.1.8 及之前的政策
├── privacy.css            # 政策页共用样式
├── terms.html             # 服务条款（v1.0，1.2.0 及以后）
├── assest/img/            # 截图与引导图片
├── blog-src/              # 博客源文件（VitePress）
├── blog/                  # 博客构建产物，随仓库提交
└── latest.json            # CDN 版本描述文件
```

## 博客

`/blog/` 由 VitePress 生成。源文件在 `blog-src/`，构建产物在 `blog/`。部署时照常上传 `blog/`，不需要服务器重写规则。

### 写作

1. 在 `blog-src/posts/` 新建 Markdown 文件，文件名即网址，例如 `posts/app-1-2-0.md` 对应 `/blog/posts/app-1-2-0.html`。
2. 文件开头写 frontmatter：

```yaml
---
title: 文章标题
date: 2026-11-30
summary: 列表页显示的一句话摘要。
tags:
  - 更新
draft: false
---
```

字段说明：`title` 标题，`date` 日期（YYYY-MM-DD），`summary` 摘要，`tags` 标签（可省略），`draft: true` 为草稿，构建时不进入列表与订阅源。

3. 正文使用 Markdown。二级标题以下会自动生成锚点。
4. 执行 `npm run blog:build`，产物写入 `blog/`。

### 命令

```bash
npm install          # 首次安装依赖
npm run blog:dev     # 本地开发，http://localhost:5173/blog/
npm run blog:build   # 构建到 blog/
npm run blog:preview # 预览构建产物
```

页面里的资源路径以 `/blog/` 开头，必须通过 HTTP 访问，直接双击 `blog/index.html` 会没有样式。

博客样式在 `blog-src/.vitepress/theme/styles.css`，设计变量与根目录 `style.css` 保持一致。修改主站配色时，两处需要同步。

## 内容后台

App 与落地页依赖的远端 JSON 由 `server/` 下的服务管理，设计与实现文档见 `docs/content-backend-design.md` 与 `docs/content-backend-implementation.md`。

```bash
cd server
cp .env.example .env   # 填写 ADMIN_TOKEN
npm install
npm run import         # 从 CDN 导入线上内容
npm run dev            # http://127.0.0.1:8787
npm run admin:build    # 构建管理界面到 server/public/admin
npm run export:all     # 按数据库重新导出全部应用
npm run export:verify  # 对账，--fix 时按数据库重写
npm run backup         # 手动备份数据库
npm test
```

管理界面由服务端托管，构建后访问 `http://127.0.0.1:8787/admin/`，使用 `ADMIN_USERNAME` 与 `ADMIN_PASSWORD` 登录。开发时可先启动 `npm run dev`，再另开终端执行 `npm run admin:dev`，访问 `http://127.0.0.1:5174/admin/`。命令行接口仍可用 `ADMIN_TOKEN`。

读接口 `GET /content/<type>.json` 公开，管理接口 `/api/v1/*` 需要 `Authorization: Bearer <ADMIN_TOKEN>`。数据库与导出文件在 `server/data/`，不进入版本库。

导出目录与 CDN 目录一致：默认应用写 `<type>.json`，其他应用写 `<app>/<type>.json`，整目录上传即可。服务启动时会自动对账，不一致的文件按数据库重写。备份在 `server/data/backups/`，日志在 `server/data/logs/`，均按保留天数自动清理。

## 部署

执行 `npm run build` 生成 `dist/`，把该目录上传至静态服务器即可。构建过程先由 VitePress 将 `blog-src/` 编译到 `blog/`，再由 `scripts/build-dist.mjs` 收集对外文件，服务端源码与项目配置不会进入发布产物。

确保 `latest.json` 可通过 `https://your-cdn/latest.json` 访问。

静态托管平台可按下表配置：

| 配置项 | 值 |
| --- | --- |
| 安装命令 | `npm ci` |
| 构建命令 | `npm run build` |
| 输出目录 | `dist` |

## 许可证

MIT License
