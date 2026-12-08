# 远端内容后台设计文档（草案 v2）

状态：待确认
日期：2026-11-30
范围：App 与落地页依赖的远端 JSON 的编辑与发布

## 0. 结论摘要

1. 看完 App 源码，远端内容不是一份 JSON，而是六类：更新信息、公告、校历、常用链接、功能开关、感谢名单。落地页另有一份 `latest.json` 与更新信息的内容重叠。
2. 这些文件全部由客户端从 CDN 直接读取，且都带内置兜底，接口失败不影响使用。后台的价值在于「改得快、改得对、错了能退」，不在高并发。
3. 开源 CMS 里没有合适的：PocketBase 卡在 SQLite 单机，Decap 与 Sveltia 走 Git 提交，发布有构建延迟；Payload、Directus、Strapi 为六份小 JSON 引入数据库和整套后台，维护成本高于收益。
4. 建议自建一个内容发布服务：Node 20 加 Hono 4，同一份代码跑在 VPS 与 serverless；内容按类型存成 JSON 文档，发布时校验、快照、写指针、刷新 CDN。
5. 一个硬约束：App 里的地址是编译期常量（`RemoteEndpoints` 用 `String.fromEnvironment`），换域名必须发新版，旧版本仍读旧地址。因此后台必须接在现有 CDN 地址后面，或推送到现有对象存储路径。

## 1. 现状盘点

### 1.1 App 端依赖的远端文件

定义在 `lib/services/remote_endpoints.dart`，读取逻辑在 `lib/services/remote_content_service.dart`。

| 文件 | 用途 | 内容 | 变更频率 | 客户端兜底 |
| --- | --- | --- | --- | --- |
| `package_info.json` | 检查更新 | 版本号、构建号、SHA256、更新说明 | 每次发版 | 无更新提示 |
| `notice.json` | 公告弹窗 | 公告列表，支持版本区间与生效时间 | 不定期 | 不显示公告 |
| `semester_dates.json` | 开学日期 | 各学期第 1 周周一日期 | 每学期 | 向教务系统查询 |
| `common_links.json` | 常用链接 | 分组与链接条目 | 偶发 | 内置链接表 |
| `feature_flags.json` | 功能开关 | 布尔开关与推广位文案 | 偶发 | 全部关闭 |
| `credits.json` | 感谢名单 | 分组与成员 | 偶发 | 内置名单 |

实测：`credits.json` 当前返回 404，App 使用内置名单，功能正常。其余五份均为 200。

### 1.2 落地页依赖的远端文件

`script.js` 第 31 行拉取 `https://course-cdn.njust.store/latest.json`，只读 `version` 与 `download_url`，失败回退到 GitHub Releases 链接。字段与 `package_info.json` 有大量重叠，但文件名、字段名、用途都不同。建议合并为一份，方案见 4.10。

### 1.3 字段现状

`package_info.json`：

```json
{
  "version": "v1.2.1",
  "versionCode": 10122,
  "sha256": "b7da…",
  "notes": "梨课程 v1.2.1 发布说明…",
  "url": "可选，更新详情页",
  "force": false,
  "test": false,
  "downloadUrl": "可选，含 {new_version} 占位符"
}
```

`notice.json` 每个条目的字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | string | 去重标识，缺省时退化为标题 |
| `title` | string | 标题 |
| `body` | string | 正文，纯文本，可多行 |
| `url` | string | 可选，详情链接 |
| `level` | string | 可选，`warning` 表示强调样式 |
| `minVersion` | string | 可选，只对不低于该版本的客户端展示 |
| `maxVersion` | string | 可选，只对不高于该版本的客户端展示 |
| `startAt` | string | 可选，ISO 8601，含该时刻生效 |
| `endAt` | string | 可选，ISO 8601，含该时刻下线 |

`semester_dates.json`：`schema`、`updatedAt`、`note`、`semesters[]`，每项含 `term`、`name`、`startDate`。

`common_links.json`：`version`、`groups[]`，每组含 `title`、`icon`、`links[]`，每条含 `title`、`url`。

`feature_flags.json`：扁平布尔值与推广字段，当前为 `baiduNetdisk`、`baiduPromo`、`baiduPromoText`、`baiduPromoUrl`。代码按「缺失即关闭」处理。

`credits.json`：`sections[]`，每节含 `title`、`members[]`，成员可写字符串或 `{name, avatar}`。

### 1.4 客户端行为，决定了发布要求

1. 任何请求失败都静默处理，返回空值或内置兜底，不报错、不弹窗。
2. 请求不带缓存参数，也不处理 ETag，是否拿到新内容完全取决于 CDN 缓存策略。
3. 所有地址是编译期常量，支持 `--dart-define` 覆盖，只在构建时生效。
4. 公告按版本区间与绝对时刻过滤，版本比较只取版本名部分。
5. 功能开关拉取失败按全部关闭处理，这是保守但正确的策略，发布时不能引入「缺字段即开启」的语义。

### 1.5 现有流程的问题

1. 六份文件靠手工编辑与上传，字段拼错只能靠客户端兜底掩盖，问题不会暴露。
2. 没有历史与回滚，改坏之后只能凭记忆恢复。
3. 没有审计，谁改的、改了什么无法追溯。
4. 发版时要同时改 `package_info.json` 与 `latest.json`，两份内容不一致会出现「App 提示新版本、落地页还显示旧版本」。
5. CDN 缓存没有主动刷新，改完到生效时间不确定。
6. 校验缺失：`common_links.json` 里写错一个 URL、`semester_dates.json` 里日期格式不对，都不会在发布前被发现。

## 2. 需求

### 2.1 功能

必须做：

