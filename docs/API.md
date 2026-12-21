# Evaluation-Automation API 接口文档

签证业务自动化中枢对外 HTTP/JSON 接口清单。本文档与服务端路由挂载表保持同步。

> **免鉴权在线访问地址**：
> - HTML 交互版：`GET /docs` 或 `GET /api/docs`
> - Markdown 原文：`GET /api/docs.md`
> - JSON 机器可读：`GET /api/docs.json`

---

## 1. 认证方式

除标记为 **公开** 的接口外，请求需携带登录 Token（以下四种方式任选其一）：

```http
token: <token>
x-api-key: <token>
Authorization: Bearer <token>
```

或放入 JSON Body 中：`{ "auth": "<token>" }`。

登录获取 Token：

```bash
curl -X POST https://your-host/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"identify":{"email":"you@example.com","password":"***"}}'
```

---

## 2. 请求与响应约定

- 业务接口统一使用 `POST` + JSON Body（URL query 参数也会合并进请求对象）。
- 文件上传走单独的 `multipart/form-data` 接口。
- 响应统一包装结构：

```json
{ "success": true,  "data": {} }
{ "success": false, "message": "中文错误原因", "data": null }
```

| HTTP 状态码 | 含义 |
|---|---|
| `200` | 请求已处理（需同时判断 `success` 字段） |
| `400` | 参数校验失败或业务逻辑抛错，`message` 为具体原因 |
| `401` | Token 缺失或已过期 |

### 订单 9 阶段枚举（`OrderStageId`）

`order_info` · `form_collection` · `info_confirmation` · `account_allocation` · `registration` · `appointment` · `materials` · `visa_status` · `completion`

---

## 3. 常用调用示例

```bash
# 1) 客户进程列表（按阶段筛选）
curl -X POST https://your-host/api/order/list -H "token: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"page":1,"status":"active","stages":["materials"],"with_stages":true}'

# 2) 批量自动化动作（绑表 / 分号 / 初始化材料 / 同步签证邮件 / 打包）
curl -X POST https://your-host/api/order/batch-action -H "token: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"order_ids":["ZGE6YP"],"action":"auto_init_materials"}'

# 3) 智能下一步建议（可选 with_ai: true 生成企微催办话术）
curl -X POST https://your-host/api/order/next-actions -H "token: $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"order_id":"ZGE6YP","with_ai":false}'

# 4) 运营态势总览（SLA 预警 / 瓶颈分布 / 24h 自动化健康度）
curl -X POST https://your-host/api/automation/ops-digest -H "token: $TOKEN" \
  -H "Content-Type: application/json" -d '{}'
```

---

## 4. 文档、媒体与上传接口

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/docs` | 公开（免鉴权） | 在线交互式接口文档（HTML） |
| `GET` | `/api/docs` | 公开（免鉴权） | 在线交互式接口文档（HTML 别名） |
| `GET` | `/api/docs.md` | 公开（免鉴权） | Markdown 格式接口文档 |
| `GET` | `/api/docs.json` | 公开（免鉴权） | 机器可读 JSON 接口清单 |
| `GET` | `/api/media/:filename` | 公开（免鉴权） | 访问已上传的媒体/PDF/ZIP 附件（支持 ?download=1&name=...） |
| `POST` | `/api/file/upload` | 需 auth | Multipart 文件上传 |
| `POST` | `/api/order/upload-material-file` | 需 auth | 订单材料 Multipart 文件上传 |
| `WS` | `/ws` | 可选 | WebSocket 服务端实时推送 |

---

## 5. 业务接口清单（共 184 个）

### 办签账号池与签证进度（Account Pool）（`/api/account-pool`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/account-pool/assign` | `assign` | 需 auth |
| `POST` | `/api/account-pool/list` | `list` | 需 auth |
| `POST` | `/api/account-pool/plan` | `plan` | 需 auth |
| `POST` | `/api/account-pool/remove` | `remove` | 需 auth |
| `POST` | `/api/account-pool/sync-visa-status` | `syncVisaStatus` | 需 auth |
| `POST` | `/api/account-pool/upsert` | `upsert` | 需 auth |

