# 远端内容后台 变更说明

日期：2026-12-01
适用范围：`server/` 目录下的内容后台，以及与之配套的管理界面
相关文档：`docs/content-backend-design.md`（设计）、`docs/content-backend-implementation.md`（实现细节）

## 1. 变更概述

原先 App 与落地页依赖的七份 JSON（`package_info`、`latest`、`notice`、`semester_dates`、`common_links`、`feature_flags`、`credits`）靠手工生成与上传，版本号、下载地址、文件大小、SHA256 需要人工抄写，出错只能靠事后发现。

本次交付一个自建内容后台，把七份 JSON 的编辑、校验、发布、回滚、审计收进同一套系统，对外仍然是原来的静态地址与 JSON 格式，客户端与落地页不需要改动。

截止本次说明，系统已具备以下能力：

1. 浏览器管理界面，表单编辑，发布前显示字段差异。
2. 发布前自动校验 CDN 文件、GitHub Release、加速镜像三处是否一致。
3. 每次发布生成不可变历史，可预览、可回滚。
4. 多应用分组，支持自定义内容类型与自定义字段，字段定义持久化在数据库。
5. 账号密码登录，会话保存在 HttpOnly Cookie。
6. 数据库自动备份、导出文件自动对账、日志按天轮转。
7. CDN 刷新接入阿里云 ESA；访问统计记录源站回源次数。

## 2. 变更时间线

| 阶段 | 主要内容 |
| --- | --- |
| M1 至 M3 | 数据层、只读接口、从线上导入内容、草稿与发布、回滚、审计 |
| v2 | 多应用分组、自定义类型与字段、发版预检与强制发布 |
| v3 | 账号密码登录与会话、ESA 刷新提交、源站访问统计 |
| v4 | 发布历史预览与对比、发布来源按应用配置 |
| v5 | 账号可修改、定时自动发版检查、加速镜像校验 |
| v6 | 侧栏按内容、应用、系统分层，字段管理移出编辑页 |
| v7 | GitHub 访问代理、从 GitHub 下载安装包核对哈希 |
| v8 | 下载地址选择器，支持 Release、镜像、手动三种来源 |
| v9 | 自查修复 9 项，含多应用导出覆盖、限流误伤、空仓库预检 |
| v10 | 异步预检、请求体上限、自动备份、导出对账、日志轮转、切换拦截 |

## 3. 对使用者可见的变化

### 3.1 内容维护

1. 打开管理界面即可看到当前线上内容，不用再打开 JSON 文件。
2. 表单由字段定义生成，支持文本、多行、数字、开关、日期、日期时间、下拉与嵌套数组。
3. 保存草稿与发布分开，草稿不改变线上内容。
4. 发布前弹出差异表，逐字段显示原值与新值。
5. 发布历史可预览任意版本、与当前版本对比、一键回滚；回滚生成新版本，不删除历史。
6. 未保存修改时切换内容或关闭页面会提示，避免误丢改动。

### 3.2 发版相关

1. 下载地址不再手输，可从 GitHub Release 列表选择、按镜像模板生成，或手动填写。
2. 发布前检查下载地址可访问、文件长度一致、SHA256 一致。
3. GitHub 模式下额外检查 Release 是否存在、是否为草稿或预发布、资源是否上传完成、`digest` 是否与 JSON 一致。
4. 检查失败默认阻止发布；确需继续时输入版本号二次确认，审计记为 `publish_forced`。
5. 服务每 15 分钟自动执行一次检查，结果记录在「发版检查」页，只提示不自动发布。

### 3.3 多应用与自定义类型

1. 侧栏顶部可切换应用、新建应用。不同应用的内容类型、字段、内容互相独立。
2. 新地址为 `/content/<app>/<type>.json`；默认应用 `njust-schedule` 继续占用旧的 `/content/<type>.json`。
3. 可新建内容类型并自定义字段，字段定义保存在数据库，保存后立即生效，不需要重启。
4. 删除字段不会删除已发布内容中的数据，只是不再显示与校验。

### 3.4 账号与权限

1. 使用用户名与密码登录，密码以 scrypt 加随机盐存储。
2. 登录态为 HttpOnly、SameSite 的 Cookie，默认 7 天；写操作要求 `X-Requested-With: content-admin` 头，防 CSRF。
3. 界面可修改用户名与密码，修改后所有会话失效。
4. 命令行与脚本继续使用 `ADMIN_TOKEN`，不受账号修改影响。
5. 目前为单账号，登录即拥有全部权限。