1. 六类内容的新增、编辑、发布、下线。
2. 发布前按类型校验：JSON 结构、字段类型、URL 协议、日期格式、版本号格式、SHA256 长度。
3. 每次发布生成不可变快照，保留历史，一键回滚。
4. 发版时把 `package_info.json` 与 `latest.json` 作为一个事务一起发布，避免两份不一致。
5. 发布后刷新 CDN，或给出可验证的生效时间。
6. 单管理员登录，写操作鉴权，读接口公开。
7. 审计日志：时间、动作、文件、字段差异、来源 IP。

可选：

1. 公告定时上下线预览：按当前时间模拟，检查哪些公告会展示。
2. 常用链接失效检测：定期对每个 URL 发 `HEAD`，标出 4xx 与 5xx。
3. 灰度：功能开关按版本区间下发（客户端目前不支持，需要先改 App）。

不做：

1. 多用户与细粒度权限。
2. 图片与附件上传，头像仍走外链。
3. 博客文章编辑。
4. 应用内其他数据（课程、成绩等）的存储。

### 2.2 非功能

| 项目 | 要求 |
| --- | --- |
| 部署 | 同一份代码支持常驻进程与 serverless |
| 数据持久化 | 不依赖外部数据库，服务器用文件，serverless 用 KV |
| 生效时间 | 发布后 1 分钟内生效，可验证 |
| 可用性 | 读接口可被 CDN 缓存，源站故障不影响已发布内容 |
| 安全 | HTTPS、Bearer Token、限流、CSP |
| 体积 | 镜像不超过 100 MB，管理页面不超过 100 KB |
| 备份 | 每次发布即快照，保留最近 50 份 |

## 3. 开源产品调研

| 产品 | 形态 | 数据存储 | serverless | 管理界面 | 结论 |
| --- | --- | --- | --- | --- | --- |
| PocketBase | Go 单二进制 | SQLite | 不支持，单机单写入 | 内置 | 最接近，但 0.40.x 且无法多实例 |
| Decap CMS | 纯前端后台 | Git 仓库 | 无后端 | 有 | 编辑体验好，发布要等构建，且需 OAuth 代理 |
| Sveltia CMS | 纯前端后台 | Git 仓库 | 无后端 | 有，移动端可用 | 同上，仍是 beta |
| Payload CMS | Node 与 Next.js | Postgres 或 MongoDB | 支持 | 有 | 为六份 JSON 引入数据库，过重 |
| Directus | Node | 多种 SQL | 需常驻 | 有 | 同上，且为 MSCL 许可 |
| Strapi | Node | 多种 SQL | 官方不建议 | 有 | 同上，v5 为商业许可 |
| Supabase | BaaS | Postgres | 托管 | Studio | 不是 CMS，引入外部依赖 |

结论与上一版一致：没有产品同时满足「六类小文档的快速编辑」「服务器与 serverless 同源」「原子发布与回滚」。但看完 App 后有一个新判断：如果只做编辑、不要求秒级生效，Decap 或 Sveltia 配合现有仓库是可行方案，代价是要先有构建与上传流水线。当前仓库没有 CI，部署靠手工，所以自建仍然更直接。

## 4. 方案设计

### 4.1 技术选型

Node 20 加 TypeScript 加 Hono 4。Hono 基于 Web 标准，`app.fetch` 可以挂到 Node、Cloudflare Workers、Vercel、AWS Lambda；首版只用 Node 入口。

存储选用 SQLite（`better-sqlite3`），原因：

1. 只有七份文档与一份统计明细，单进程写入，SQLite 足够。
2. 需要事务：一次发布要同时写历史、更新当前版本、写审计，文件系统做不到原子提交。
3. 单文件即数据库，备份是复制文件，迁移是复制文件，不需要维护数据库进程。
4. 支持 WAL 模式，读不阻塞写，管理页面查询与发布可以并行。
5. 后续要换 Postgres，只需替换数据访问层实现，SQL 集中在少量文件里。

数据访问层定义 `ContentRepository`、`AuditRepository`、`EventRepository` 三个接口，首版由 SQLite 实现。SQLite 打开 `journal_mode=WAL`、`busy_timeout=5000`、`foreign_keys=ON`。

### 4.2 数据模型

通用文档表，不按文件建表：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `type` | string | 主键，`package_info`、`notice`、`semester_dates`、`common_links`、`feature_flags`、`credits`、`latest` |
| `revision` | number | 自增，用于并发控制与回滚 |
| `status` | string | `draft` 或 `published` |
| `body` | text | JSON 文本，结构由该类型的 JSON Schema 约束 |
| `schemaVersion` | number | 内容结构版本，用于未来迁移 |
| `updatedAt`、`updatedBy` | string | 最后修改时间与操作者 |
| `note` | string | 本次修改说明，进入审计 |

历史表与当前表分开：`revisions` 保存每次发布的完整 `body`，主键为 `(type, revision)`；`documents` 只保存当前版本。回滚就是把历史行复制成新 revision 再切换，不修改旧行。

每种类型配一份 JSON Schema，发布前用 ajv 校验。校验规则要点：

1. `package_info`：`version` 匹配 `^v?\d+\.\d+\.\d+`，`versionCode` 为正整数，`sha256` 为 64 位小写十六进制，`notes` 不超过 20 KB。
2. `notice`：`id` 唯一，`startAt` 早于 `endAt`，`minVersion` 不高于 `maxVersion`，`url` 必须 https。
3. `semester_dates`：`startDate` 为 `YYYY-MM-DD`，且是周一；`term` 匹配 `^\d{4}-\d{4}-[12]$`。
4. `common_links`：分组标题非空，链接地址为 https 或 http，单文件不超过 100 条。
5. `feature_flags`：只允许布尔值与已知的推广字段，未知键拒绝，避免拼写错误导致开关失效。
6. `credits`：章节标题非空，成员名非空。

### 4.3 存储布局