### 客服账号（Account）（`/api/account`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/account/create` | `create` | 需 auth |
| `POST` | `/api/account/delete` | `delete` | 需 auth |
| `POST` | `/api/account/detail` | `detail` | 需 auth |
| `POST` | `/api/account/list` | `list` | 需 auth |
| `POST` | `/api/account/update` | `update` | 需 auth |

### 认证（Auth）（`/api/auth`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/auth/alive` | `alive` | **公开** |
| `POST` | `/api/auth/login` | `login` | **公开** |

### 事件总线与自动化引擎（Automation）（`/api/automation`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/automation/emit` | `emit` | 需 auth |
| `POST` | `/api/automation/event-status` | `eventStatus` | 需 auth |
| `POST` | `/api/automation/events` | `events` | 需 auth |
| `POST` | `/api/automation/ops-digest` | `opsDigest` | 需 auth |
| `POST` | `/api/automation/pipeline-delete` | `pipelineDelete` | 需 auth |
| `POST` | `/api/automation/pipeline-save` | `pipelineSave` | 需 auth |
| `POST` | `/api/automation/pipeline-toggle` | `pipelineToggle` | 需 auth |
| `POST` | `/api/automation/pipelines` | `pipelines` | 需 auth |
| `POST` | `/api/automation/retry` | `retry` | 需 auth |
| `POST` | `/api/automation/retry-failed` | `retryFailed` | 需 auth |
| `POST` | `/api/automation/seed` | `seed` | 需 auth |

### 数据备份（Backup）（`/api/backup`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/backup/export` | `export` | 需 auth |
| `POST` | `/api/backup/import` | `import` | 需 auth |
| `POST` | `/api/backup/preview` | `preview` | 需 auth |

### 会话工单（Case）（`/api/case`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/case/add-customers` | `addCustomers` | 需 auth |
| `POST` | `/api/case/analyze` | `analyze` | 需 auth |
| `POST` | `/api/case/confirm-split` | `confirmSplit` | 需 auth |
| `POST` | `/api/case/create` | `create` | 需 auth |
| `POST` | `/api/case/create-from-chat` | `createFromChat` | 需 auth |
| `POST` | `/api/case/delete` | `delete` | 需 auth |
| `POST` | `/api/case/detail` | `detail` | 需 auth |
| `POST` | `/api/case/list` | `list` | 需 auth |
| `POST` | `/api/case/remove-customer` | `removeCustomer` | 需 auth |
| `POST` | `/api/case/save-split-plan` | `saveSplitPlan` | 需 auth |
| `POST` | `/api/case/set-agents` | `setAgents` | 需 auth |

### 企微/企小码会话（Chat）（`/api/chat`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/chat/list` | `list` | 需 auth |
| `POST` | `/api/chat/members` | `members` | 需 auth |

### 系统配置（Config）（`/api/config`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/config/get` | `get` | 需 auth |
| `POST` | `/api/config/reset` | `reset` | 需 auth |
| `POST` | `/api/config/update` | `update` | 需 auth |

### 3 天电子确认单（Confirmation）（`/api/confirmation`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/confirmation/fetch` | `fetch` | **公开** |
| `POST` | `/api/confirmation/issue` | `issue` | 需 auth |
| `POST` | `/api/confirmation/list` | `list` | 需 auth |
| `POST` | `/api/confirmation/revoke` | `revoke` | 需 auth |
| `POST` | `/api/confirmation/signers` | `signers` | 需 auth |
| `POST` | `/api/confirmation/submit` | `submit` | **公开** |

### 确认单公开签署（Contract）（`/api/contract`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/contract/create` | `create` | 需 auth |
| `POST` | `/api/contract/del` | `del` | 需 auth |
| `POST` | `/api/contract/detail` | `detail` | 需 auth |
| `POST` | `/api/contract/entry` | `entry` | **公开** |
| `POST` | `/api/contract/list` | `list` | 需 auth |
| `POST` | `/api/contract/query` | `query` | 需 auth |
| `POST` | `/api/contract/quick` | `quick` | 需 auth |
| `POST` | `/api/contract/sign` | `sign` | **公开** |
| `POST` | `/api/contract/signers` | `signers` | 需 auth |

