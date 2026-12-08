# 远端内容后台实现文档

日期：2026-11-30
对应设计文档：`docs/content-backend-design.md`
本轮范围：M1 数据层、M2 只读接口与导入、M3 发布与回滚。管理界面与统计在后续轮次。

## 1. 目录与技术栈

```
server/
├── package.json
├── tsconfig.json
├── .env.example
├── data/                     # 运行期生成，不进版本库
│   ├── content.db
│   ├── export/
│   └── backups/
├── fixtures/                 # 测试用最小样例
├── src/
│   ├── config.ts             # 环境变量与路径
│   ├── db.ts                 # 连接、PRAGMA、建表
│   ├── schemas/              # 七份 JSON Schema
│   ├── validate.ts           # ajv 校验与业务规则
│   ├── serialize.ts          # 稳定序列化与 ETag
│   ├── exportFiles.ts        # 原子写导出文件
│   ├── purge.ts              # ESA 刷新（未配置时 dry-run）
│   ├── auth.ts               # Bearer 校验与失败限流
│   ├── repos/
│   │   ├── content.ts        # documents、drafts、revisions
│   │   ├── audit.ts
│   │   └── events.ts         # 预留，本轮不建路由
│   ├── api.ts                # Hono 路由
│   ├── server.ts             # Node 入口
│   └── cli/
│       ├── import.ts         # 从 CDN 拉取并入库
│       └── export.ts         # 重新导出全部文件
├── admin/                    # Vue 3 管理界面（Element Plus）
│   ├── src/App.vue           # 登录、导航
│   ├── src/components/       # ContentEditor、FieldEditor、AuditView
│   ├── src/config.ts         # 七类内容的字段与中文标签
│   └── src/diff.ts           # 发布前差异
├── public/admin/             # 管理界面构建产物，由服务端托管
└── test/
    ├── validate.test.ts
    └── publish.test.ts
```

依赖：`hono`、`@hono/node-server`、`better-sqlite3`、`ajv`、`ajv-formats`、`dotenv`。开发依赖：`typescript`、`tsx`、`vitest`、`@types/better-sqlite3`、`@types/node`。

选 `better-sqlite3` 而不是 `node:sqlite`：后者的 API 在 Node 20 与 22 之间仍在变化，前者稳定且有预编译包。

## 2. 配置

| 变量 | 必填 | 默认 | 说明 |
| --- | --- | --- | --- |
| `ADMIN_TOKEN` | 是 | 无 | 写接口口令，至少 32 字符 |
| `DATA_DIR` | 否 | `./data` | 数据库与导出目录 |
| `PORT` | 否 | `8787` | 监听端口 |
| `PUBLIC_BASE_URL` | 否 | `https://course-cdn.njust.store/NJUSTSchedule` | 导出文件的对外前缀，用于拼刷新 URL |
| `PUBLIC_LATEST_URL` | 否 | `https://course-cdn.njust.store/latest.json` | `latest.json` 在 CDN 根目录，单独配置 |
| `ESA_SITE_ID` | 否 | 空 | 为空时刷新生效为 dry-run |
| `ESA_ACCESS_KEY_ID` | 否 | 空 | RAM 子账号 |
| `ESA_ACCESS_KEY_SECRET` | 否 | 空 | RAM 子账号 |
| `IMPORT_BASE_URL` | 否 | `https://course-cdn.njust.store/NJUSTSchedule` | 导入来源 |
| `IMPORT_LATEST_URL` | 否 | `https://course-cdn.njust.store/latest.json` | `latest.json` 的导入来源 |

## 3. 数据模型

```sql
CREATE TABLE documents (
  type        TEXT PRIMARY KEY,
  revision    INTEGER NOT NULL,
  body        TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  updated_by  TEXT NOT NULL
);

CREATE TABLE drafts (
  type          TEXT PRIMARY KEY,
  body          TEXT NOT NULL,
  base_revision INTEGER NOT NULL,
  updated_at    TEXT NOT NULL,
  updated_by    TEXT NOT NULL
);

CREATE TABLE revisions (
  type       TEXT NOT NULL,
  revision   INTEGER NOT NULL,
  body       TEXT NOT NULL,
  note       TEXT,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  PRIMARY KEY (type, revision)
);

CREATE TABLE audit (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  ts     TEXT NOT NULL,
  actor  TEXT NOT NULL,
  action TEXT NOT NULL,
  type   TEXT,
  diff   TEXT,
  ip     TEXT,
  ua     TEXT
);
```