数据库是唯一事实源，JSON 文件是发布产物，两者分开：

```
data/
├── content.db              # SQLite：documents、revisions、audit、events
├── export/                 # 发布产物，供静态服务器读取或上传对象存储
│   ├── package_info.json
│   ├── latest.json         # 过渡期投影，30 天后停用
│   ├── notice.json
│   ├── semester_dates.json
│   ├── common_links.json
│   ├── feature_flags.json
│   └── credits.json
└── backups/
    └── content-2026-11-30.db
```

表结构：

```sql
CREATE TABLE documents (
  type           TEXT PRIMARY KEY,
  revision       INTEGER NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('draft', 'published')),
  body           TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  note           TEXT,
  updated_at     TEXT NOT NULL,
  updated_by     TEXT NOT NULL
);

CREATE TABLE revisions (
  type        TEXT NOT NULL,
  revision    INTEGER NOT NULL,
  body        TEXT NOT NULL,
  note        TEXT,
  created_at  TEXT NOT NULL,
  created_by  TEXT NOT NULL,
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

CREATE TABLE events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ts          INTEGER NOT NULL,
  name        TEXT NOT NULL,
  install_hash TEXT NOT NULL,
  session_id  TEXT NOT NULL,
  app_version TEXT,
  build       INTEGER,
  platform    TEXT,
  os_version  TEXT,
  locale      TEXT,
  duration_ms INTEGER,
  props       TEXT
);

CREATE INDEX idx_events_ts ON events(ts);
CREATE INDEX idx_events_name ON events(name, ts);
```

文件模式的价值只剩两个：给人看，以及给静态服务器或对象存储读取。数据库损坏时可以从最近一次导出的 JSON 重建当前版本，但历史会丢失，所以备份以数据库文件为准，每日用 `VACUUM INTO` 生成一份副本，保留 14 天。

### 4.4 接口

| 方法 | 路径 | 鉴权 | 说明 |
| --- | --- | --- | --- |
| GET | `/content/:type.json` | 否 | 公开读取，等价于现有 CDN 文件，字段完全一致 |
| GET | `/api/v1/documents` | 是 | 列表，含草稿 |
| GET | `/api/v1/documents/:type` | 是 | 当前文档与最近 20 个历史版本 |
| PUT | `/api/v1/documents/:type` | 是 | 保存草稿，带 revision 做乐观锁 |
| POST | `/api/v1/documents/:type/publish` | 是 | 校验、快照、切换当前指针、刷新 CDN |
| POST | `/api/v1/documents/:type/rollback/:rev` | 是 | 回滚到指定版本 |
| POST | `/api/v1/releases` | 是 | 一次发布 `package_info` 与 `latest`，事务性 |
| GET | `/api/v1/audit` | 是 | 审计日志，分页 |
| GET | `/api/v1/health` | 否 | 健康检查 |
| GET | `/admin` | 会话 | 管理界面 |

公开接口的响应头：`ETag`、`Cache-Control: public, max-age=60, stale-while-revalidate=300`。发布后主动刷新 CDN，两者配合。

### 4.5 发布流程

1. 校验 Schema 与业务规则。
2. 对 `downloadUrl` 与 `common_links` 中的地址做 `HEAD` 探测，4xx 与 5xx 阻止发布，超时可跳过并记录警告。
3. 事务写入：插入 `revisions` 行，更新 `documents` 的 revision 与 body。发版时 `package_info` 与 `latest` 在同一事务内提交，任一失败则两者都不切换。
4. 导出文件：事务提交后按 Schema 序列化到 `export/`，每个文件先写临时文件再 rename。导出失败不回滚数据库，标记为「待导出」并重试。
5. 调用 ESA `PurgeCaches` 刷新本次变更的文件，任务 ID 与结果写入审计。
6. 审计：记录字段级差异、操作者与来源 IP。

数据库与导出文件的顺序不能颠倒：先提交事务再导出，导出失败可以重试；先导出再提交，一旦提交失败就会出现「文件已更新、数据库没有记录」的不一致。

### 4.6 管理界面

原则：以表单为主，用户看到的是现有内容与现有值，点选即可修改；JSON 原文件只作为高级模式，折叠在角落，用于批量粘贴与排查问题。

#### 4.6.1 全局结构

1. 左侧是七类内容，带状态点：有草稿未发布时显示橙色，线上正常显示灰色。
2. 顶栏固定显示三件事：当前线上版本或更新时间、草稿状态、发布按钮。发布按钮上直接标出变更数量，例如「发布 3 项变更」。
3. 每个类型页由三部分组成：现状卡片、编辑区、历史抽屉。

#### 4.6.2 各类型界面

| 类型 | 主视图 | 编辑控件 | 特有交互 |
| --- | --- | --- | --- |
| 更新信息 | 当前线上版本卡片：版本号、构建号、发布时间、下载地址、文件大小 | 版本号、构建号、下载地址、更新说明、强制更新开关、测试通道开关 | 「从 GitHub Release 导入」按钮，自动填版本、构建号、SHA256 与说明；下载地址旁显示探测结果 |
| 公告 | 公告列表，每行带状态徽标：生效中、未开始、已过期、已下线 | 标题、正文、详情链接、强调样式、版本区间、生效时间、下线时间 | 「立即下线」直接生效；新建时可预览 App 弹窗样式；版本区间用两个下拉框选择，不让人手输 |
| 校历 | 学期表格：学期、开学日期、来源 | 学期下拉、日期选择器 | 日期选完即时提示「不是周一」；与教务返回的日期不一致时标黄 |
| 常用链接 | 分组卡片，组内条目按顺序排列 | 分组标题、图标、条目标题、地址 | 条目可拖拽排序；地址实时校验；巡检发现的 404 显示红色徽标 |
| 功能开关 | 开关列表，每行一个功能，显示当前状态与最近变更时间 | 布尔开关、推广位文案与链接 | 关闭操作二次确认；发布后显示「已生效」或「刷新中」 |
| 感谢名单 | 分组卡片 | 分组标题、成员标签、头像地址 | 成员以标签形式增删，支持批量粘贴名单 |