### 对话记录（Conversation）（`/api/conversation`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/conversation/list` | `list` | 需 auth |

### 客户档案（Customer）（`/api/customer`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/customer/create` | `create` | 需 auth |
| `POST` | `/api/customer/delete` | `delete` | 需 auth |
| `POST` | `/api/customer/detail` | `detail` | 需 auth |
| `POST` | `/api/customer/files` | `files` | 需 auth |
| `POST` | `/api/customer/list` | `list` | 需 auth |
| `POST` | `/api/customer/update` | `update` | 需 auth |

### 邮件中心与 Namail（Email）（`/api/email`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/email/attachment` | `attachment` | 需 auth |
| `POST` | `/api/email/customer-links` | `customerLinks` | 需 auth |
| `POST` | `/api/email/delete` | `deleteEmail` | 需 auth |
| `POST` | `/api/email/detail` | `detail` | 需 auth |
| `POST` | `/api/email/draft-reply` | `draftReply` | 需 auth |
| `POST` | `/api/email/grant-create` | `grantCreate` | 需 auth |
| `POST` | `/api/email/grant-list` | `grantList` | 需 auth |
| `POST` | `/api/email/grant-revoke` | `grantRevoke` | 需 auth |
| `POST` | `/api/email/list` | `list` | 需 auth |
| `POST` | `/api/email/mailbox-delete` | `mailboxDelete` | 需 auth |
| `POST` | `/api/email/mailbox-label-remove` | `mailboxLabelRemove` | 需 auth |
| `POST` | `/api/email/mailbox-label-save` | `mailboxLabelSave` | 需 auth |
| `POST` | `/api/email/mailbox-providers` | `mailboxProviders` | 需 auth |
| `POST` | `/api/email/mailbox-save` | `mailboxSave` | 需 auth |
| `POST` | `/api/email/mailbox-sync` | `mailboxSync` | 需 auth |
| `POST` | `/api/email/mailboxes` | `mailboxes` | 需 auth |
| `POST` | `/api/email/namail-accounts` | `namailAccounts` | 需 auth |
| `POST` | `/api/email/namail-detail` | `namailDetail` | 需 auth |
| `POST` | `/api/email/namail-mails` | `namailMails` | 需 auth |
| `POST` | `/api/email/safety-delete` | `safetyDelete` | 需 auth |
| `POST` | `/api/email/safety-list` | `safetyList` | 需 auth |
| `POST` | `/api/email/safety-save` | `safetySave` | 需 auth |
| `POST` | `/api/email/scan` | `scanEmails` | 需 auth |
| `POST` | `/api/email/scan-links` | `scanLinks` | 需 auth |
| `POST` | `/api/email/send` | `send` | 需 auth |
| `POST` | `/api/email/send-log` | `sendLog` | 需 auth |
| `POST` | `/api/email/strategy-delete` | `strategyDelete` | 需 auth |
| `POST` | `/api/email/strategy-list` | `strategyList` | 需 auth |
| `POST` | `/api/email/strategy-save` | `strategySave` | 需 auth |
| `POST` | `/api/email/summarize` | `summarize` | 需 auth |

### 免责/豁免项（Exemption）（`/api/exemption`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/exemption/get` | `get` | 需 auth |
| `POST` | `/api/exemption/search-chats` | `searchChats` | 需 auth |
| `POST` | `/api/exemption/search-customers` | `searchCustomers` | 需 auth |
| `POST` | `/api/exemption/toggle-chat` | `toggleChat` | 需 auth |
| `POST` | `/api/exemption/update` | `update` | 需 auth |

### 文件上传（File）（`/api/file`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/file/detail` | `detail` | 需 auth |
| `POST` | `/api/file/list` | `list` | 需 auth |
| `POST` | `/api/file/remove` | `remove` | 需 auth |
| `POST` | `/api/file/upload` | `upload` | 需 auth |

### 表单提取与校验（Form）（`/api/form`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/form/sync-contracts` | `syncContracts` | 需 auth |

### 外围系统集成配置（Integration）（`/api/integration`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/integration/get` | `get` | 需 auth |
| `POST` | `/api/integration/reset` | `reset` | 需 auth |
| `POST` | `/api/integration/update` | `update` | 需 auth |

