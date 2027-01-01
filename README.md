# 灵犀工作台 · Lingxi Workbench

<div align="center">

**基于原生 JavaScript、Node.js 与 PostgreSQL 的中文项目协作工作台。**

一个人用它管项目，一群人用它协同办公。

[特性](#特性) · [快速开始](#快速开始) · [动态演示](#动态演示) · [应用场景](#应用场景) · [功能一览](#功能一览) · [内置 Agent](#内置-agent-助手) · [部署](#部署) · [技术架构](#技术架构) · [参与贡献](#参与贡献) · [许可](#许可)

</div>

---

## 这是什么？

灵犀工作台把项目管理里最常用的一整套能力——**任务、看板、甘特图、日历、目标、知识库、客户、想法、画布、文件**——做进一个开箱即用的网页应用。

这是 [上游灵犀工作台](https://github.com/shiqiaoshangxue/lingxi-workbench) 的二次开发版本。保留已有界面和工具，支持团队派发、执行反馈和抄送人验收。见[审计与验收记录](docs/engineering-review.md)。

## 动态演示

以下动图和截图来自上游旧版。项目工作流与时间看板以本版说明为准。

### 总览 · 看板 · 甘特 · Agent 周报联动

<p align="center">
  <img src="docs/screenshots/demo-agent.gif" alt="灵犀工作台 · 内置 Agent 实机演示" width="860">
</p>

> 约 100 秒实机录屏：工作台总览 → 任务看板 → 甘特排期 → 唤起右下角 Agent 悬浮窗做周报与跨实体联动分析。

### 自然语言驱动操作（Agent 实测）

<p align="center">
  <img src="docs/screenshots/demo-agent-nl.gif" alt="灵犀工作台 · Agent 自然语言操作实测" width="860">
</p>

> 用口语直接指挥工作台：说一句「帮我建个任务，周五前交」，Agent 通过大模型 function-calling 理解意图、填好参数并生成确认按钮，你点一下才真正落库——不必在一堆表单里点来点去。

---

## 特性

- 🇨🇳 **全中文界面**：从菜单到提示语，原生中文，无翻译腔。
- **项目协作**可按负责人分组，再按项目状态筛选。点击项目可按截止日期查看任务。项目负责人和项目抄送人都能管理项目、调整成员、变更负责人和管理任务。编辑已验收任务前需重新打开任务。
- **项目关闭与总验收**关闭后项目暂停，重新打开后回到原阶段。项目至少有一项任务且全部验收通过后，由项目负责人提交总验收。任一项目抄送人可写明原因退回，或确认验收并存档。存档后只读保留项目记录、任务、评论及附件。
- **任务派发**默认由指定的任务责任人担任派发人，未指定时取项目负责人。派发人可独立改选，也可以抄送自己。
- **任务验收**仅限任务和项目的抄送人，任意一人确认即可。抄送人可以编辑未完成的任务、评论、直接验收完成，也可以退回已提交的任务并说明原因。没有抄送人时需先补选才能提交。
- **修改密码**在「设置 → 个人」中输入当前密码和两遍新密码。改密后所有设备都需要重新登录。
- **时间进度**按任务开始和截止日期自动计算，列表、详情和看板使用同一规则。可以更新文字进展，时间进度达到 100% 仍需抄送人验收。
- **任务分组与子任务**列表、批量表格可按任务责任人分组。子任务可以填写预计完成日期，留空时沿用主任务截止日。已完成项划线排在最后，勾选子任务不改变主任务验收状态。
- **日历**按日期汇总可见任务和日程。有子任务时只显示子任务，点击即可进入任务详情。新建日程可以选择提醒人员，留空即为个人日程。
- **项目任务评论**支持一次选取或分次追加多个附件，每条评论最多 10 个文件、合计 20 MB，可以只发附件。能查看该任务的人可在任务动态中逐个下载。删除评论、任务或项目时会一并清理对应附件。
- 💡 **团队工具箱**：想法投票、SWOT / 精益等 7 种画布、客户管理、回顾复盘一应俱全。
- 🤖 **内置 Agent 助手**：一键周报、逾期扫描、跨实体联动分析（健康诊断 / 依赖链 / 负载 / 风险雷达），并支持**自然语言对话驱动操作**——可对接 LLM，说人话就能建任务、改状态、查进度。
- **本机存储**使用 PostgreSQL 和本地附件目录。可选的模型服务和邮件会将相关内容发送到指定的外部服务，使用前请核对配置。

## 快速开始

使用 Node.js 24、npm、Docker 与 Compose v2。在仓库根目录执行以下命令。已有 `.env` 的开发环境请跳过生成密码这一步，复用原密码。

```sh
npm ci
node -e "require('node:fs').writeFileSync('.env', 'PGPASSWORD=' + require('node:crypto').randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 })"
docker compose up -d --wait postgres
npm start
```

浏览器访问 [本地项目页](http://127.0.0.1:3000/#/projects)。空库首个注册账号成为超级管理员，请先在受控环境完成注册。既有管理员权限自动沿用。新用户使用中国大陆 11 位手机号自行注册，当前仅做格式和唯一性校验。老账号仍可用原账号和密码登录。

超级管理员可从侧栏「账号管理」新增、编辑、停用、启用账号或重置密码。停用、修改登录账号或修改密码会使旧登录会话和订阅链接失效。管理员可以查看全部项目及个人业务记录，项目编辑、任务派发和验收仍按项目角色判定。

数据库只绑定 `127.0.0.1:55439`，端口可在 `.env` 通过 `PGPORT` 修改。数据保存在 Compose 命名卷中。再次启动只需执行最后两条命令。

在另一个终端运行 `npm test`，会在本地数据库实例上新建并回收临时测试库和独立文件目录。测试账号需有建库权限。请勿单独启动测试脚本或删除开发数据卷。

`npm run test:collaboration` 单独运行协作边界测试。`npm run test:load` 在隔离库中创建 10 个项目和 1,000 条任务，以 16 路并发执行 400 次读写，重启临时应用后核对每条写入。测试范围和兼容性限制见[验收记录](docs/engineering-review.md#协作与异常恢复专项验证)。

## 应用场景

| 你是谁 | 灵犀能帮你 |
| --- | --- |
| 个人 / 自由职业者 | 管自己的项目、任务、目标、时间，知识库随手记 |
| 小团队 / 创业团队 | 建项目、分任务、看板推进、甘特排期、周报自动出 |
| 产品 / 运营 / 内容同学 | 想法收集投票、画布梳理模式、客户与里程碑跟踪 |
| 在意数据主权的人 | 全本地部署，无第三方云服务，数据完全自己掌控 |

---

## 界面截图

> 以下均为浅色主题下真实运行界面（仓库内图片位于 `docs/screenshots/`）。

### 我的工作台 · 今日总览

![我的工作台](docs/screenshots/dashboard.png)

### 上游旧版看板

![看板](docs/screenshots/kanban.png)

### 甘特图 · 时间排期

![甘特图](docs/screenshots/gantt.png)

### 日历 · 月历视图

在「日历 → 订阅日历」生成并复制链接，粘贴到手机日历的「添加订阅日历」。请使用能从手机访问的 HTTPS 站点生成链接。链接仅在生成时显示，重置或停止订阅后旧链接立即失效。刷新频率由日历客户端决定。

日历订阅按 [iCalendar 格式（RFC 5545）](https://www.rfc-editor.org/rfc/rfc5545.html) 输出全天条目，仅含可见的名称、日期和完成标记。管理员的链接覆盖全员，持有链接即可读取，切勿公开。部署时避免在反向代理访问日志中记录订阅路径。

日程发起人可以编辑日程，发起人和超级管理员可删除。新建或更新时通知所选人员。北京时间当天 9 点起，工作台会向发起人和所选人员发送一次当日提醒。当日 9 点后新增的日程即时通知所选人员。历史项目日程保留原可见范围和项目锁定规则。

![日历](docs/screenshots/calendar.png)

### 报告中心 · 数据报表

![报告中心](docs/screenshots/reports.png)

### Agent 助手 · 自然语言对话

![Agent 对话](docs/screenshots/agent-chat.png)

### Agent 助手 · 技能库

![Agent 技能库](docs/screenshots/agent-skills.png)

### Agent 助手 · 安全护栏审计

![Agent 安全审计](docs/screenshots/agent-audit.png)

### 设置 · 数据导入导出与 SMTP

![设置](docs/screenshots/settings.png)

---

## 功能详解

下表按界面左侧导航分组列出全部 19 个模块。**入口路径**为直接在地址后追加的 URL 参数（如 `http://localhost:3000/?v=gantt`），可一键直达对应视图；**代码位置**指向实现该视图的前端文件。

### 工作区

| 模块 | 入口路径 | 代码位置 | 详细描述 |
| ---- | -------- | -------- | -------- |
| 🏠 我的工作台 | `?v=dashboard` | `js/views.js` | 个人总览页。展示今日任务（到期 / 逾期 / 进行中）、本周专注时长、目标进度概览、最近笔记与项目动态，打开即知「今天该干嘛」。 |
| 📁 项目 | `#/projects` | `js/views.js`、`js/project-workflow.js` | 按负责人分组、按状态筛选、关闭与重开、总验收和只读存档。 |
| ✅ 任务 | `?v=tasks` | `js/views.js` | 任务中心。列表视图与表格视图（表格支持批量编辑）双模式；字段含标题、所属项目、派发人、责任人、协同人、抄送人、优先级（高 / 中 / 低）、标签、开始 / 截止日期、子任务、前置依赖、归属里程碑、描述；支持筛选与搜索。 |
| 🗂 看板 | `?v=kanban` | `js/views.js` | 可按责任人、派发人、协同人、抄送和待我验收筛选，按排期自动分组。 |

### 规划

| 模块 | 入口路径 | 代码位置 | 详细描述 |
| ---- | -------- | -------- | -------- |
| 📊 甘特图 | `?v=gantt` | `js/views-extra.js` | 时间排期。月刻度时间轴，按任务起止日期渲染任务条，叠加里程碑菱形标记与「今天」参考线，直观呈现任务并行与延期。 |
| 📅 日历 | `#/calendar` | `js/calendar.js`、`js/agenda.js` | 月历、到期清单、人员提醒和日历订阅。 |
| 账号管理 | `#/accounts` | `js/accounts.js` | 超级管理员查询和维护账号。 |
| 🚩 里程碑 | `?v=milestones` | `js/views-extra.js` | 阶段目标。里程碑以「任务组」模型组织，关联任务完成后自动汇总进度；时间线展示各里程碑节点。 |
| 📈 报告中心 | `?v=reports` | `js/views-extra.js` | 数据统计。30 天工时趋势、按项目 / 成员 / 客户的工时报表，支持 CSV 导出。 |
| 💡 想法 | `?v=ideas` | `js/views-extra.js` | 创意收集。团队成员提交想法并投票；状态流转（新想法 → 评估中 → 已采纳 → 已关闭）；可关联项目。 |

### 资源

| 模块 | 入口路径 | 代码位置 | 详细描述 |
| ---- | -------- | -------- | -------- |
| 🏢 客户 | `?v=clients` | `js/views-extra.js` | 客户管理。维护联系人 / 组织，关联到具体项目；支持个人客户（无项目）与项目客户。 |
| 🧩 画布 | `?v=canvas` | `js/views-extra.js` | 结构化思考。7 种模板：SWOT、精益画布、商业模式画布、价值主张画布、客户旅程地图、移情图、精益创业画布；每个单元格可编辑并保存。 |
| 🔁 回顾 | `?v=retros` | `js/views-extra.js` | 团队复盘。提供 KPT（保持 / 问题 / 尝试）与「好评-改进-行动」两种模板，记录并沉淀改进项。 |
| 📁 文件库 | `?v=files` | `js/views-extra.js` | 上传、下载和按项目归类文件。任务评论附件仅在相应任务中提供下载。 |
| 📚 知识库 | `?v=notes` | `js/views.js` | 笔记。Markdown 笔记，支持分类、置顶、编辑，用于个人知识沉淀。 |

### 专注

| 模块 | 入口路径 | 代码位置 | 详细描述 |
| ---- | -------- | -------- | -------- |
| ⏱ 时间追踪 | `?v=timetrack` | `js/views.js` | 工时记录。任务计时器（开始 / 暂停 / 结束），按日 / 周统计专注时长，展示周趋势与时间日志列表。 |
| 🎯 目标 | `?v=goals` | `js/views.js` | 目标管理。OKR 风格，目标下挂 KR（关键结果），KR 带进度滑块，跟踪目标达成度。 |

### 系统

| 模块 | 入口路径 | 代码位置 | 详细描述 |
| ---- | -------- | -------- | -------- |
| 🔔 通知 | `?v=notifications` | `js/views-extra.js` | 消息中心。接收任务分配、评论、项目邀请等通知；支持单条已读与全部已读，导航栏显示未读角标。 |
| 🤖 Agent 助手 | `?v=agent` | `js/views-agent.js` | 见下方「内置 Agent 助手」章节。技能库 + 自动化规则 + 自然语言对话 + 悬浮窗。 |
| ⚙ 设置 | `?v=settings` | `js/views.js` | 个人与系统设置。修改昵称、邮箱和密码，切换主题，导入导出 JSON / CSV，配置 SMTP 邮件，重置或生成示例数据。 |

> 右下角紫色渐变悬浮按钮是 Agent 快捷入口，点击即唤起对话窗。

---

## 内置 Agent 助手

工作台内嵌一个 Agent 引擎，帮你"少点几下、多看一眼"：

- **技能库（一键出结果）**
  - 基础报表：周报生成、逾期扫描、项目状态快照、目标进度预警、今日摘要
  - 联动分析：项目健康诊断、依赖链分析、成员负载分析、风险雷达——不仅罗列问题，还给出可一键执行的建议动作（如"延后截止 +3 天""提醒负责人"），且遵守角色权限
- **自动化规则**：用 cron 表达式（或常用预设）定时跑某个技能，比如"每周一 9:00 自动生成上周周报"
- **自然语言对话**：直接说"这周谁最忙""帮我建个任务，周五前交""把登录 bug 挪到这周并提醒老王"，Agent 会做意图识别、多轮追问补全参数、写操作二次确认、并按权限执行
- **悬浮窗入口**：右下角悬浮球，点击展开即可对话，不占用主界面
- **对接大模型（自然语言操作的核心）**：在「Agent → 配置与日志」填入 DeepSeek / OpenAI / 自定义兼容 API 的 Key 与模型后即可启用。启用后，Agent 通过 **function-calling** 真正理解你的口语化指令：

  - 大模型负责"听懂话 + 选工具 + 填参数"，后端工具注册表负责"读数据 / 改数据 / 查权限"
  - 模型可接收当前用户可见的项目和任务摘要、相关人员及聊天上下文。只读查询可直接执行，任务变更与发送通知需要点击确认。确认时服务端重新检查权限。
  - 接口需要 HTTPS。未配置或请求失败时，助手可使用本机的确定性处理逻辑。

## 部署

当前按本机测试配置运行。PostgreSQL 使用 Docker，Node 在宿主机运行。可单独构建可选的本机应用镜像，在默认目录名 `lingxi-workbench` 下执行以下命令。

```sh
docker compose --profile container build lingxi
npm run test:image
```

若要本机容器化试运行，先停止宿主机的应用进程，再执行 `docker compose --profile container up -d --wait`。两种方式使用同一个数据库和 `server/data`。宿主机目录需允许容器内的 node 用户读写。请勿同时启动两个应用实例。

## 技术架构

| 模块 | 职责 |
| --- | --- |
| `js/core.js`、`js/workflow.js` | 请求、界面状态、时间分组与任务详情 |
| `js/views.js`、`js/views-modal.js`、`js/views-extra.js` | 项目、任务、看板、资源与弹窗 |
| `server/server.js` | HTTP 接口、静态资源与请求分发 |
| `server/db.js`、`server/workflow.js` | 身份验证、可见范围、任务流转与通知 |
| `server/storage.js`、`server/schema.sql` | 数据导入、PostgreSQL 事务、约束与索引 |
| `server/agent.js`、`server/mail.js` | 助手、定时规则和可选邮件 |
| `test/run.js` | 隔离数据库与临时目录中的回归测试 |

首次启动且没有初始化记录时自动导入 `server/data/db.json`。原文件不会随新版本更新。签名密钥与附件仍保存在 `server/data`。迁移、备份和回退请见[审计与验收记录](docs/engineering-review.md)。

## REST API 一览

所有接口以 `/api/` 为前缀，除登录与注册外均需请求头 `Authorization: Bearer <token>`。以下为后端实际提供的全部端点（`:id` 为资源主键，`:userId` 为用户主键）。

### 认证与引导

| 方法 | 路径 | 说明 |
| ---- | ---- | ---- |
| POST | `/api/auth/register` | 新账号的 `username` 使用 11 位手机号，首个账号成为超级管理员 |
| POST | `/api/auth/login` | 登录获取 Token |
| POST | `/api/auth/logout` | 注销当前会话 |
| GET | `/api/me` | 获取当前用户信息 |
| POST | `/api/profile` | 修改昵称 / 邮箱 |
| GET | `/api/bootstrap` | 一次性拉取当前用户可见的全部数据 |
| POST | `/api/import` | 导入个人数据（JSON） |

### 项目与成员

| 方法 | 路径 | 说明 |
| ---- | ---- | ---- |
| GET / POST | `/api/projects` | 项目列表 / 新建项目 |
| PUT / DELETE | `/api/projects/:id` | 更新 / 删除项目（删除级联任务、成员等） |
| POST | `/api/projects/:id/transition` | `action` 可取 close / reopen / submit / approve / reject。必传 `expectedRevision`，退回时须填写 `content` |
| GET / POST | `/api/projects/:id/members` | 成员列表 / 邀请成员 |
| DELETE | `/api/projects/:id/members/:userId` | 移除成员 |

### 任务 / 看板 / 时间

| 方法 | 路径 | 说明 |
| ---- | ---- | ---- |
| GET / POST | `/api/columns` | 兼容个人任务的状态列表 / 新建列 |
| PUT / DELETE | `/api/columns/:id` | 更新 / 删除列 |
| GET / POST | `/api/tasks` | 任务列表 / 新建任务 |
| PUT / DELETE | `/api/tasks/:id` | 更新 / 删除任务 |
| POST | `/api/tasks/:id/transition` | progress / submit / approve / reject / addReviewers / reopen / subtask。勾选子任务传 `subtaskId`、`done` 和 `expectedRevision` |
| GET / POST | `/api/timeLogs` | 工时日志列表 / 记录工时 |
| DELETE | `/api/timeLogs/:id` | 删除工时记录 |

### 项目资源与日历

| 方法 | 路径 | 说明 |
| ---- | ---- | ---- |
| GET / POST | `/api/clients` `/api/ideas` `/api/milestones` | 各资源列表 / 新建 |
| GET / POST | `/api/events` | 日程列表 / 新建，`participantIds` 可为空 |
| PUT / DELETE | `/api/events/:id` | 编辑 / 删除日程 |
| GET / POST / DELETE | `/api/calendar/subscription` | 查询状态 / 生成或重置订阅链接 / 撤销链接 |
| PUT / DELETE | `/api/clients/:id` 等 | 按 id 更新 / 删除 |
| POST / PUT / DELETE | `/api/canvas` `/api/canvas/:id` | 画布（含 7 种模板类型）增改删 |
| POST | `/api/ideas/:id/vote` | 对想法投票 |

### 评论 / 文件 / 通知

| 方法 | 路径 | 说明 |
| ---- | ---- | ---- |
| GET / POST | `/api/tasks/:id/comments` | 获取评论 / 发表文字评论用 JSON，上传附件用 `multipart/form-data`，重复提交 `attachments` 字段，`content` 和 `requestId` 可选 |
| GET | `/api/comments/:id/attachments/:fileId` | 按当前任务查看权限下载指定附件 |
| DELETE | `/api/comments/:id` | 删除评论及其附件 |
| GET / POST | `/api/files` | 文件列表 / 上传（base64） |
| DELETE | `/api/files/:id` | 删除文件 |
| GET | `/api/files/:id/download` | 下载文件 |
| GET | `/api/notifications` | 通知列表 |
| POST | `/api/notifications/:id/read` | 标记单条已读 |
| POST | `/api/notifications/read-all` | 全部已读 |

### Agent 助手

| 方法 | 路径 | 说明 |
| ---- | ---- | ---- |
| GET | `/api/agent/bootstrap` | 技能 / 规则 / 日志 / LLM 配置 |
| POST | `/api/agent/run` | 运行某个技能 |
| POST | `/api/agent/action` | 执行技能给出的建议动作 |
| POST | `/api/agent/chat` | 自然语言对话（对接 LLM 时走 function-calling） |
| GET / POST | `/api/agent/rules` | 自动化规则列表 / 新建 |
| PUT / DELETE | `/api/agent/rules/:id` | 更新 / 删除规则 |
| GET / DELETE | `/api/agent/logs` | 执行日志（仅管理员可清空） |
| POST | `/api/agent/session/clear` | 清空当前会话 |
| GET | `/api/agent/stats` | 执行统计 |
| GET | `/api/agent/audit` | 安全护栏审计报告 |
| POST | `/api/agent/controls` | 运维开关（总开关 / 限额 / 熔断） |
| POST | `/api/agent/config` | 配置 LLM（DeepSeek / OpenAI / 兼容 API） |

### 报告 / 导入导出 / 邮件 / 管理

| 方法 | 路径 | 说明 |
| ---- | ---- | ---- |
| GET | `/api/reports` | 工时 / 项目 / 成员 / 客户聚合报表 |
| POST | `/api/import-csv` | 导入 CSV（如工时） |
| GET | `/api/tasks/export.csv` | 导出任务 CSV |
| GET / POST | `/api/mail/config` | 读取 / 保存 SMTP 配置 |
| POST | `/api/mail/test` | 发送测试邮件 |
| GET / POST | `/api/users` | 账号列表 / 新增账号（仅超级管理员） |
| PUT | `/api/users/:id` | 编辑资料、启停账号或重置密码，须提供 `expectedRevision`，限超级管理员 |
| POST | `/api/seed` | 生成示例数据（仅管理员） |

> 前后端接口一致性由 `_apicheck.js` 校验：前端调用的每个端点都必须能在后端找到对应路由，避免出现悬空请求。

---

## 参与贡献

按 [AGENTS.md](AGENTS.md) 开发。在 fork 内使用独立功能分支，运行测试，提交 PR 并合并。服务器发布由本机验收结果单独决定。

## 许可

本项目以 **GNU Affero General Public License v3.0（AGPL-3.0）** 协议开源，详见 [`LICENSE`](./LICENSE)。