#### 4.6.3 发布与历史

1. 发布前展示差异摘要，用中文标签而不是字段名，例如「版本号：v1.2.1 → v1.2.2」「下载地址已更新」「新增公告 1 条」。
2. 涉及删除、下线、关闭开关的操作，发布前要求二次确认；版本发布要求输入版本号确认。
3. 历史抽屉按时间倒序列出每次发布：时间、操作者、变更摘要、回滚按钮。回滚同样走发布流程，生成新的 revision。
4. 发布后显示三段状态：数据库已提交、文件已导出、CDN 刷新中或已生效，失败的那一段可直接重试。

#### 4.6.4 移动端

1. 卡片式布局，底部固定「保存草稿」与「发布」两个按钮。
2. 高频操作控制在两步内：关掉某个开关、下线某条公告。
3. 表格类内容在窄屏改为纵向卡片，不出现横向滚动。

#### 4.6.5 技术实现

1. 前端用 Vue 3 加 Vite，构建产物由后端静态托管，与内容接口同源，不额外配置 CORS。
2. 抽取共享字段组件：单行文本、多行文本、地址、日期时间、版本号、开关、重复项列表、分组列表。
3. 前端校验只做即时提示，最终以服务端 Schema 校验为准，两者规则来自同一份 Schema，避免不一致。
4. 不采用通用的 JSON Schema 表单库。字段数量不多，但业务语义强，例如公告的版本区间与时间窗、链接的分组排序、版本号的构建号关联，通用库表达这些约束要写大量自定义组件，不如按类型手写布局。
5. 高级模式保留原始 JSON 编辑与格式化，进入前提示「此处修改不经过表单校验」，保存时仍然服务端校验。

### 4.7 鉴权与安全

1. `ADMIN_TOKEN` 存环境变量，长度不少于 32 位，写接口要求 Bearer。
2. 登录失败按 IP 限流，5 次失败锁 10 分钟。
3. CORS 只允许 `https://m.njust.store` 与本地开发地址。
4. 管理页面加 CSP，不加载外部资源。
5. 日志不输出 Token 与 Cookie。
6. 公开接口只读，禁止任何写方法。

### 4.8 部署与 CDN 集成

服务器：

```bash
docker run -d --name course-content \
  -p 8787:8787 \
  -v /srv/course-content:/app/data \
  -e ADMIN_TOKEN=*** \
  -e CDN_PURGE_TOKEN=*** \
  ghcr.io/<owner>/course-content:latest
```

serverless：Cloudflare Workers 绑定 KV，或 Vercel 加 Upstash，入口不同，业务代码相同。

CDN 有两条接入路径，取决于现有配置：

1. 回源模式：把 `course-cdn.njust.store/NJUSTSchedule/*.json` 的回源指向本服务，URL 不变，App 不用改。这是首选。
2. 推送模式：后台发布后把文件上传到对象存储的原路径。需要对象存储的写权限，刷新缓存仍要调 CDN 接口。

因为 App 的地址是编译期常量，不能靠「换个域名」解决，只能原地替换。

### 4.9 与客户端的兼容

1. 字段只增不改，删除字段必须先在客户端下线对应逻辑。
2. 保持「缺失即兜底」的语义，尤其 `feature_flags` 不能因为新增字段导致旧版本解析失败。
3. `credits.json` 目前 404，首次发布后客户端会从内置名单切到远端，需要核对两份名单一致。
4. `package_info` 与 `latest` 字段名不同（`versionCode` 对 `file_size` 等），后台内部统一模型，输出时各自映射，不要把两套字段混在一份文件里。

### 4.10 版本信息合并

现状是两份文件描述同一件事：`package_info.json` 给 App，`latest.json` 给落地页。两者的差异只有字段名和部分附加信息，且 App 的解析器已经同时接受 `downloadUrl` 与 `download_url`（`remote_notice.dart` 第 87 至 91 行），说明合并没有解析障碍。

结论：保留一份 `package_info.json` 作为唯一事实，落地页改为读它，`latest.json` 退化为兼容别名并逐步下线。

选择 `package_info.json` 而不是 `latest.json` 的理由：

1. App 的地址是编译期常量，换成 `latest.json` 必须发新版，且旧版本会永远读 `package_info.json`，两份都得留。
2. 反过来，落地页的 `script.js` 可以随时改，合并成本集中在可立即部署的一侧。
3. 旧版 App 对未知字段是忽略的，给 `package_info.json` 增加字段不会破坏任何已发布版本。

统一的字段定义：

| 字段 | 类型 | App 使用 | 落地页使用 | 说明 |
| --- | --- | --- | --- | --- |
| `version` | string | 是 | 是 | 展示版本号，`v1.2.1` |
| `versionCode` | number | 是 | 否 | 精确比较构建号 |
| `sha256` | string | 是 | 否 | 安装包校验 |
| `notes` | string | 是 | 可选 | 更新说明，落地页可用于展示更新日志 |
| `url` | string | 是 | 否 | 更新详情页 |
| `force` | boolean | 是 | 否 | 强制更新 |
| `test` | boolean | 是 | 否 | 测试版通道 |
| `download_url` | string | 是（兼容读取） | 是 | 安装包直链 |
| `file_name` | string | 否 | 可选 | 下载文件名 |
| `file_size` | number | 否 | 可选 | 字节数 |
| `published_at` | string | 否 | 可选 | 发布时间 |

迁移步骤：