草稿与已发布分开存。`documents` 永远是线上内容，读接口只读它；编辑不碰线上，发布时才覆盖。设计文档里「状态字段」的描述以此为准。

PRAGMA：`journal_mode=WAL`、`busy_timeout=5000`、`foreign_keys=ON`、`synchronous=NORMAL`。

## 4. 接口

读接口公开，写接口需要 `Authorization: Bearer <ADMIN_TOKEN>`。

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/content/:type.json` | 否 | 线上内容，带 ETag 与缓存头 |
| GET | `/api/v1/documents` | 是 | 七个类型的摘要：是否有草稿、当前 revision、更新时间 |
| GET | `/api/v1/documents/:type` | 是 | 线上内容、草稿、最近 20 条历史 |
| PUT | `/api/v1/documents/:type` | 是 | 保存草稿，body 为完整 JSON，要求 `baseRevision` |
| DELETE | `/api/v1/documents/:type/draft` | 是 | 丢弃草稿 |
| POST | `/api/v1/documents/:type/publish` | 是 | 校验草稿并发布，可带 `note` |
| POST | `/api/v1/documents/:type/rollback/:revision` | 是 | 以旧版本内容生成新 revision |
| GET | `/api/v1/audit` | 是 | 审计日志，`limit` 默认 50 |
| GET | `/api/v1/health` | 否 | 数据库与导出目录可写性 |

响应统一为：

```json
{ "ok": true, "data": {} }
{ "ok": false, "error": { "code": "VALIDATION_FAILED", "message": "…", "details": [] } }
```

状态码：参数错误 400，未授权 401，不存在 404，冲突 409，校验失败 422，限流 429，服务端错误 500。

读接口缓存头：`Cache-Control: public, max-age=60, stale-while-revalidate=300`，`ETag` 为序列化内容的 sha256 前 16 位，命中 `If-None-Match` 返回 304。

## 5. 校验

结构校验用 ajv，业务规则写在 `validate.ts`：

1. `package_info`：`version` 匹配 `^v?\d+\.\d+\.\d+`；`versionCode` 为正整数；`sha256` 为 64 位小写十六进制；`download_url` 与 `url` 必须 https。
2. `latest`：`version`、`download_url`、`file_size`、`sha256` 必填，`file_size` 大于 0。
3. `notice`：`items` 里 `id` 唯一且非空；`startAt` 必须早于 `endAt`；`minVersion` 不高于 `maxVersion`；时间必须带时区或为 ISO 8601。
4. `semester_dates`：`term` 匹配 `^\d{4}-\d{4}-[12]$`；`startDate` 为 `YYYY-MM-DD` 且为周一。
5. `common_links`：分组标题非空，地址为 http 或 https，条目总数不超过 100。
6. `feature_flags`：只允许已知键，值为布尔或字符串；未知键直接报错，防止拼错开关名。
7. `credits`：分组标题与成员名非空。

校验返回结构化错误，含 `path` 与 `message`，前端可直接定位到字段。

## 6. 发布流程

1. 取草稿；没有草稿时取线上内容，允许无改动发布。
2. 校验。
3. 计算 revision：线上 revision 加 1。
4. 事务内插入 `revisions`、更新 `documents`、删除 `drafts`、写 `audit`。
5. 事务提交后导出文件：先写 `<type>.json.tmp`，`fsync` 后 rename 为 `<type>.json`。
6. 调用 `purge()`，未配置 ESA 时返回 `skipped`，不阻塞发布。
7. 返回 `{ revision, exported, purge }` 三段状态。

任何一步失败都返回明确阶段，前端据此显示「数据库已提交、导出失败」这类中间状态，而不是笼统的失败。

## 7. 序列化与导出

1. 键按字母序递归排序，2 空格缩进，UTF-8 无 BOM，末尾一个换行。
2. ETag 取序列化结果的 sha256 前 16 位。
3. 导出目录为 `${DATA_DIR}/export`，文件名为 `<type>.json`。
4. 导入与发布都走同一套序列化，保证同内容同字节。

## 8. CLI

```bash
npm run import            # 从 CDN 拉取七份文件，校验后作为 revision 1 入库并导出
npm run export            # 按数据库内容重新导出全部文件
npm run dev               # tsx watch 启动服务
npm run start             # 编译后启动
npm test                  # vitest
npm run admin:dev         # 管理界面开发服务器，5174，自动代理到 8787
npm run admin:build       # 构建管理界面到 server/public/admin
```

管理界面开发时先启动后端（8787），再启动 `admin:dev`，浏览器访问 `http://127.0.0.1:5174/admin/`。生产构建后直接访问后端的 `/admin/`。

