# Evaluation-Automation（签证业务自动化中枢）

面向签证代办业务的全栈自动化运营平台（React + Rsbuild 前端 / Bun + SQLite 后端），以**「客户进程（9 阶段证据驱动）+ 统一事件总线与自动化流水线 + 多源邮箱/预约信/材料 AI 识别」**为核心，打通 **VisaGo、Email-Typer（NW 邮箱）、Namail、NSVisa、内置表单/麦客、确认单、ctrip 与企微/企小码会话** 全链路，支持桌面多标签工作台与移动端窄屏操作。

---

## 技术栈

- **前端**：React 19 + Rsbuild + Tailwind CSS + Lucide Icons + 国旗 SVG 图标库（`flag-icons` 按需打包）
- **后端**：Bun（`Bun.serve` 单进程同时托管 API 与 `dist/` 静态资源）
- **存储**：SQLite（`bun:sqlite`，`data/app.db`，支持正序/倒序查询；`STORE_DRIVER=jsonl` 可回退文件存储）
- **AI 能力**：OpenAI 兼容协议（支持文本与多模态 Vision 识图，强制 60s 请求超时保护）

---

## 快速启动

```bash
npm install -g bun
bun install
cp .env.example .env
bun run serve
```

服务默认运行在 `http://localhost:2900`（由 `SERVER_PORT` 决定）。老数据（`data/*.jsonl`）会在启动时自动迁移至 SQLite。

### 常用命令

| 命令 | 说明 |
|---|---|
| `bun run dev` | 启动前端热更新开发服务器 |
| `bun run build` | 构建前端产物至 `dist/` |
| `bun run serve` | 启动后端服务（API + 静态页面） |
| `bun run migrate` | 手动迁移历史 `data/*.jsonl` 到 SQLite |
| `bun run reset` | 清空 `data/` 并重启后端 |

---

## 核心功能模块

### 1. 客户进程（9 阶段证据驱动 + 多国并行轨道）

订单进度由业务证据实时计算推导（`shared/modules/order/stage.ts`、`server/modules/order/stage.service.ts`），读路径无副作用，列表/详情/仪表盘口径完全一致。

**9 个标准阶段：**

`订单信息` → `表单收集` → `信息确认` → `账号分配` → `注册填表` → `预约位置` → `材料准备` → `签证状态` → `完结`

| 阶段 | 核心就绪条件 | 自动化能力 |
|---|---|---|
| **订单信息** | 至少 1 位客户，且姓名/签证类型/出发地/目的地齐备 | VisaGo 同步自动建单与护照字段回填；编辑保存后立即自动匹配已有表单 |
| **表单收集** | 每位客户均已绑定并提交有效表单 | 优先检索内置表单，回退麦客表单；支持确定性字段提取 + LLM 重试；收到预约信 PDF 时先尝试绑表、无表则自动豁免 |
| **信息确认** | 每位客户的 3 天确认单已回签（或已豁免） | 表单齐备自动签发 3 天确认单；超 3 天未签自动作废并限次重发（上限 2 次）；VisaGo 来源自动豁免 |
| **账号分配** | 每位客户均已挂载有效办签账号 | 确认单回签后自动分号；支持 VFS/BLS 共享账号一邮多单；防误建重复账号；同平台同目的地互斥校验 |
| **注册填表** | 账号已注册或已存在实际预约位置 | 已出号（`actual_place` 有值）自动视为注册完成；支持机器人任务重试与状态追踪 |
| **预约位置** | 各账号均已填入 `actual_place` | 支持 TLS/VFS/NSVisa 邮件与 VisaGo PDF 双通道自动回填递签时间/城市；未付款 6h 超时取消自动回退 |
| **材料准备** | 客户材料清单全部就绪 | 预约成功后自动初始化默认清单并挂入预约信 PDF；拖拽批量上传触发 3 级 AI 分类 + 护照/预约单提取；全部就绪自动打包 ZIP 并回推 VisaGo |
| **签证状态** | 使领馆/签证中心状态更新至可取件/邮寄/完结 | 单调递增状态机；自动识别送馆审理、返中心可取、快递派送/签收；VisaGo/VFS 支持递签满 48h 自动完结（保留异常状态）；拒签/补件/缺席/取消自动标红预警 |
| **完结** | 所有有效账号签证状态完结 | 支持整单取消（应用内二次确认与错误处理）与重新打开 |