1. 第一步，后台按统一模型生成 `package_info.json`，补齐 `download_url`、`file_name`、`file_size`、`published_at`。此时 `latest.json` 同时生成，内容为同一模型的投影，两份不会不一致。App 与落地页都不用改。
2. 第二步，改 `script.js` 读取 `package_info.json`，字段名用 `download_url`。部署后新访问的落地页走新文件。
3. 第三步，`latest.json` 继续生成至少 30 天，覆盖旧落地页的缓存与回退分支，之后停用。

注意事项：

1. `notes` 目前约 4 KB，落地页读取整份文件没有性能问题，但不要把它做成图片或富文本。
2. 合并后 `latest.json` 的 `action`、`repo`、`updated_at` 等脚本内部字段不再需要进入公开文件，可只留在审计日志里。
3. 若以后要把更新说明直接展示在落地页，直接从 `notes` 取，不再新增文件。

### 4.11 ESA 刷新缓存接入

阿里云 ESA 提供 `PurgeCaches` 接口（版本 2024-09-10），能力与用法如下：

| 项目 | 说明 |
| --- | --- |
| 必填参数 | `SiteId`（数字，可调 `ListSites` 获取）、`Type` |
| `Type` 取值 | `file` 按文件、`directory` 按目录、`hostname` 按主机名、`ignoreParams` 去参数、`purgeall` 全站 |
| 批量上限 | `file` 单次最多 1000 条 URL、10 个域名；`directory` 100 条 |
| 权限 | RAM 策略动作 `esa:PurgeCaches`，资源为 `site/{SiteId}` |
| 配套接口 | `DescribePurgeTasks` 查任务状态，`GetPurgeQuota` 查配额与已用量 |
| SDK | Node 使用 `@alicloud/esa20240910`，官方 OpenAPI Explorer 可直接生成调用代码 |

实现要点：

1. 七个文件都在 `course-cdn.njust.store/NJUSTSchedule/` 下，发布时把本次变更的完整 URL 收集起来，一次 `Type=file` 提交，不要用 `purgeall`。
2. 返回的任务 ID 写入审计，再用 `DescribePurgeTasks` 轮询到成功；接口成功只代表任务已受理，不代表已经生效。
3. 凭据放环境变量 `ESA_ACCESS_KEY_ID`、`ESA_ACCESS_KEY_SECRET`、`ESA_SITE_ID`，使用单独的 RAM 用户，只授予 `esa:PurgeCaches` 与只读查询，不要用主账号 AK。
4. 刷新失败不回滚内容：文件已经写入且是事实源，失败时重试并告警，同时依赖 `max-age=60` 兜底。
5. 每日刷新有配额，发布流程要合并请求，避免每次保存都刷一次。

### 4.12 部署形态

首版只做服务器部署，入口只有 Node 一个，数据库用 SQLite。serverless 与 Postgres 作为后续选项，接口层不绑定具体数据库，切换时只替换仓储实现。

### 4.13 输出格式

1. 对外仍然是 JSON 静态文件，不改格式、不改文件名、不改路径。
2. 数据库存的是业务对象，导出时按 Schema 序列化：UTF-8 无 BOM，2 空格缩进，键顺序固定，文件末尾保留换行。
3. 响应头为 `Content-Type: application/json; charset=utf-8`、`ETag`、`Last-Modified`、`Cache-Control: public, max-age=60, stale-while-revalidate=300`。
4. 不做动态接口的理由：App 与落地页的地址是编译期常量；CDN 缓存与源站故障隔离依赖静态文件；七份文件一天最多改几次，动态渲染没有收益。
5. 数字一律输出整数，不用浮点。可选字段是否省略由 Schema 决定，不能这次输出 `null`、下次省略。
6. 可追加 `generated_at` 与 `schema_version` 两个字段，客户端会忽略未知字段。
7. gzip 与 br 压缩交给 CDN，源站不预压缩。

## 5. 里程碑

| 阶段 | 内容 | 验收标准 |
| --- | --- | --- |
| M1 | 文档与七份 Schema 定稿 | 字段表与现有线上文件逐项对齐 |
| M2 | 只读接口与导入 | `GET /content/:type.json` 与线上文件字节级一致（字段顺序除外） |
| M3 | 写接口与发布、回滚 | 连续发布 3 次、回滚 2 次，客户端读到预期内容 |
| M4 | 管理界面 | 手机完成一次公告发布，耗时不超过 1 分钟 |
| M5 | 发版事务 | 一次操作同时更新 `package_info` 与 `latest`，两者一致 |
| M6 | 统计接入 | 客户端上报可用，看板能看到日活、版本分布与事件 Top 10 |
| M7 | CDN 刷新与失效链接巡检 | 发布后 1 分钟内生效，巡检报告可查 |

说明：serverless 适配推迟，原 M6 改为统计接入，`KvStore` 与 Workers 入口不在首版范围内。

## 6. 风险与待确认

1. CDN 刷新权限已具备（ESA `PurgeCaches` 可用），实现细节见 4.11；仍需确认 `SiteId` 与 RAM 子账号的授权范围。
2. 数据源冲突：目前 `package_info.json` 与 `latest.json` 由发版各自生成。按 4.10 合并后，后台是唯一写入口，`latest.json` 在过渡期作为投影生成，30 天后下线。
3. 部署形态已定为服务器，serverless 推迟，不再作为首版约束。
4. 是否要管博客：六类内容之外，博客仍由 VitePress 构建，暂不纳入。
5. 管理员人数：当前按单人设计，多人需要账号体系。

## 7. 接现成 CMS 的三条具体路径

### 7.1 Decap 或 Sveltia 加 GitHub Actions

做法：