导入是幂等的：已有同名类型时跳过，加 `--force` 覆盖为新的 revision。

## 9. 测试

1. 七类内容的合法样例通过校验，非法样例报出预期路径。
2. 保存草稿不改变线上内容。
3. 发布后 `documents.revision` 加 1，`revisions` 多一行，导出文件内容与库内一致。
4. 回滚生成新 revision，内容等于目标历史版本。
5. `baseRevision` 不匹配时返回 409。
6. 读接口 ETag 稳定，`If-None-Match` 命中返回 304。
7. 未带 Token 的写接口返回 401。

## 10. 本轮交付与后续

本轮交付：M1 到 M3 的后端部分，可用 CLI 导入线上内容，可用 HTTP 完成草稿、发布、回滚、审计查询。

已实现：

1. SQLite 建库与四张表，WAL 模式。
2. 七份 JSON Schema 与业务校验，覆盖版本号、SHA256、https、公告时间窗、周一开学日期、开关白名单。
3. 导入 CLI，已从线上导入 6 份内容（`credits.json` 为 404，按不存在跳过）。
4. 读接口 `/content/:type.json`，带 ETag、304、缓存头。
5. 草稿保存（乐观锁）、发布（事务加导出加审计）、回滚、审计查询、健康检查。
6. 单元测试 17 条，覆盖校验与完整发布流程。

管理界面已实现：

1. 登录页：口令存 `sessionStorage`，只对当前标签页有效，进入前用接口验证。
2. 左侧七类内容加审计日志，顶部显示当前 revision、更新时间与草稿状态。
3. 表单由字段配置生成：文本、多行、数字、开关、日期时间、下拉，支持两层嵌套数组，可增删与排序。
4. 保存草稿、撤销草稿、发布前差异确认、发布说明、发布结果三段状态。
5. 历史列表与一键回滚，原始 JSON 高级模式，导出重试。
6. 手机端侧栏转为顶部横向菜单。

尚未实现：

1. ESA 刷新的真实调用，当前返回 `skipped`，避免「配置了但没实现」被误判为成功。
2. 发版事务（`package_info` 与 `latest` 一次提交）。
3. 统计接口与拉取看板。
4. GitHub Release 自动生成草稿。

后续：

1. ESA 刷新的真实调用与任务轮询。
2. 统计接口与看板。
3. 发版事务。
4. GitHub Release 联动与内容巡检。

## 11. v2 变更：多应用、自定义类型与发版预检

### 11.1 数据模型

新增两张表，内容表全部加 `app_id`：

```sql
CREATE TABLE apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE type_defs (
  app_id TEXT NOT NULL,
  type TEXT NOT NULL,
  label TEXT NOT NULL,
  description TEXT,
  fields TEXT NOT NULL,          -- 字段树 JSON，表单与校验共用
  builtin INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (app_id, type)
);
```

`documents`、`drafts`、`revisions` 的主键改为 `(app_id, type)` 与 `(app_id, type, revision)`。旧库启动时自动迁移，已有内容归入默认应用 `njust-schedule`。