### AI 意图识别（Intent）（`/api/intent`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/intent/draft` | `draft` | 需 auth |
| `POST` | `/api/intent/summary` | `summary` | 需 auth |

### 自动化定时/评估任务（Job）（`/api/job`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/job/clear` | `clear` | 需 auth |
| `POST` | `/api/job/event` | `onEvent` | 需 auth |
| `POST` | `/api/job/list` | `list` | 需 auth |
| `POST` | `/api/job/order-status` | `orderStatus` | 需 auth |
| `POST` | `/api/job/retry` | `retry` | 需 auth |
| `POST` | `/api/job/run-order` | `runOrder` | 需 auth |
| `POST` | `/api/job/run-pending` | `runPending` | 需 auth |
| `POST` | `/api/job/tasks` | `tasks` | 需 auth |
| `POST` | `/api/job/tasks/create` | `createTask` | 需 auth |
| `POST` | `/api/job/tasks/delete` | `deleteTask` | 需 auth |
| `POST` | `/api/job/tasks/update` | `updateTask` | 需 auth |

### 材料模板（Material）（`/api/material`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/material/attach-file` | `attachFile` | 需 auth |
| `POST` | `/api/material/create` | `create` | 需 auth |
| `POST` | `/api/material/list` | `list` | 需 auth |
| `POST` | `/api/material/remove` | `remove` | 需 auth |
| `POST` | `/api/material/update` | `update` | 需 auth |

### 运营指标统计（Metric）（`/api/metric`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/metric/agent-hours` | `agentHours` | 需 auth |
| `POST` | `/api/metric/agent-hours-update` | `agentHoursUpdate` | 需 auth |
| `POST` | `/api/metric/anomalies` | `anomalies` | 需 auth |
| `POST` | `/api/metric/leaderboard` | `leaderboard` | 需 auth |
| `POST` | `/api/metric/overview` | `overview` | 需 auth |
| `POST` | `/api/metric/trend` | `trend` | 需 auth |

### 客户进程 / 订单（Order）（`/api/order`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/order/batch-action` | `batchAction` | 需 auth |
| `POST` | `/api/order/cancel` | `cancel` | 需 auth |
| `POST` | `/api/order/create` | `create` | 需 auth |
| `POST` | `/api/order/create-from-chat` | `createFromChat` | 需 auth |
| `POST` | `/api/order/detail` | `detail` | 需 auth |
| `POST` | `/api/order/link-chat` | `linkChat` | 需 auth |
| `POST` | `/api/order/list` | `list` | 需 auth |
| `POST` | `/api/order/merge` | `merge` | 需 auth |
| `POST` | `/api/order/next-actions` | `nextActions` | 需 auth |
| `POST` | `/api/order/plugin-action` | `pluginAction` | 需 auth |
| `POST` | `/api/order/public-status` | `publicStatus` | 需 auth |
| `POST` | `/api/order/related-chats` | `relatedChats` | 需 auth |
| `POST` | `/api/order/remark` | `remark` | 需 auth |
| `POST` | `/api/order/reopen` | `reopen` | 需 auth |
| `POST` | `/api/order/set-visa-type` | `setVisaType` | 需 auth |
| `POST` | `/api/order/typeform-forms` | `typeformForms` | 需 auth |
| `POST` | `/api/order/update-customer-remark` | `updateCustomerRemark` | 需 auth |
| `POST` | `/api/order/visago-appointment-webhook` | `visagoAppointmentWebhook` | 需 auth |

### 自动填表机器人任务（Robot Task）（`/api/robot-task`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/robot-task/callback` | `callback` | **公开** |
| `POST` | `/api/robot-task/dispatch` | `dispatch` | 需 auth |
| `POST` | `/api/robot-task/list` | `list` | 需 auth |
| `POST` | `/api/robot-task/payload` | `payload` | 需 auth |
| `POST` | `/api/robot-task/retry` | `retry` | 需 auth |