1. 在仓库里建 `content/` 目录，放七份 JSON，文件名与线上一致。
2. 在站点加 `admin/` 目录，写 `admin/config.yml`，用 `files` 集合为每个文件建一套字段。
3. 认证用 GitHub OAuth。Netlify Identity 已于 2025 年弃用，可选自建 OAuth Worker 或 DecapBridge 托管认证。
4. 编辑保存后提交到 `main`，GitHub Actions 触发：用 ajv 按 Schema 校验，通过后用 `ossutil` 或 `rclone` 上传到对象存储原路径，再调 CDN 刷新接口。

优点：没有自建后端，编辑界面成熟，手机可用，历史就是 Git 历史，回滚就是 revert。

缺点与约束：

1. 从保存到生效要经历提交、构建、上传、刷新，通常一到三分钟；Actions 失败时内容不生效，需要人看日志。
2. 需要仓库写权限与 OAuth 代理，凭据管理从服务器转到 GitHub Secrets。
3. 编辑的是仓库里的文件，与线上文件之间隔了一次流水线，出问题时要判断是没提交、没构建，还是没刷新。
4. 不适合做紧急开关。功能开关要求十秒内生效，这条链路做不到。

适用：`credits`、`semester_dates`、`common_links` 这类低频内容。不适用：`feature_flags`、`notice` 的紧急下线。

### 7.2 PocketBase 常驻

做法：

1. 下载二进制或跑 Docker，建一个 `documents` 集合，字段为 `type`、`body`（JSON）、`revision`。
2. 用 `routerAdd` 注册 `GET /content/:type.json`，从集合里取最新一条，直接输出 `body`。
3. 管理界面用自带的，字段校验写在集合规则或 Hook 里。

优点：半小时能跑起来，自带账号体系与后台，单机维护成本低。

缺点：只有 SQLite，单机单写入，不能多实例；版本仍是 0.40.x，升级可能破坏兼容；serverless 不可用；包一层 CDN 才有的缓存与刷新仍要自己做。

### 7.3 Directus 或 Payload

做法：每类内容建一个集合或用单集合存 JSON，通过 REST 读取，再写一个导出任务把数据渲染成静态 JSON 上传 CDN。

适合：内容类型会持续增加、需要多角色权限、需要媒体库与版本对比。当前七份小文件用不上这些能力，引入后要维护数据库、迁移与升级，成本高于收益。

### 7.4 判定表

| 内容 | 变更频率 | 生效要求 | 建议 |
| --- | --- | --- | --- |
| `package_info`、`latest` | 每次发版 | 分钟级 | 自建发布服务，与 GitHub Release 联动 |
| `notice` | 不定期 | 分钟级，需可撤回 | 自建发布服务 |
| `feature_flags` | 偶发但要求快 | 秒级 | 自建发布服务，或独立的 KV 开关 |
| `common_links`、`credits`、`semester_dates` | 低频 | 小时级 | Decap 或 Sveltia 也够用 |

## 8. 让后台更完善的清单

### 8.1 必须补齐的发布语义

1. 多文件事务：`package_info` 与 `latest` 一次提交，要么都切换，要么都不切换。
2. 发布前回放：用与 App 相同的解析规则跑一遍草稿，确认能被旧版本解析，缺字段时给警告而不是等到线上。
3. 兼容性 diff：与上一版逐字段比较，删除字段、改类型、改枚举值必须二次确认，并提示影响的最低客户端版本。
4. 一键回滚与自动回滚：发布后连续探测 `/content/:type.json` 失败时自动切回上一版。
5. 审计可读：不只记「谁改了」，还要记「哪个字段从什么变成什么」。

### 8.2 提升效率

1. 从 GitHub Release 自动生成草稿：Webhook 触发后拉取 tag、release notes、asset 大小，算出 SHA256，人只做确认，避免手抄出错。
2. 预览地址：`?preview=<token>` 返回草稿内容，App 用 `--dart-define` 指向预览地址做真机验证。
3. 表单由 JSON Schema 生成，不手写。七类内容字段调整时只改 Schema，界面自动跟着变。
4. 手机端快捷操作：把「关闭某个开关」「下线某条公告」做成首页两个按钮，不进入表单。

### 8.3 质量与观测

1. 常用链接巡检：每天对 `common_links.json` 里的地址发 `HEAD`，4xx 与 5xx 汇总成报告。
2. 公告时间窗检查：发布前提示「这条公告在 3 天后才生效」「这条已过期」。
3. 校历校验：`startDate` 必须是周一，学期之间不重叠，与教务系统返回的日期比对。
4. 契约测试：把 App 的解析规则用 TypeScript 复刻一份，发布前对七份 JSON 跑一遍，任何一份解析失败就阻止发布。
5. 指标：发布次数、失败次数、从发布到 CDN 生效的耗时、回源率。

### 8.4 部署与存储的注意点

1. Cloudflare KV 是最终一致，写入后全球生效最长约 60 秒；做紧急开关时不能只依赖 KV，需要在 Worker 内保留一份内存值或改用 Durable Object。
2. 文件模式要保证写入目录与备份目录不在同一块盘，避免一次故障两份全丢。
3. 读接口失败时返回上一次成功内容，不要返回 5xx，客户端虽有兜底，但旧内容比空内容更接近正确。
4. 快照保留最近 50 份足够，超出部分归档到对象存储，不要无限增长。

## 9. 用户统计方案

### 9.1 目标与口径

要回答的问题：

1. 每天有多少人在用，周活与月活是多少，次日与 7 日留存如何。
2. 版本分布与平台分布，升级是否推进。
3. 哪些功能被真正使用，哪些入口没人点。
4. 会话时长与启动次数。
5. 落地页的下载按钮点击与转化。

明确不做：

1. 不采集账号、学号、课程、成绩、成绩单、位置与通讯录。
2. 不做跨设备识别，不做广告归因。
3. 不上报页面正文与用户输入内容。

### 9.2 现成方案对比