字段树是唯一来源：表单按它渲染，JSON Schema 由 `fields.ts` 的 `buildSchema` 派生。内置类型额外叠加业务规则（公告时间窗、周一开学日期、下载地址 https 等），自定义类型只有结构校验。

### 11.2 地址与接口

公开读：

1. 新地址 `GET /content/{app}/{type}.json`。
2. 默认应用继续保留旧地址 `GET /content/{type}.json`，App 与落地页不用改。

管理接口：

1. `GET /api/v1/apps` 列出应用及其类型。
2. `POST /api/v1/apps` 新建应用。
3. `GET|POST /api/v1/apps/{app}/types` 列出与新建类型。
4. `PUT|DELETE /api/v1/apps/{app}/types/{type}` 修改字段或删除自定义类型。
5. 文档接口统一加 `apps/{app}` 前缀，旧的 `/api/v1/documents/*` 映射到默认应用。

### 11.3 自定义字段的持久化

1. 字段定义存在 `type_defs.fields`，服务端用 `validateFieldConfig` 校验：字段名合法、不重复、下拉必须给选项。
2. 保存字段后，新请求立即按新定义渲染表单与校验，不需要重启。
3. 删除字段不会删除已发布内容里的数据，只是不再渲染与校验，历史版本仍可回滚查看。
4. 关键字段（如 `version`）被删除后校验会变宽松，属于有意的取舍；界面提示里写明。

### 11.4 发版预检与强制发布

发布 `package_info` 与 `latest` 时强制执行预检：

1. `HEAD` 下载地址（带时间戳参数绕过缓存），校验状态码、长度、Content-Type。
2. 完整下载并计算 SHA256，与 JSON 中的 `sha256` 比较。
3. 调 GitHub `GET /releases/tags/{tag}`，校验 Release 存在、非草稿与预发布、资源 `state` 为 `uploaded`，有 `digest` 时比对哈希。

任一失败返回 409 `PRECHECK_FAILED`，`details` 里带 `issues` 与 `checks`。管理界面弹窗展示检查项与问题列表，默认按钮是「取消」；点「仍然发布」后还要输入版本号二次确认，强制发布会写 `publish_forced` 审计。

关闭预检用环境变量 `PREFLIGHT=off`，仅供本地调试。

### 11.5 管理界面

1. 侧栏顶部是应用选择器与新建应用入口，菜单按应用的类型生成。
2. 顶部「新建类型」只填标识、名称与说明，建完用「字段」加字段。
3. 「字段」弹窗可以改显示名、字段名、必填、排序、删除，也可以切到 JSON 直接编辑嵌套结构，保存即持久化。
4. 未发布的类型也能打开编辑页，保存草稿后即可发布第一版。
5. 发版预检失败时弹出检查表与问题列表，强制发布需要输入版本号。

### 11.6 当前测试覆盖

17 条单元测试通过，覆盖：七类内容校验、错误版本号、http 地址、公告重复 id 与时间窗、非周一开学日期、未知开关、草稿不改变线上、发布生成版本与导出文件、ETag 与 304、乐观锁冲突、回滚、审计、未授权 401。

## 12. v3：账号登录、ESA 刷新与访问统计

### 12.1 账号密码与会话

1. `POST /api/v1/login` 校验用户名与密码，密码用 scrypt 比对，成功后写入 `sessions` 表并返回 `HttpOnly`、`SameSite=Lax` 的 `sid` Cookie，默认 7 天。
2. `POST /api/v1/logout` 删除会话并清空 Cookie；`GET /api/v1/session` 供前端判断登录态。
3. 写接口在 Cookie 鉴权时要求 `X-Requested-With: content-admin`，防 CSRF；Bearer Token 仍然可用，供命令行与脚本。
4. 登录失败按 IP 限流，5 次锁 10 分钟；登录错误不区分用户名不存在与密码错误。
5. 环境变量：`ADMIN_USERNAME`、`ADMIN_PASSWORD`、`COOKIE_SECURE`（本地 http 用 `off` 或 `auto`，生产用 `on`）。