**多国并行刷位与转签：**
- 支持单笔订单维护多条国家轨道（`CountryTracksCard`）：`主目标` / `并行刷位` / `已锁定` / `已归档`。
- 支持**手动锁定国家**与并行出号自动标注，不误关其他在刷国家轨道。
- 支持**无损合并订单**（按客户 ID/姓名自动去重并重映射表单、材料、确认单与账号池关联）。

---

### 2. 统一事件总线与自动化引擎

基于持久化队列（`AutomationEvent` / `AutomationPipeline`）驱动全站业务流转，支持重启后卡死事件自动恢复（`recoverStaleProcessingEvents`）、按条件筛选与一键批量重试失败事件（`POST /api/automation/retry-failed`）、以及用户自定义规则或提示词驱动的 AI 流水线。

**11 条内置自动化流水线：**

| 流水线 ID | 触发事件 | 核心动作 |
|---|---|---|
| `builtin_survey_progress` | `survey.submitted` | 刷新表单校验进度 → 齐备后自动签发 3 天确认单 |
| `builtin_vfs_appointment_pdf` | `email.received` | 零依赖解析 VFS 预约信 PDF → 按姓名/护照号精准归单与挂接凭证 |
| `builtin_email_ai_update` | `email.received` | 0ms `[NSVisa]`/中文预约信跨国归单 + TLS/VFS 预约/状态/标题紧急预警识别 |
| `builtin_visago_created` | `visago.order_created` | VisaGo 新单自动豁免信息确认并刷新表单匹配 |
| `builtin_confirmation_allocate` | `confirmation.signed` | 确认单全部回签后自动分配办签账号 |
| `builtin_appointment_init_materials` | `appointment.booked` | 出号后自动初始化材料清单、归入预约信 PDF 并标注并行胜出轨道 |
| `builtin_materials_auto_pack` | `materials.ready` | 材料齐备后自动打包 ZIP 并推送至 VisaGo |
| `builtin_material_packed` | `material.packed` | 材料打包完成写入订单留痕备注 |
| `builtin_error_ai_diag` | `system.error` | 系统异常自动 AI 诊断并记入订单备注 |
| `builtin_sla_radar` | `timer.tick`（30m） | 扫描临近递签（≤5 天材料未齐）与阶段滞留超时订单，按日去重预警 |
| `builtin_post_submission_complete` | `timer.tick`（30m） | VisaGo/VFS 递签满 48h 且无异常预警时自动推为完结 |

**运营指挥中心与智能辅助：**
- **总览仪表盘（`POST /api/automation/ops-digest`）**：实时展示去重后的使馆紧急预警、临期急单、按天展示的长滞留卡单、24h 自动化事件健康度及 4 大瓶颈阶段分布。
- **智能下一步建议（`POST /api/order/next-actions`）**：0ms 规则引擎在订单详情页顶部生成可执行建议（支持一键批量执行或跳转模块），并支持一键 **AI 生成企微催办话术**。
- **列表批量操作（`POST /api/order/batch-action`）**：筛选栏集成多选批量控制，支持一键批量绑表、批量分号、批量初始化材料、批量同步签证邮件；支持「待填表 / 待回签 / 待约号 / 待齐材料 / 仅看预警」一键筛选。

---

### 3. 多源邮件中心与 3 级 AI 材料识别

- **双邮箱源统一接入**：
  - **Email-Typer（NW 邮箱）**：支持收发件、附件下载、验证码一键复制、拦截箱、邮箱池与授权管理。
  - **Namail（42 邮箱聚合）**：增量轮询接入事件总线，支持详情页一键「重新触发 AI 入库」。
  - **快捷搜索关键词**：收件箱与 Namail 均内置 `NSVisa`、`预约信`、`伦敦`、`曼彻斯特`、`曼城`、`爱丁堡` 一键筛选胶囊。