| 方案 | 覆盖 | 存储 | 自托管成本 | 能力 | 结论 |
| --- | --- | --- | --- | --- | --- |
| Umami | 仅网页 | Postgres 或 MySQL | 低，单容器 | 访问量、来源、事件、看板 | 适合落地页与博客，App 无官方 SDK |
| Aptabase | App 优先，含 Flutter SDK | Postgres 加 ClickHouse | 中，两套数据库 | 会话、事件、版本与系统分布 | 设计上不使用唯一标识，因此没有月活与留存 |
| Matomo | 网页加移动端 | PHP 加 MySQL | 中，需 PHP 环境 | 漏斗、留存、分群、目标 | 功能最全，Flutter 只有社区包，整体偏重 |
| Countly | 网页加移动端 | Node 加 MongoDB | 中 | 会话、事件、推送 | 社区版功能受限，运维面大 |
| 自建 | 网页加 App | SQLite 或 Postgres | 低，复用内容后台 | 指标自己定义 | 无第三方 SDK，数据不出服务器 |

### 9.3 建议

首版自建，接口挂在同一个内容后台里。理由：

1. 不需要额外维护 Postgres 与 ClickHouse，SQLite 足够支撑当前量级。
2. App 端只加一个 HTTP 上报器，不引入 SDK，安装包不增大。
3. 事件字段自己定义，版本、平台、功能名能与现有版本号体系对齐。
4. 看板与内容后台共用一个登录，不用再管一套账号。

如果只想看网页访问量，Umami 是成本最低的替代；如果只看 App 会话与事件、不需要留存，自托管 Aptabase 可用，但要接受两套数据库。

### 9.4 自建设计

客户端：

1. 首次启动生成 `install_id`（UUID v4），存本地，用户可在设置里重置。
2. 每次启动生成 `session_id`，前台停留超过 30 秒记为有效会话。
3. 事件先写本地队列，满 20 条或每 30 秒批量上报，失败丢弃最旧记录，队列上限 200 条。
4. 只上报事件名与数值属性，不上报输入内容。

事件字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `name` | string | 事件名，小写下划线，如 `app_open`、`page_view`、`feature_use` |
| `ts` | number | 毫秒时间戳，服务端校验偏差不超过 24 小时 |
| `install_id` | string | 匿名安装标识，服务端只存哈希 |
| `session_id` | string | 会话标识 |
| `app_version` | string | 如 `1.2.1` |
| `build` | number | versionCode |
| `platform` | string | `android`、`ios`、`web` |
| `os_version` | string | 系统版本 |
| `locale` | string | 语言 |
| `duration_ms` | number | 可选，页面或操作耗时 |
| `props` | object | 可选，最多 5 个键，值只能是字符串或数字 |

服务端：

1. `POST /api/v1/events` 公开接口，按 IP 限流，单次最多 50 条，单条不超过 1 KB。
2. 校验字段白名单，未知事件名记录一次后拒绝，防止拼写错误污染数据。
3. 不存 IP 与完整 UA，只从 UA 推导平台。
4. 明细保留 30 天，按天聚合表长期保留；每日凌晨聚合一次。
5. `GET /api/v1/stats?range=7d` 返回看板数据，需要管理员鉴权。

看板内容：

1. 顶部四个数字：今日活跃、7 日活跃、30 日活跃、今日事件数。
2. 趋势图：30 天日活与事件量。
3. 分布：版本、平台、系统版本。
4. 事件 Top 10 与会话时长分布。
5. 留存：次日与 7 日，按首次使用日期分组。

### 9.5 容量与隐私

1. 按 1 万日活、人均 20 个事件估算，每天 20 万条，30 天明细约 600 万行，SQLite 加索引可以承受；超过每月 500 万条时再考虑换 Postgres。
2. 采样策略：事件量超过阈值时，对非关键事件按 10% 采样，服务端按倍率还原。
3. 隐私政策需补充：采集哪些字段、用途、保留期限、如何重置标识、如何关闭上报。
4. 关闭上报后不生成 `install_id`，也不发送任何请求。

## 10. 内容地址版本化

新版本可以随发版切换地址，旧地址需要继续服务，两者用同一份文档，不做双写。

建议的新地址：`https://course-cdn.njust.store/content/v1/<type>.json`。如果愿意启用新子域，也可以用 `https://content.njust.store/v1/<type>.json`，好处是内容接口与安装包 CDN 解耦，坏处是多一张证书与一条回源配置。

旧地址 `/NJUSTSchedule/<type>.json` 与根目录 `/latest.json` 保留为别名：

1. 后端用一张路由表把旧路径映射到同一文档，读同一份数据库，不复制内容。
2. 旧路径响应增加 `Deprecation: true` 与 `Link: <新地址>; rel="successor-version"`，便于排查与新客户端引导。
3. 何时下线由拉取统计决定，连续 30 天没有请求再删除别名。
4. 字段层面同样只增不改，路径版本号升到 v2 时旧 v1 继续输出旧结构，由后台按版本投影，不要求客户端同时升级。

路径版本化的代价是每个版本都要保留投影逻辑。当前七份文件结构稳定，先只引入 v1 前缀与别名，不启用 v2，等真的需要改结构时再做投影。

## 11. 内容拉取统计

问题：管理员能否看到每份 JSON 被拉取了多少次。

结论：能，但不能只靠源站计数。CDN 命中时请求不会到源站，源站计数得到的是「回源次数」，不是拉取次数。两者都要，前者是内容热度，后者是缓存健康度。

数据来源优先级：