### 12.2 ESA 刷新

`purgeFiles` 使用官方 SDK `@alicloud/esa20240910` 调用 `PurgeCaches`，参数为 `siteId`、`type=file`、`content.files`。配置 `ESA_SITE_ID`、`ESA_ACCESS_KEY_ID`、`ESA_ACCESS_KEY_SECRET`、`ESA_ENDPOINT` 四项后生效；缺任一项返回 `skipped` 并写明原因，不会伪装成功。当前只提交任务并记录 `taskId`，任务轮询留待观察按文件查询的实际行为后再补。

### 12.3 访问统计

1. 读接口每次请求写 `fetch_daily` 一行增量，按应用、类型、日期聚合，区分 200 与 304。
2. `GET /api/v1/stats?app=&days=` 返回按类型的回源次数、304 次数与最近一次时间，以及每日总计。
3. 管理界面新增「访问统计」页，含回源次数、304、有请求类型数三张卡片，以及按类型与按日期的明细。
4. 口径说明：这里只统计到达源站的请求，CDN 命中不经过源站。要做完整拉取次数与版本分布，需要接入 ESA 访问日志，属于下一阶段。

### 12.4 当前能力清单

已完成：多应用、自定义类型与字段、草稿与发布、回滚、审计、发版预检与强制发布、账号登录与会话、ESA 刷新提交、源站访问统计、管理界面。

未完成：ESA 刷新任务轮询、ESA 访问日志接入与完整拉取看板、`package_info` 与 `latest` 一次事务发布、GitHub Release 自动生成草稿。

## 13. v4：历史预览与可配置的发布来源

### 13.1 历史预览

1. 新增 `GET /api/v1/apps/{app}/documents/{type}/revisions/{revision}`，返回该版本的完整内容与说明。
2. 管理界面「发布历史」每行增加「预览」，弹窗分两个页签：按字段树渲染的只读内容、与当前版本逐字段对比。
3. 预览弹窗底部可直接回滚到该版本，回滚仍走发布流程并生成新 revision。

### 13.2 发布来源配置

`apps` 表新增 `release_source`（`github` 或 `self`）与 `github_repo`，每个应用独立配置，管理界面「应用设置」可改。

1. `github`：比对 GitHub Release 的 tag、资源状态、大小与 `digest`，再校验 CDN 文件哈希。适用于安装包由 GitHub 发布、CDN 反向代理或同步的场景。
2. `self`：跳过 GitHub，只校验 CDN 文件与 JSON 中的 `sha256`。适用于完全自分发、没有 GitHub Release 的项目。该模式要求必须提供 `sha256`，否则无法确认完整性。
3. 全局 `GITHUB_REPO` 只作为默认值的兜底，具体以应用设置为准。

### 13.3 预检细节修正

1. `package_info` 常常不带下载地址，预检会自动借用同版本 `latest` 的 `download_url`、`file_size`、`sha256`，不再在第一步就中断。
2. CDN 探测顺序：`HEAD` 取 `Content-Length`；拿不到时用 `Range: bytes=0-1023` 读 `Content-Range`；仍拿不到就下载整包计算哈希，并用下载长度校验文件大小。
3. 新增独立预检接口 `POST /api/v1/apps/{app}/documents/{type}/preflight`，不写库、不发布，返回 `validation`、`issues` 与 `checks`，管理界面「预检」按钮直接展示检查表。
4. 发布时仍自动执行预检；失败返回 409，强制发布需输入版本号二次确认。

## 14. v5：账号可改、自动发版检查与加速镜像

### 14.1 账号改为数据库存储

1. 新增 `users` 表，密码使用 scrypt 加随机盐存储为 `salt:hash`。
2. 首次启动若表为空，用 `ADMIN_USERNAME` 与 `ADMIN_PASSWORD` 初始化；之后以数据库为准，环境变量不再覆盖。
3. `PUT /api/v1/account` 校验当前密码后可改用户名与密码；修改成功清空所有会话并清 Cookie，需要重新登录。
4. 管理界面侧栏「账号」打开修改弹窗，用户名与两个密码框。