### 3.5 管理界面结构

侧栏分三组，避免内容与工具混在一起：

1. 内容：当前应用的内容类型，数量随应用变化。
2. 应用：内容类型、发版检查、访问统计。
3. 系统：审计日志；底部为应用设置、账号、退出。

移动端按 768px 以下单独适配：表单改单列，字段管理改卡片，弹窗与抽屉宽度为屏幕的 94%。

## 4. 对外地址与接口

| 用途 | 地址 | 鉴权 |
| --- | --- | --- |
| 默认应用内容 | `GET /content/<type>.json` | 否 |
| 指定应用内容 | `GET /content/<app>/<type>.json` | 否 |
| 管理界面 | `/admin/` | 账号登录 |
| 管理接口 | `/api/v1/*` | Cookie 或 Bearer Token |
| 旧管理路径 | `/api/v1/documents/*` | 自动映射到默认应用 |

读接口响应头：`Content-Type: application/json; charset=utf-8`、`ETag`、`Last-Modified`、`Cache-Control: public, max-age=60, stale-while-revalidate=300`。

响应体统一为 `{ ok: true, data }` 与 `{ ok: false, error: { code, message, details } }`。

主要新增接口：

1. `POST /api/v1/apps/{app}/documents/{type}/preflight` 发起预检任务，返回 `jobId`。
2. `GET /api/v1/jobs/{id}` 查询预检任务状态与结果。
3. `GET /api/v1/apps/{app}/releases` 列出 GitHub Release 与资源。
4. `GET /api/v1/exports/verify` 与 `POST /api/v1/exports/reconcile` 导出对账与重写。
5. `GET /api/v1/release-checks` 与 `POST /api/v1/release-checks/run` 发版检查记录与手动触发。

## 5. 配置项

复制 `server/.env.example` 为 `server/.env` 后填写。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `ADMIN_USERNAME` | `admin` | 首次启动用于初始化账号，之后以数据库为准 |
| `ADMIN_PASSWORD` | 空 | 首次启动用于初始化密码 |
| `ADMIN_TOKEN` | 空 | 命令行与脚本用的口令，至少 32 字符 |
| `COOKIE_SECURE` | `auto` | 生产环境用 `on`，本地 http 调试用 `off` 或 `auto` |
| `DATA_DIR` | `./data` | 数据库、导出、备份、日志的根目录 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `PORT` | `8787` | 监听端口 |
| `PUBLIC_BASE_URL` | `https://course-cdn.njust.store/NJUSTSchedule` | 默认应用内容的对外前缀，用于拼刷新地址 |
| `PUBLIC_LATEST_URL` | `https://course-cdn.njust.store/latest.json` | `latest.json` 单独位于 CDN 根目录 |
| `ESA_SITE_ID` | 空 | 为空时刷新为 dry-run，不发起请求 |
| `ESA_ACCESS_KEY_ID` | 空 | 建议单独 RAM 用户，只授予 `esa:PurgeCaches` 与只读查询 |
| `ESA_ACCESS_KEY_SECRET` | 空 | 同上 |
| `ESA_ENDPOINT` | `esa.cn-hangzhou.aliyuncs.com` | ESA 接口地址 |
| `GITHUB_REPO` | `simpleClover/NJUSTSchedule` | 默认仓库，实际以应用设置为准 |
| `GITHUB_TOKEN` | 空 | 未配置时按每小时 60 次限额访问 |
| `PREFLIGHT` | `on` | `off` 关闭发布前预检，仅供本地调试 |
| `RELEASE_CHECK` | `on` | 定时发版检查开关 |
| `RELEASE_CHECK_INTERVAL_MIN` | `15` | 检查间隔，单位分钟 |
| `BACKUP` | `on` | 自动备份开关 |
| `BACKUP_INTERVAL_HOURS` | `24` | 备份间隔，单位小时 |
| `BACKUP_KEEP` | `14` | 保留备份份数 |
| `LOG_RETENTION_DAYS` | `14` | 日志保留天数 |
| `MAX_BODY_BYTES` | `1048576` | 请求体上限，单位字节 |

每个应用的发布来源、GitHub 仓库、加速镜像模板、GitHub 访问代理、是否下载整包核对哈希，在界面「应用设置」中配置，保存在数据库。

## 6. 部署与升级