1. ESA 访问日志。ESA 支持把访问及回源日志投递到 SLS、OSS、S3、Kafka 或 HTTP，字段可自定义。用它统计最准确，且能拿到客户端 IP、URI、状态码、缓存状态与 User-Agent。
2. ESA 流量分析接口。`DescribeSiteTopData` 可以取 Top URI 的请求量，接入成本低，但没有 UA 维度，做不了版本分布。
3. 源站计数。在服务里按路径与日期累加，只能得到回源次数与未命中率，可作为实时补充。
4. 客户端上报。App 拉取成功后上报一次事件，能拿到真实客户端分布，但只有新版本才有，且会增加一次请求。

统计维度：

| 维度 | 说明 | 来源 |
| --- | --- | --- |
| 每份文件的拉取次数 | 按天、按 7 天 | 访问日志 |
| 缓存命中率 | 命中数除以总请求数 | 访问日志，源站计数辅助 |
| 客户端版本分布 | 从 UA 的 `LiKeCheng/<version>.<build>` 解析 | 访问日志 |
| 状态码分布 | 200、304、404、5xx | 访问日志 |
| 旧路径流量 | `/NJUSTSchedule/*` 与 `/latest.json` 的请求量 | 访问日志 |
| 回源次数 | 源站实际处理的请求 | 服务内计数 |
| 最近拉取时间 | 每份文件最后一次 200 | 访问日志或源站 |

存储与接口：

1. 新增 `fetch_daily` 表：日期、路径、客户端版本、状态码、缓存状态、次数。
2. 每天凌晨从 SLS 或 OSS 拉取前一天日志，聚合后入库，保留 180 天。
3. `GET /api/v1/content-stats?range=7d` 返回看板数据，需要管理员鉴权。
4. 看板先做四块：七份文件的拉取趋势、版本分布、缓存命中率、404 与旧路径流量。

注意：

1. 不要把客户端 IP 去重当作「用户数」，NAT 与移动网络会让结果偏差很大。需要人数时用第 9 节的 install_id。
2. 旧路径流量是下线别名的依据，比拍脑袋定时间可靠。
3. 404 突然升高通常意味着客户端请求了不存在的路径，优先排查发版与 CDN 配置。

## 12. 发版预检与一致性校验

核心顺序只有一条：先确认安装包已经在 CDN 上，再改 JSON 指针。反过来必然出现「指针指向不存在的文件」，这是唯一会造成大面积不可用的事故。

### 12.1 为什么不能自动跟随 GitHub 最新 tag

`GET /repos/{owner}/{repo}/releases/latest` 会排除草稿与预发布，但无法保证资源已经传完：Release 可以先创建，assets 后上传。自动把线上版本切到最新 tag，等于把发版权交给 GitHub 的操作时序，一旦上传中断就把用户推向 404。

正确做法是「检测 + 预检 + 人工确认」：后台发现新版本只提示，不自动发布；发布动作由管理员点确认，预检不通过就禁止发布。

### 12.2 三道校验

1. GitHub 侧：`GET /releases/tags/{tag}`，取 `tag_name`、`assets` 里 `app-release.apk` 的 `size`、`state`、`digest`。`digest` 形如 `sha256:...`，有它就不必下载安装包自己算；同时确认 `prerelease` 与 `draft` 为 false，`state` 为 `uploaded`。
2. CDN 侧：对 `download_url` 发请求，先 `HEAD` 拿 `Content-Length` 与 `Content-Type`，HEAD 不可用或没有长度时改用 `Range: bytes=0-1023`，从 `Content-Range` 读总长度。长度一致后，发布时完整下载一次计算 SHA256（约 29 MB，发布频率低，开销可接受）。
3. 指针侧：发布后从 CDN 读取 JSON（带时间戳参数绕过缓存），确认 `version` 与 `sha256` 已更新；不一致视为未生效。

判定：GitHub `digest`、CDN 实体 SHA256、JSON 里的 `sha256` 三者必须完全相同，`size` 与 `Content-Length` 必须相同。缺 `digest` 时以 CDN 实体哈希为准，并记录 GitHub 未提供。

### 12.3 对应的事故场景

| 场景 | 预检结果 |
| --- | --- |
| GitHub 有 Release，CDN 无文件 | 探测 404，阻止发布 |
| CDN 文件存在但上传被截断 | 长度或哈希不符，阻止发布 |
| CDN 上是同名旧包 | 哈希不符，阻止发布 |
| JSON 已改，CDN 缓存未过期 | 发布后探测 CDN 返回旧版本，自动回滚并告警 |
| CDN 返回 200 但是错误页 | Content-Type 不是 APK 或哈希不符，阻止发布 |
| GitHub 资源仍在上传 | `state` 不是 `uploaded` 或 `size` 为 0，阻止发布 |

### 12.4 漂移监控

每 10 至 15 分钟执行一次：

1. 对比 GitHub 最新正式 Release 的 tag 与当前发布版本。GitHub 更新而线上未更新时，在管理界面显示提示，不自动发布。
2. 对当前 `download_url` 做一次轻量探测，连续两次失败则告警。
3. 探测 CDN 上的 JSON 是否等于库内内容，防止有人手工改文件造成漂移。

GitHub 未认证限额为每小时 60 次，定时任务间隔放宽到 15 分钟即可；需要更频繁时配置 Token，限额为每小时 5000 次。接口结果缓存 10 分钟，管理界面刷新不直接打 GitHub。

### 12.5 实现落点

1. `src/release/verify.ts`：`inspectGithubRelease`、`inspectCdnAsset`、`downloadSha256`、`probePublishedJson`。
2. 发布接口对 `package_info` 与 `latest` 强制预检，失败返回具体原因，不允许 `force` 绕过；本地开发可用环境变量关闭。
3. 命令行 `npm run release:check -- v1.2.1`，发版前手动跑一次，输出三处哈希与长度。
4. 定时任务 `npm run release:watch`，结果写审计与通知。
5. 发布后 60 秒内执行一次 CDN 指针探测，失败自动回滚到上一版本并记录。