### 14.2 自动发版检查

1. 新增 `release_checks` 表，保存每次检查的时间、结果、摘要与完整明细（检查项与问题）。
2. 服务启动 8 秒后跑一次，之后按 `RELEASE_CHECK_INTERVAL_MIN`（默认 15 分钟）循环；`RELEASE_CHECK=off` 关闭。
3. 每次检查做三件事：对线上内容跑完整预检；GitHub 模式下取 `releases/latest` 与线上版本比较，落后则记为问题；写入明细。
4. 接口：`GET /api/v1/release-checks?app=&limit=` 与 `POST /api/v1/release-checks/run`。
5. 管理界面「发版检查」页显示历史结果、手动触发与详情弹窗。检查只读，不发布。

### 14.3 加速镜像

1. `apps` 表新增 `mirror_template`，支持 `{version}`、`{tag}`、`{file}` 占位符。
2. 预检在 CDN 与 GitHub 校验后追加镜像检查：探测可达性、长度；有 `sha256` 时下载镜像文件比对哈希，无哈希时只比较大小。
3. 镜像不可达或哈希不一致会阻止发布，可在强制发布里选择继续。
4. 界面「应用设置」新增镜像模板输入与占位符说明。

### 14.4 当前验证

1. 账号：改密码后旧密码 401、新密码 200，改回成功，会话被清空。
2. 发版检查：自动检查写入 2 条通过记录；手动触发后增加到 4 条。
3. 镜像：以 CDN 地址作为镜像模板，预检显示「加速镜像 可访问」「镜像哈希 一致」。
4. 单元测试仍为 17 条全部通过。

## 15. v6：管理功能与内容分离

原先把内容类型与后台功能平铺在同一个菜单里，类型一多就分不清「这是内容」还是「这是功能」。现在按三层组织：

1. 内容：当前应用的内容类型，数量随应用变化。
2. 应用：内容类型（字段维护与新建）、发版检查、访问统计，作用范围是当前应用。
3. 系统：审计日志，以及底部的应用设置、账号、退出。

同时把「字段管理」从内容编辑页移到「内容类型」页，编辑页只负责填内容。新建类型也随之外移，避免在编辑某个类型时误改结构。

移动端把三个分组压成一行横向滚动，隐藏分组标题，用分隔线区分；实测 390px 下 11 个入口可见、页面无横向溢出。

## 16. v7：GitHub 访问代理与文件哈希核对

镜像与代理是两条不同的链路：镜像是给用户下载用的对外地址；代理是后台访问 GitHub 的通道，用于查询 Release 与下载安装包。

### 16.1 配置

`apps` 表新增两个字段：

1. `github_proxy_template`：代理模板，必须包含 `{url}`，例如 `https://gh-proxy.com/{url}`。API 请求与安装包下载都会经过它。
2. `verify_github_download`：是否实际下载 GitHub Release 里的安装包核对 sha256。默认关闭，因为 29 MB 级的文件会明显拖慢预检。

管理界面「应用设置」提供两项：代理模板输入框、下载校验开关。

### 16.2 行为

1. 未配置代理时，GitHub API 走直连；国内网络可能失败，此时会给出「无法访问 GitHub Release」。
2. 配置代理后，`api.github.com` 与 `github.com` 两种地址都会替换进模板。
3. 开启下载校验后，预检会下载安装包、计算 sha256、与 JSON 中的值比较，结果记为「GitHub 文件哈希」。
4. 下载超时为 180 秒；失败会记为问题并提示「可配置代理」。
5. GitHub 元数据检查与文件下载检查分开记状态，文件下载失败不会把 Release 本身标成失败。

### 16.3 实测

使用 `https://gh-proxy.com/{url}` 作为代理，开启下载校验：

1. `GitHub 哈希` 通过，值 `b7da8c2e…`。
2. `GitHub 文件哈希` 通过，与 JSON 中的 sha256 一致。
3. `GitHub Release` 通过，tag `v1.2.1`。
4. 完整预检耗时约 1 分 54 秒，主要耗在 29 MB 安装包经代理下载。