首次部署：

```bash
cd server
cp .env.example .env      # 填写 ADMIN_PASSWORD 与 ADMIN_TOKEN
npm install
npm run admin:build       # 构建管理界面到 server/public/admin
npm run import            # 从线上 CDN 导入现有内容
npm run export:all        # 按数据库导出全部应用
npm run dev               # 或 npm run start
```

升级已有实例：

```bash
cd server
npm install
npm run admin:build
npm run export:all        # 导出目录结构与 CDN 一致，整目录上传即可
```

需要注意三点：

1. 旧数据库启动时自动迁移，已有内容归入默认应用 `njust-schedule`，不需要手工改表。
2. `apps` 表新增列使用 `ALTER TABLE` 追加，旧版本文件可以直接回退，但新版本写入的列旧代码不识别。
3. 导出目录中，默认应用写 `<type>.json`，其他应用写 `<app>/<type>.json`。上传脚本必须保留子目录，否则新应用的文件不会出现在 CDN。

常用命令：

| 命令 | 作用 |
| --- | --- |
| `npm run import` | 从 CDN 导入，已存在的类型跳过，加 `--force` 覆盖 |
| `npm run export:all` | 按数据库导出全部应用，输出相对路径 |
| `npm run export:verify` | 对账，加 `--fix` 按数据库重写 |
| `npm run backup` | 手动备份数据库 |
| `npm test` | 单元测试 |
| `npm run typecheck` | 类型检查 |

运行期数据保存在 `server/data/`，不进入版本库：

```
data/
├── content.db          # 事实源
├── export/             # 导出文件，与 CDN 目录一致
├── backups/            # 每天一份，保留 14 份
└── logs/               # 按天轮转，保留 14 天
```

## 7. 验证记录

以下为实测数据，不是估算。

| 项目 | 结果 |
| --- | --- |
| 单元测试 | 17 条通过，覆盖校验、发布、回滚、乐观锁、ETag、鉴权 |
| 类型检查 | 服务端与前端均无报错 |
| 发版预检 | 7 个检查项通过：CDN 哈希、文件大小、加速镜像、镜像哈希、GitHub 哈希、GitHub Release |
| 发布耗时 | 快检模式 2.7 秒；完整预检约 1 分 54 秒（29 MB 安装包经代理下载） |
| 强制发布 | 拦截后返回 409 `PRECHECK_FAILED`，强制发布需输入版本号，审计记录 `publish_forced` |
| 回滚 | 生成新版本，内容恢复，历史保留 |
| 导出对账 | 删除 1 个文件、篡改 1 个文件后全部识别并重写，复查 0 处不一致 |
| 请求体上限 | 1.2 MB 请求返回 413 |
| 日志轮转 | 过期日期文件在启动与写入时删除 |
| 手机适配 | 390px 与 320px 视口无横向溢出，字段管理为卡片，弹窗宽度 94% |

## 8. 已知限制

1. 单账号，没有角色与最小权限，登录即拥有全部写权限。
2. 访问统计只记录到达源站的请求，CDN 命中的请求不计数；真实拉取量与缓存命中率需要接入 ESA 访问日志。
3. ESA 刷新只提交任务并记录任务号，未做任务状态轮询。
4. 预检任务保存在进程内存，服务重启后未完成的任务失效，需要重新发起。
5. 未保存修改只在切换内容与关闭页面时拦截，浏览器前进后退未处理。
6. 定时检查运行在单个进程内，多实例部署时需要改为单实例执行或加锁。
7. 导出对账重写文件后不会主动刷新 CDN，缓存按 `max-age=60` 自然过期。
8. 第三方 GitHub 代理可用性不受控，已实现失败回退直连，但回退后仍可能因网络不可达而失败。
9. `credits.json` 线上返回 404，导入时跳过，库内目前没有该类型的已发布内容；App 仍在用内置名单兜底，接入后台前需要先确认远端名单。

## 9. 需要确认的事项

1. ESA 的 `SiteId` 与 RAM 凭据，用于启用真实刷新。
2. CDN 是回源到本服务，还是继续上传静态文件。前者可去掉发布时的导出步骤。
3. 旧路径 `/NJUSTSchedule/*.json` 与根目录 `/latest.json` 的下线时间，建议按访问日志连续 30 天无请求再删。
4. 是否需要接入 ESA 访问日志，用于统计真实拉取量、版本分布与缓存命中率。