- **3 级内容感知材料分类（`classify-materials`）**：
  1. **Tier 1（0ms）**：文件名正则匹配
  2. **Tier 2（PDF 内容）**：零依赖 `extractPdfText` 提取正文 + 双语规则/LLM 归类
  3. **Tier 3（多模态识图）**：≤4MB 图片走 Vision LLM 识别，失败安全兜底为「其他材料」
  - 归类同时对「预约单 PDF」与「护照首页」自动做结构化字段提取，并支持前端展示识别来源角标、一键改分类与按客户「全部标为就绪」。

---

### 4. 多标签工作台与移动端适配

- **多标签工作台（Workspace Tabs）**：顶部支持多页面标签切换，订单、工单、邮件、会话与系统配置页面在切换标签时自动保留未提交草稿与局部弹窗作用域；认证过期响应自动隔离并保留原目标路由。
- **移动端适配（Mobile Workspace）**：完整适配手机/窄屏视图，提供底部导航栏、响应式仪表盘与任务队列、聚焦式会话与邮件布局，以及窄屏友好的订单、确认单、表单与系统设置流程。

---

## 外围系统集成

所有外围系统均可在界面维护：**系统配置 → 外围系统接入**（落库至 `data/app.db`，保存即热生效，后台任务自动重启）。

**配置优先级：界面设置 > 环境变量 > 内置默认值。**

| 系统 | 环境变量（兜底） | 用途 |
|---|---|---|
| **VisaGo** | `VISAGO_*` | 客户自助建单同步、预约信 PDF 即时推送、材料 ZIP 交付与双向进度回推 |
| **NW 邮箱（Email-Typer）** | `EMAIL_*` | 邮件中心、预约信/签证状态轮询、附件解析与发件 |
| **Namail** | `NAMAIL_URL / NAMAIL_PASSWORD` | 42 邮箱聚合接入事件总线与邮件中心 |
| **内置表单 / 简表** | `TYPEFORM_*` | 站内信息收集链接、提交校验与字段提取 |
| **麦客（MikeCRM）** | `MIKE_*` | 站外表单按姓名匹配与增量同步 |
| **确认单（Contract）** | `CONTRACT_*` | 3 天有效期电子确认单签发、签署状态同步与过期重发 |
| **ctrip** | `CTRIP_*` | 机票任务提交与行程 PDF 挂接 |
| **企小码 / 企微 SDK** | `QIXIOMA_BASE_URL / SDK_HOST / SYNC_*` | 会话摄入与客服工作台联动 |

---

## 部署

### 方式一：Docker Compose（推荐）

```bash
docker compose up -d --build
```

容器内监听 `2900`，对外端口由 `HOST_PORT` 控制（默认 `2900`）。生产环境建议前置反向代理挂 HTTPS，并将上游超时放宽至 **255 秒**（`Bun.serve` 的 `idleTimeout` 已配置为 255s，适配 AI 长耗时接口）。

### 方式二：本机 / 裸服务器直接运行

```bash
bun install
bun run build
cp .env.example .env
bun run serve
```

> **部署注意事项：**
> 1. **持久化目录 `data/`**：`data/app.db` 与上传媒体文件均在此目录（已 gitignore），迁移服务器时需整目录打包备份。
> 2. **更换 `SECRET`**：用于签发登录 token，生产环境请务必修改 `.env` 中的默认值。
> 3. **工作目录**：直接运行或配置 systemd 时，`WorkingDirectory` 必须指向仓库根目录。

---

## 接口文档（免鉴权）

- 静态文档：[docs/API.md](docs/API.md)
- 在线免鉴权访问（启动服务后直接打开）：
  - HTML 交互版：`GET /docs` 或 `GET /api/docs`
  - Markdown 原文：`GET /api/docs.md`
  - JSON 清单：`GET /api/docs.json`

---

## 目录结构

```text
server/                      后端服务（Bun.serve、订单/账号池/自动化/邮件/VisaGo/任务模块）
client/                      React 前端（工作台多标签、移动端适配、客户进程、邮件中心、自动化引擎）
shared/                      前后端共享实体类型、阶段模型与路由契约
scripts/                     数据迁移、演示与冒烟脚本
network-recorder-extension/  配套 Chrome 扩展：浏览器网络请求录制工具（详见其目录 README.md）
data/                        SQLite 数据库 (app.db) 与上传附件（gitignored）
```