因此默认把「下载校验」关闭，只在发版前手动开启一次；日常发布依赖 GitHub `digest` 与 CDN/镜像哈希即可。

## 17. v8：下载地址选择器

发布类内容的 `download_url` 不再手输，改成三选一：

1. GitHub Release：后端通过代理拉取最近 10 个 Release 与资源列表，默认选中与当前版本同名的 tag 与 `app-release.apk`，地址取资源的 `browser_download_url`。
2. 自建镜像：读取应用的镜像模板，用 `{version}`、`{tag}`、`{file}` 生成地址，模板可在选择器里临时改。
3. 手动填写：保留原来的自由输入。

实现方式：

1. 新增 `GET /api/v1/apps/{app}/releases`，走应用配置的 GitHub 代理与 Token。
2. 新增 `ReleaseUrlPicker` 组件，编辑页在 `package_info` 与 `latest` 类型下渲染，原表单里的下载地址字段被过滤掉，避免两处输入。
3. 选择器只往 `body.download_url` 写值，仍需保存草稿与发布，发布前照常预检。
4. 应用配置异步加载，选择器等 `githubRepo` 到位后再拉列表，加载成功后自动切回 GitHub 模式。

## 18. 自查与修复记录

本轮按「会出错的地方优先」做了一次代码审查，改动如下。

### 18.1 已修复

1. 多应用导出互相覆盖：导出文件原先统一写 `${type}.json`，两个应用有同名类型时后者覆盖前者。改为默认应用写根目录、其他应用写 `<app>/<type>.json`，刷新 URL 同步按应用生成。
2. 审计操作者写死为 `admin`：改为 Token 调用记 `token`，页面操作记当前登录用户名。
3. GitHub 模式清空仓库后仍然「预检通过」：原因是用全局仓库兜底。改为只认应用配置，未配置仓库直接判失败。
4. 未登录请求也会计入登录限流：扫描器打几次 401 就能把管理员 IP 锁住。改为只有登录失败计数，普通 401 不计数。
5. 应用名可以为空：新建与修改都加了非空与长度校验。
6. 定时检查可能重入：上一次未结束时跳过本轮。
7. 前端登录过期没有反馈：接口返回 401 时广播事件，界面自动退回登录页。
8. 关闭页面时不提示未保存修改：加了 `beforeunload` 提示。
9. 删除未使用的 `schemas/index.ts`、`passwordMatches`、`usernameMatches` 与恒等函数。

### 18.2 仍然存在、暂未处理

1. 预检与手动发版检查是同步请求，开启「从 GitHub 下载安装包」后单次可达两分钟，前置代理或网关可能先超时。应改为后台任务加轮询。
2. 只有单账号，没有角色与最小权限；登录即拥有全部写权限。
3. 数据库没有自动备份，设计文档里的 `VACUUM INTO` 仍靠人工执行。
4. 导出文件与数据库之间没有对账任务，手工改文件或导出失败不会被发现。
5. 多应用导出目录已隔离，但部署侧上传脚本尚未按 `<app>/` 目录发布，需要同步改。
6. 统计只有源站回源次数，未接 ESA 访问日志，看不到真实拉取量与缓存命中率。
7. 切换内容类型时只提示关闭页面，草稿未保存的修改在切换后会丢失，没有路由级拦截。
8. 请求体没有大小上限，超大的 JSON 会占用内存。
9. 日志只输出到标准输出，没有轮转与保留策略。
10. 第三方 GitHub 代理的可用性不受控，失败会阻塞发布，只能强制绕过。

### 18.3 验证

1. 导出隔离：测试应用发布后文件位于 `data/export/export-check/demo_doc.json`，默认应用仍在根目录。
2. 空仓库：清空 `githubRepo` 后预检返回「发布来源是 GitHub，但没有配置仓库」，恢复后通过。
3. 限流：连续 6 次未授权请求后，正确密码登录仍为 200。
4. 审计：Token 操作记录为 `token`，不再是 `admin`。
5. 单元测试 17 条通过。