### 内置表单与麦客同步（Survey / Mike）（`/api/survey`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/survey/complete` | `complete` | **公开** |
| `POST` | `/api/survey/field-create` | `fieldCreate` | 需 auth |
| `POST` | `/api/survey/field-delete` | `fieldDelete` | 需 auth |
| `POST` | `/api/survey/field-list` | `fieldList` | 需 auth |
| `POST` | `/api/survey/field-update` | `fieldUpdate` | 需 auth |
| `POST` | `/api/survey/form-create` | `formCreate` | 需 auth |
| `POST` | `/api/survey/form-delete` | `formDelete` | 需 auth |
| `POST` | `/api/survey/form-list` | `formList` | 需 auth |
| `POST` | `/api/survey/form-rename` | `formRename` | 需 auth |
| `POST` | `/api/survey/global-search` | `globalSearch` | 需 auth |
| `POST` | `/api/survey/history` | `history` | **公开** |
| `POST` | `/api/survey/mike-note-synced` | `mikeNoteSynced` | 需 auth |
| `POST` | `/api/survey/mike-pending-notes` | `mikePendingNotes` | 需 auth |
| `POST` | `/api/survey/mike-schema-sync` | `mikeSchemaSync` | 需 auth |
| `POST` | `/api/survey/mike-sync` | `mikeSync` | 需 auth |
| `POST` | `/api/survey/mike-watermarks` | `mikeWatermarks` | 需 auth |
| `POST` | `/api/survey/radio-create` | `radioCreate` | 需 auth |
| `POST` | `/api/survey/radio-delete` | `radioDelete` | 需 auth |
| `POST` | `/api/survey/radio-update` | `radioUpdate` | 需 auth |
| `POST` | `/api/survey/record-delete` | `recordDelete` | 需 auth |
| `POST` | `/api/survey/record-list` | `recordList` | 需 auth |
| `POST` | `/api/survey/record-note-add` | `recordNoteAdd` | 需 auth |
| `POST` | `/api/survey/record-note-delete` | `recordNoteDelete` | 需 auth |
| `POST` | `/api/survey/submit` | `submit` | **公开** |
| `POST` | `/api/survey/upload` | `upload` | **公开** |

### 会话同步状态（Sync）（`/api/sync`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/sync/refresh` | `refresh` | 需 auth |
| `POST` | `/api/sync/status` | `status` | 需 auth |

### 客服工作台（Workbench）（`/api/workbench`）

| 方法 | 路径 | Action | 鉴权 |
|---|---|---|---|
| `POST` | `/api/workbench/chat` | `chat` | 需 auth |
| `POST` | `/api/workbench/home` | `home` | 需 auth |

---

## 6. 订单插件动作（共 27 个）

订单阶段内的具体业务动作统一通过 `POST /api/order/plugin-action` 调用：

```json
{ "id": "<订单id>", "plugin_id": "standard", "action": "<动作名>", "payload": {}, "auth": "<token>" }
```

| 动作（`action`） | 插件 | 所属阶段（准入校验） |
|---|---|---|
| `add-parallel-country` | `standard` | — |
| `assign-form` | `standard` | `form_collection` |
| `auto-bind-mike` | `standard` | `form_collection` |
| `auto-init-materials` | `standard` | — |
| `check-form-completion` | `standard` | `form_collection` |
| `classify-materials` | `standard` | — |
| `commit-country` | `standard` | — |
| `edit-order-info` | `standard` | `order_info` |
| `eval-stages` | `standard` | — |
| `generate-contract` | `standard` | `order_info` |
| `generate-draft` | `standard` | — |
| `get-form-data` | `standard` | `form_collection` |
| `link-mike-submission` | `standard` | `form_collection` |
| `list-customers` | `standard` | — |
| `list-forms` | `standard` | — |
| `override-form-fields` | `standard` | `form_collection` |
| `pack-materials` | `standard` | — |
| `remove-form` | `standard` | `form_collection` |
| `retry-material-delivery` | `standard` | — |
| `save-materials` | `standard` | — |
| `save-stage-note` | `standard` | — |
| `search-form-submissions` | `standard` | `form_collection` |
| `search-mike-submissions` | `standard` | `form_collection` |
| `switch-country` | `standard` | — |
| `unwaive-stage` | `standard` | — |
| `update-form-status` | `standard` | `form_collection` |
| `waive-stage` | `standard` | — |