## 19. v10：异步预检、自动备份、导出对账与其他收尾

本轮处理自查遗留项，单人使用与 ESA 日志接入按你的意见暂不做。

### 19.1 预检改为后台任务

1. `POST /api/v1/apps/{app}/documents/{type}/preflight` 默认立即返回 `202` 与 `jobId`，任务在进程内执行，最多保留 30 分钟。
2. `GET /api/v1/jobs/{id}` 返回 `status`（`running`/`done`/`failed`）、结果与错误。结果字段为 `valid`、`validation`、`issues`、`checks`、`bodyHash`。
3. 需要同步结果时加 `?sync=1` 或传 `{"sync":true}`，命令行与脚本可用；`{"fast":true}` 跳过整包下载。
4. 界面点「预检」后按钮进入 loading，每 1.5 秒轮询一次，最长等 5 分钟。
5. 预检结果按内容哈希缓存 15 分钟。发布时携带 `preflightJobId` 且内容未变，直接复用，不再重复下载安装包。

发布时的预检改为快检（`deep:false`）：只做地址可达、长度、GitHub 元数据与 `digest` 比对，不下载整包算哈希，返回里会显示「发布快检未下载整包，完整校验请点预检」。实测发布耗时从 23 秒降到 2.7 秒。完整校验仍在显式预检里做。

### 19.2 请求体上限

`readJson` 先比 `Content-Length`，再比实际字节数，超过 `MAX_BODY_BYTES`（默认 1 MB）返回 413。实测 1.2 MB 请求体返回 413。

### 19.3 数据库自动备份

1. 启动 15 秒后执行一次，之后按 `BACKUP_INTERVAL_HOURS`（默认 24）循环，`BACKUP=off` 关闭。
2. 使用 `VACUUM INTO` 生成 `backups/content-YYYYMMDD-HHmmss.db`，保留最近 `BACKUP_KEEP`（默认 14）份，多余自动删除。
3. 备份结果写日志与审计（`db.backup`），失败只记录不阻塞服务。
4. 手动执行：`npm run backup`。

### 19.4 导出对账

1. 新增 `verifyAllExports` 与 `reconcileExports`：逐份比较数据库序列化结果与 `export/` 文件，区分「文件缺失」与「内容不一致」。
2. 服务启动 4 秒后自动对账，有差异按数据库重写并写审计（`export.reconcile`）。
3. 接口：`GET /api/v1/exports/verify`、`POST /api/v1/exports/reconcile`。
4. 界面「发版检查」页新增「导出对账」区块，显示已检查份数、差异列表与「按数据库重写」按钮。
5. 命令行：`npm run export:verify`，加 `--fix` 重写；`npm run export:all` 导出全部应用，输出与 CDN 一致的相对路径，可直接用于上传脚本。
6. 实测：删除 `notice.json`、篡改 `feature_flags.json` 后对账识别出 1 处缺失与 1 处不一致，重写后归零。

### 19.5 日志轮转

1. 新增 `src/logger.ts`，写 `data/logs/app-YYYY-MM-DD.log`，JSON Lines，每行含时间、级别、消息与字段。
2. 保留 `LOG_RETENTION_DAYS`（默认 14）天，写入时与启动时都会清理过期文件；同时保留标准输出。
3. 错误处理、预检任务失败、备份、定时检查、启动与对账都改为写日志。

### 19.6 GitHub 代理失败回退

代理不可用时自动改走直连，并在检查项里记「GitHub 代理 失败，已回退直连」。避免第三方代理故障直接阻塞发布。

### 19.7 切换内容前拦截未保存修改

1. 编辑页把未保存状态上报给外层；点击菜单切换类型或切换应用时弹确认框，默认按钮是「留在当前页」。
2. 取消后菜单高亮保持当前页，不会出现「高亮变了但内容没变」。

### 19.8 仍未处理

1. 角色与最小权限（只做了单账号）。
2. ESA 访问日志接入与完整拉取量看板。
3. 未保存修改只在切换内容与关闭页面时拦截，浏览器刷新以外的前进后退未处理。
