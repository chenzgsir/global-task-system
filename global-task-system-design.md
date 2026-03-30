# 全局跨会话任务系统技术实现文档
## 1. 系统概述
### 1.1 目标
打造一套与会话无关的全局任务调度体系，支持：
- 任意会话发起、查看、操作任务
- 任务中断后可跨会话恢复
- 多Agent协同执行同一任务
- 完整的任务生命周期管理（创建/分配/执行/暂停/恢复/**失败与重试**/归档/取消/删除）
- 任务上下文永久存储、可追溯
- **人读文档与待办**：维护任务级 **README.md**（说明、背景、验收标准）及 **待办清单**（与 `steps` 可对齐或补充），支持自动生成与手动内容共存

### 1.2 设计原则
- **无状态会话**：所有任务状态持久化到磁盘，会话仅作为操作入口
- **全局唯一标识**：每个任务分配UUID，跨环境唯一
- **开放扩展**：预留第三方系统接入能力（飞书任务、GitHub Issues等）
- **高可靠性**：所有状态变更自动落盘，异常断电不丢失数据
- **元数据与正文分离策略**：机器可读字段优先落在 YAML；正文以展示与追加为主，避免对 Markdown 正文做不可靠的自动合并
- **失败显式化**：执行错误进入 `failed`，与人为 `paused`、业务 `canceled` 区分，避免退回 `pending` 导致无限重试
- **README / 待办可恢复**：自动生成区块须可识别，避免覆盖人类手写段落；待办与 `steps` 冲突时以 **YAML `steps` 为调度权威**，正文待办为展示或二次编辑入口

---
## 2. 存储层设计
### 2.1 目录结构
```
~/.openclaw/workspace/
├── tasks/
│   ├── README.md               # 工作区级任务总览（可自动生成，见 2.7）
│   ├── TODO.md                 # 可选：跨任务待办聚合（自动生成，见 2.8）
│   ├── active_index.json       # 仅活跃任务索引（日常 list 只加载此文件）
│   ├── active_index.json.tmp
│   ├── archive_index.json      # 归档任务索引（显式检索归档时再加载）
│   ├── archive_index.json.tmp
│   ├── active/
│   │   ├── <task-uuid>.md
│   │   ├── <task-uuid>.step-<stepId>.lock
│   │   └── ...
│   └── archived/
│       ├── <task-uuid>.md
│       └── ...
├── task-assets/
│   └── <task-id>/
│       ├── README.md           # 推荐：单任务人读说明（见 2.7）
│       └── ...
├── task-logs/                  # 推荐按任务分文件，见 2.1.1
│   ├── <task-id>/
│   │   ├── 2026-03-27.log
│   │   └── ...
│   └── （或扁平命名 task-logs/<task-id>-2026-03-27.log，二选一由实现约定）
├── task-snapshots/
│   └── <task-id>/
│       ├── 2026-03-27T193500Z.json
│       └── ...
└── backups/
    └── tasks-2026-03-27.tar.gz
```

**说明**：`active_index.json` 与 `archive_index.json` 拆分，减轻日常 I/O 与启动校验成本；归档列表仅在 `--all`、按条件查归档或维护命令时读取 `archive_index.json`。

### 2.1.1 执行日志落盘（强约束）
- **权威执行日志**写入 **`task-logs/` 下按任务分片的日志文件**（见上目录树），**禁止**依赖多 Agent 同时向同一任务 `.md` 内「执行日志」区块高频追加（存在行交错风险）。
- 任务 `.md` 内「执行日志」区仅保留 **引用行**（例如指向当日 log 路径或最后一条摘要）。
- 对每一分片 log 写入时使用 **文件级独占锁**（Node 可用 `proper-lockfile`、`fs-ext` 等或平台 `flock` 封装），保证多进程追加 **原子有序**。

### 2.2 任务文件格式（Markdown + YAML Front Matter）
**时间戳规范（存储层）**：
- 所有持久化时间字段（`created_at`、`updated_at`、`deadline`、`completed_at`、`error_at`、`accepted_at`、`last_updated` 等）统一为 **ISO 8601 UTC**，后缀 **`Z`**（例如 `2026-03-27T11:35:00Z`）。
- CLI、控制面板展示时转换为用户本地时区；**禁止**在磁盘上混用 `+08:00` 与 `Z` 导致解析歧义。

**约定**：
- `schema_version`：任务文件结构版本，便于迁移工具识别
- `revision`：乐观锁版本；每次由 **TaskManager 统一改写** 的元数据变更后 +1；与「仅追加日志」路径解耦（见 5.3）
- `status`（任务级）：`pending` / `in_progress` / `paused` / **`failed`** / `completed` / `canceled` / `archived`（`archived` 可与「文件位于 archived/」二选一表达，由实现约定）
- `steps`：步骤权威数据；每步 `status` 含 **`failed`**，并可记录 **`error_message`、`error_at`、`error_code`（可选）**
- `last_error`（任务级，可选）：最近一次失败摘要，便于 `/task list` 与主 Agent 快速排查
- `visibility`、`acceptance_status`：同前
- **`read_only_assignees`（可选）**：在 `visibility: private` 下，列出仅可 **读任务与日志、不可改步骤/元数据** 的 `agent:` / `user:`；与 `assignees` 互斥规则由实现约定（通常 assignee 默认可写步骤，只读列表仅浏览）
- **`readme_path`（可选）**：自定义人读说明路径（相对 `workspace` 根）；缺省为 **`task-assets/<task-id>/README.md`**

```markdown
---
schema_version: "1.2"
revision: 12
task_id: "8f9a7b6c-5d4e-3f2a-1b0c-9d8e7f6a5b4c"
title: "开发全局任务系统"
description: "实现跨会话任务管理、多Agent协同能力"
creator: "user:alice"
visibility: "private"
read_only_assignees: ["agent:observer"]
created_at: "2026-03-27T11:30:00Z"
updated_at: "2026-03-27T11:35:00Z"
deadline: "2026-03-30T15:59:59Z"
priority: "high"
status: "in_progress"
last_error: null
assignees: ["agent:cursor", "agent:researcher"]
dependencies: []
tags: ["开发", "系统架构"]
acceptance_status: "pending"
accepted_by: null
accepted_at: null
steps:
  - id: "s1"
    title: "设计存储结构"
    status: "done"
    assignee: "agent:cursor"
    depends_on: []
    mutex_group: null
    completed_at: "2026-03-27T11:32:00Z"
  - id: "s2"
    title: "实现核心命令"
    status: "doing"
    assignee: "agent:cursor"
    depends_on: ["s1"]
    mutex_group: "deploy"
    completed_at: null
  - id: "s3"
    title: "多Agent协同逻辑"
    status: "failed"
    assignee: "agent:researcher"
    depends_on: ["s2"]
    mutex_group: "deploy"
    completed_at: null
    error_at: "2026-03-27T12:10:00Z"
    error_code: "TOOL_TIMEOUT"
    error_message: "mcp 工具调用超时，已重试 2 次"
---
## 任务进度
（可由工具根据 `steps` 渲染）

## 待办事项
> 见 **2.8**：可与 `steps` 同步；以下为示例（`step:id` 用于工具对齐）

- [x] <!-- step:s1 --> 设计存储结构
- [ ] <!-- step:s2 --> 实现核心命令
- [ ] <!-- step:s3 --> 多Agent协同逻辑

## 执行日志
> 见 **2.1.1**：正文仅保留引用；完整日志在 `task-logs/<task-id>/...`

## 上下文变量
KEY=value

## 附件
- 大文件：见 task-assets/<task-id>/
```

**主体标识约定**：`creator` / `assignees` 使用统一前缀：`user:`、`agent:`、`system:`。

**步骤互斥组 `mutex_group`（可选）**：同一任务内，**相同非空 `mutex_group` 的步骤至多一个处于 `doing`**（与「不同 stepId 可并行」叠加：无组或不同组可并行，同组串互斥）。调度前除 `depends_on` 外须检查组内是否已有 `doing`。

### 2.3 活跃索引（active_index.json）
用于默认 `/task list`；可与任务文件短暂不一致，启动时允许重建（见 2.5）。根级建议维护 **`task_count`**（与 `tasks.length` 一致），便于监控与分页。

```json
{
  "version": "1.0",
  "task_count": 1,
  "last_updated": "2026-03-27T11:35:00Z",
  "tasks": [
    {
      "task_id": "8f9a7b6c-5d4e-3f2a-1b0c-9d8e7f6a5b4c",
      "title": "开发全局任务系统",
      "status": "in_progress",
      "priority": "high",
      "deadline": "2026-03-30T15:59:59Z",
      "created_at": "2026-03-27T11:30:00Z",
      "updated_at": "2026-03-27T11:35:00Z",
      "assignees": ["agent:cursor", "agent:researcher"],
      "path": "active/8f9a7b6c-5d4e-3f2a-1b0c-9d8e7f6a5b4c.md",
      "blocked": false,
      "block_reason": null
    }
  ]
}
```

### 2.4 归档索引（archive_index.json）
结构与 `active_index.json` 相同；`path` 形如 `archived/<uuid>.md`。仅在查询归档、统计或全量导出时加载，避免日常路径扫描与单文件过大。

**可选扩展（任务量极大时）**：可按 **年/月** 拆分子索引文件（如 `active_index_2026-03.json`），由根 `active_index_manifest.json` 列出分片；`/task list` 默认只加载当前月与上月分片。首版可保持单文件 + `task_count`。

### 2.5 索引与任务文件一致性（落盘顺序）
1. **任意变更**：先完成任务权威数据落盘（`<uuid>.md`）`write temp + rename`
2. **再更新** `active_index.json` 或 `archive_index.json`：临时文件 + `rename`
3. **崩溃恢复**：启动时 **校验活跃索引**：比对 `active/` 与 `active_index.json`；归档同理可按需校验；提供 **`/task rebuild-index`**（`--scope` 取值 active / archive / all）
4. **`/task rebuild-index --fast`（可选）**：非全量扫盘；仅处理 **自上次重建后 `mtime` 变化** 的任务文件与索引差异，缩短启动时间（首次或校验失败时回退全量）
5. **禁止**长时间只改索引不改任务文件（除显式重建外）

### 2.7 任务 README.md 更新策略
**定位**：任务主文件 `<uuid>.md` 面向 **机读 + 审计**；**README.md** 面向 **人类与 Agent 快速理解**（背景、范围、验收标准、相关链接），可与代码仓 `README` 习惯一致。

**路径约定**：
- **默认**：`task-assets/<task-id>/README.md`
- **覆盖**：front matter **`readme_path`** 指向仓库内其它文件（如 `docs/task-xxx.md`）时，同步命令写入该路径（须在 workspace 内或可配置白名单）

**内容分区（避免覆盖手写内容）**：
1. **自动生成区**：由工具维护，用明确边界包裹，例如：
   - HTML 注释：`<!-- AUTO-GENERATED-BY-OPENCLAW-TASK:BEGIN -->` … `<!-- END -->`
   - 或一级标题 `## 任务状态摘要（自动）` 下仅工具写入（实现须在 regen 时 **只替换该节**）
2. **自由编辑区**：上述区块之外全部由用户与 Agent 手写，**任何 `readme sync` 不得删除或改写**

**自动生成区建议字段**：标题、`task_id`、当前 `status`、负责人、`deadline`（UTC+展示）、当前步骤一句摘要、指向 `<uuid>.md` 与 `task-logs` 的链接。

**更新触发**（可配置组合）：
- **`/task readme sync <taskId>`**：立即根据当前任务文件重算自动生成区
- **状态变更后**：`status`、`assignees`、`deadline` 变更时可选 **防抖后** 更新（如 30s 内合并一次）
- **归档**：归档时可追加一行「已归档于 …」到自动生成区或单独小节
- **工作区总览**：**`tasks/README.md`** 由 **`/task readme sync-all`**（或定时）根据 `active_index.json` 生成活跃任务表格（ID、标题、状态、截止），**不**替代单任务 README

**模块**：由 **TaskManager** 调用 **ReadmeSync** 子逻辑；写盘同样 **`write temp + rename`**。

### 2.8 待办事项（To-do）与步骤 `steps`
**权威来源**：调度、依赖、锁、重试仍以 front matter **`steps[]`** 为准；正文 **「## 待办事项」** 为 **人类可读清单**，可与 `steps` **双向或单向同步**。

**正文格式约定**（GitHub 风格）：
- `- [ ]` 未完成 / `- [x]` 已完成
- 每行末尾或行内保留 **步骤锚点** HTML 注释：`<!-- step:<stepId> -->`，便于 **`/task todo sync`** 与 `steps[].status` 对齐（无注释的行为 **自由待办**，不参与步骤映射）

**两类条目**：
1. **映射型**：带 `<!-- step:sN -->`，与 `steps` 一一对应；`step` 为 `done` 时同步为 `[x]`，`doing` 可在文案旁标注「进行中」（可选）
2. **补充型**：无 `step:` 注释，表示计划外杂项（如「联系法务」）；**仅**出现在正文，不自动进入 `steps`（若需进 `steps` 应使用 `/task step` 新增步骤定义）

**同步策略**：
- **`/task todo sync <taskId> [--direction=from-steps|to-steps]`**
  - `from-steps`（默认）：根据 YAML `steps` **重写**「待办事项」中带 `step:` 的行勾选状态与标题（**仅替换映射行**，保留补充型条目与手写说明）
  - `to-steps`：仅当某映射行被人工改为 `[x]` 且 YAML 中仍为 `pending/doing` 时，可选策略：**提示确认**后将该步置为 `done`（防止与乐观锁冲突，建议走 `/task step` 为主，此模式为辅助）
- **`/task step` 成功更新步骤后**：可配置 **自动**执行一次 `from-steps` 的轻量更新（debounce），保持 README 与任务 md 内待办列表一致

**跨任务聚合（可选）**：**`tasks/TODO.md`** 列出所有 **活跃** 任务中 `status != done` 的 `steps`（及可选补充待办），由定时或 **`/task todo sync-all`** 生成，便于每日站会；数据源为索引 + 扫描 md，**只读生成**。

---
## 3. 核心逻辑层设计
### 3.1 任务状态流转
```
pending → in_progress ↔ paused → completed → archived
           ↓         ↓
         failed    canceled
           ↓         ↓
    /task retry   (→ archived)
           ↓
      in_progress
```
**语义说明**：
- `paused`：用户主动暂停、计划内中断；**不**表示工具/API 执行失败
- `failed`：Agent 执行失败（API 超时、上下文超限、工具崩溃等）；**禁止**为消化失败而简单改回 `pending`（易导致无限重试），应经 **`/task retry`** 或人工修复后再进入 `in_progress`

**状态变更触发条件**：
- `pending` → `in_progress`：分配或首步认领
- `in_progress` → `paused`：`/task pause` / 用户或策略约定的计划内挂起
- `paused` → `in_progress`：`/task resume`
- `in_progress` → `failed`：步骤或运行时上报错误；记录 `last_error` 与失败步骤的 `error_*` 字段
- `failed` → `in_progress`：**`/task retry`**（可选带 `stepId`）：清理相关锁、按需重置步骤状态后重新调度；可配置重试次数上限（超出后保持 `failed` 需人工处理）
- `in_progress` → `completed`：所有步骤 `done` + 验收策略满足（见原约定）
- `completed` / `canceled` → `archived`：`/task archive`
- **任意状态** → `canceled`：`/task cancel`
- **物理删除**：`/task delete`（建议仅 `canceled` / `archived`）；`--force` 仅跳过确认

### 3.2 核心模块
| 模块 | 职责 | 实现要点 |
|------|------|----------|
| TaskManager | CRUD、状态、双索引、**锁看门狗**、**README/待办同步** | 写操作串行化或文件锁；`revision`；2.5 落盘顺序；触发 **ReadmeSync**、**TodoSync**（见 2.7、2.8） |
| TaskExecutor | 调度、依赖、失败上报、retry 协作 | 失败写 `failed` 与 `error_*`；不静默回退 `pending` |
| SyncManager | 跨会话变更送达 | **主路径**：进程内 **Event Bus** 或 Gateway **WebSocket/SSE** 广播（`TaskUpdated`、`StepCompleted` 等）；**兜底**：`chokidar` + **mtime 轮询**（默认间隔 **2–5s** 可配置，退避上限建议 **≤30s**，避免 Agent 长时间看不到变更）；批量写 **debounce**（100–300ms）合并事件，避免回调风暴 |
| LockWatchdog | 清理僵尸锁 | 启动全量扫描 + **周期（如每 60s）**扫描 `active/*.lock`，删除 `lease_until < now()` 的文件；删除前可发 **`LockExpired`**（见下） |
| ArchiveManager | 归档/恢复 | 移动 md、assets、snapshot；更新 **active_index 与 archive_index**；清理 `.lock` |

### 3.3 并发控制（乐观锁 + 步骤租约）
**乐观锁（元数据 / 步骤）**：同前；冲突旁路 `*.conflict-*.md`。

**步骤互斥（同一步骤仅一执行者）**：
- 锁路径：`tasks/active/<uuid>.step-<stepId>.lock`
- **锁文件 JSON 建议字段**：

```json
{
  "holder_agent_id": "agent:cursor",
  "holder_session_id": "optional-gateway-session",
  "pid": 12345,
  "lease_until": "2026-03-27T12:15:00Z",
  "heartbeat_sec": 60,
  "issued_at": "2026-03-27T12:10:00Z"
}
```

- **`holder_agent_id`（必填）**：逻辑身份；**锁重入**以「请求方 `agent_id` 与 `holder_agent_id` 一致且锁未过期」为准，允许续租，**避免**仅依赖 `pid`（进程重启后 pid 会变）
- **`pid`（可选）**：排障与审计；不作为跨重启重入的唯一依据
- **`holder_session_id`（可选）**：同一 Agent 多连接时辅助区分
- **获取锁**：文件不存在，或 `lease_until` 已过期（或策略允许管理员抢占），则创建/覆盖
- **续租**：持有者周期性更新 `lease_until`；**OOM/强杀**后锁文件残留，由 **LockWatchdog** 与 **TTL** 回收

### 3.4 锁看门狗（Lock Watchdog）
- **触发**：TaskManager / Gateway **启动时**对 `tasks/active/` 下所有 `*.lock` 做一次扫描；注册 **定时器（建议每 60 秒）**重复扫描
- **规则**：若解析 JSON 后 `lease_until < 当前时间（UTC）**，则 **删除**该 `.lock` 文件（或移至 `.lock.expired/` 备查，由实现选择）
- **监控与通知**：清理过期锁前，经 **Event Bus** 或 OpenClaw 通知通道发送 **`LockExpired`**（载荷含 `task_id`、`step_id`、`former_holder_agent_id`）；可选在 **续租长期失败**（即将过期前 N 秒未刷新）时发 **`LockLeaseWarning`** 给 `creator` / `assignees`，便于人工介入
- **与 `/task unlock` 关系**：看门狗处理「过期」；`unlock --force` 处理「未过期但需人工介入」的死锁

### 3.5 步骤锁与 TaskExecutor 交互
1. 开始执行某步：`depends_on` 校验 → **`mutex_group` 校验**（同组无其它步为 `doing`）→ 获取该步锁（校验 `holder_agent_id` 重入）
2. 正常结束：释放锁，步骤 `done`，`revision`++
3. 失败结束：释放锁（或保留锁至超时由看门狗清理，由实现统一约定），步骤 `failed` 并写 `error_*`，任务可置 `failed`
4. 并行：不同 `stepId`、且 **互斥组不冲突** 时可同时持锁；**同 `mutex_group` 至多一把「步骤级」有效锁**（与单步 `.lock` 文件一致：同组内仍按单步申请，调度器保证组内互斥）

### 3.6 依赖任务与调度规则（TaskExecutor）
- **任务级 `dependencies`**：依赖任务状态 ∈ `{ completed, archived }` 方可启动本任务步骤（`canceled` 默认不解除阻塞，除非配置）
- **步骤级 `depends_on`**：依赖步骤均为 `done` 后，该步可 `doing`；**依赖步骤为 `failed` 时**，本步应保持 `pending` 或blocked，直至 `/task retry` 修复上游
- **阻塞展示**：更新 `active_index.json` 的 `blocked` / `block_reason`

### 3.7 跨会话同步：事件总线为主、文件监听为辅
- **同机、连接 Gateway 的会话**：订阅内存 **Event Bus**（或 Gateway 转发的 **WebSocket/SSE**），事件类型示例：`TaskCreated`、`TaskUpdated`、`StepCompleted`、`TaskFailed`、`LockReleased`、**`LockExpired`**（与 3.4 看门狗一致）、可选 **`LockLeaseWarning`**
- **UI / 会话**：收到事件后 **先更新内存视图**，磁盘仍为权威；必要时再 `show` 拉取
- **外部手工改 md、未连 Gateway 的进程**：依赖 **chokidar**；监听不可用时降级为 **mtime 轮询**（参数与 3.2 SyncManager 一致：**默认间隔 2–5s**，退避上限 **≤30s**，可配置）
- **批量更新 steps**：TaskManager **debounce**（如 100–300ms）合并多次落盘引发的监听回调，避免风暴

### 3.8 与「原版 OpenClaw」栈对齐
- 实现优先 **TypeScript / Node.js**；Event Bus 可用 `EventEmitter` 或现有 Gateway 消息通道
- YAML、`write temp + rename` 等均用 Node 生态

---
## 4. 命令交互层设计
### 4.1 全局命令体系
| 命令 | 参数 | 功能 |
|------|------|------|
| `/task new` | `<标题> [--desc=] [--deadline=] [--priority=] [--assign=] [--visibility=]` | 创建任务 |
| `/task list` | `[--status=] [--priority=] [--assignee=] [--tag=] [--all] [--blocked] [--archive] [--search=关键词] [--sort=deadline 等] [--order=asc 或 desc]` | 列出任务；`--search` 匹配 title、description、tags（可扩展全文）；`--sort` 取值含 deadline、priority、updated、created，**优先用索引字段**（见 2.3）；默认排序可配置为如 deadline 升序；`--archive` 时读 `archive_index.json` |
| `/task show` | `<任务ID> [--logs] [--full]` | 详情 |
| `/task assign` | `<任务ID> <Agent名...>` | 分配 |
| `/task pause` | `<任务ID> [--reason=]` | 暂停 |
| `/task resume` | `<任务ID>` | 恢复 |
| `/task retry` | `<任务ID> [stepId] [--max=次数]` | 针对 **`failed`** 任务或步骤：清理相关锁、重置目标步骤（及策略规定的下游）、回到可调度状态并 **`in_progress`**；可配合重试上限 |
| `/task unlock` | `<任务ID> [stepId] [--force]` | 强制删除指定或全部步骤锁；`--force` 表示未过期也删除（管理员/主会话）；用于死锁介入 |
| `/task update` | `<任务ID> [--title=] ...` | 更新元信息（校验 `revision`） |
| `/task step` | `<任务ID> <stepId> [--status=done/doing/pending/**failed**] [--assignee=] [--desc=] [--error_message=]` | 更新步骤；失败场景可写 `error_*` |
| `/task log` | `<任务ID> <内容> [--sender=] [--ref=]` | 向 **task-logs** 追加一行（见 2.1.1，写前加**独占锁**）；**不修改**任务 `.md` 的 `revision`；不在此路径更新 YAML 元数据 |
| `/task log-append` | 与 `/task log` 相同 | **别名**，语义完全一致，便于脚本与文档检索 |
| `/task approve` | `<任务ID> [--by=]` | 验收通过 |
| `/task cancel` | `<任务ID> [--reason=]` | 取消 |
| `/task archive` | `<任务ID>` | 归档（更新双索引） |
| `/task delete` | `<任务ID> [--force]` | 物理删除（建议仅 canceled/archived） |
| `/task clean` | `[--days=30] [--dry-run] [--include-snapshots] [--include-logs]` | 清理 **超过 N 天的已归档任务文件**、孤儿快照、可选旧日志；**默认不碰 `active/`**；可配置由定时任务调用 |
| `/task snapshot` | `<任务ID> [--reason=里程碑或说明]` | **手动**立即写入 `task-snapshots/<task-id>/`（内容约定见 6.1）；用于发版前、排障前或关键步骤完成时 |
| `/task export` | `<任务ID> [--format=] [--output=]` | 导出 |
| `/task rebuild-index` | `[--dry-run] [--scope=]` active / archive / all + 可选 `[--fast]` | 全量重建索引；**`--fast`** 时仅处理 `mtime` 自上次重建以来变化过的任务文件（见 2.5），校验失败回退全量 |
| `/task readme sync` | `<任务ID>` | 按 **2.7** 更新该任务 README 自动生成区（默认 `task-assets/<id>/README.md` 或 `readme_path`） |
| `/task readme sync-all` | `[--dry-run]` | 刷新 **`tasks/README.md`** 活跃任务总览表 |
| `/task todo sync` | `<任务ID> [--direction=from-steps 或 to-steps]` | 按 **2.8** 同步任务 `.md` 内「## 待办事项」与 `steps`；默认 `from-steps` |
| `/task todo sync-all` | `[--dry-run]` | 可选：重生成 **`tasks/TODO.md`** 跨任务待办聚合 |

### 4.2 命令前缀（无短别名）
- 插件与 CLI **仅**识别 **`/task`** 前缀（大小写不敏感实现以代码为准）。
- **不**提供 `/t`、`/tl`、`/ts` 等别名：OpenClaw 中 **`/think`** 等指令与 `/t` 类简写冲突，故任务系统入口统一为 **`/task`**。

---
## 5. 多Agent协同机制
### 5.1 协同模式
1. **串行**：`depends_on` 保证顺序
2. **并行**：多 `stepId` 无环依赖可同时 `doing`
3. **互斥组**：相同非空 **`mutex_group`** 的步骤至多一个为 `doing`（与 2.2、3.5 一致）；用于「部署 / 独占资源」类步骤
4. **审批**：同前
5. **失败与恢复**：步骤 `failed` 后由主 Agent 或用户处理，**`/task retry`** 重新进入执行；与 `paused` 区分

### 5.2 任务上下文共享
- **执行日志**：一律走 **2.1.1**（`task-logs/` 分片 + 独占锁）；任务 `.md` 内仅引用
- **人读说明与总览**：**2.7** `README.md`；Agent 接手任务时优先读 README 自由编辑区 + 自动生成摘要
- **待办**：**2.8** 正文「## 待办事项」与 `steps` 配合；排期与互斥仍以 YAML 为准
- **附件**：`task-assets/<task-id>/`，与任务生命周期一致
- **上下文变量**：当前可为正文区 `KEY=value`；**演进（建议 V0.4+）**：在 front matter 增加 **`context`** YAML 对象（支持嵌套），与旧格式并存时由解析器 **向后兼容**（先读 `context`，若无则解析正文区单行）

### 5.3 冲突解决
- **元数据 / steps**：`revision` 乐观锁 + `*.conflict-*.md` 旁路；**不做**整篇 Markdown 自动合并
- **日志**：仅向 **task-logs** 追加并加锁（2.1.1）；**`/task log` 不 bump `revision`**，减少与 `update`/`step` 的写冲突

---
## 6. 异常处理与可靠性
### 6.1 异常恢复与快照
- **启动扫描**：对 `in_progress` / **`failed`** 任务提示恢复、重试或标记 `paused`
- **周期快照**：默认每 **5 分钟**（可配置）写入 `task-snapshots/<task-id>/<ISO8601>Z.json`；内容建议含：front matter 快照、`steps` 副本、最近日志文件路径、上下文键值
- **保留策略**：例如每任务保留最近 **20** 份或总占用 **≤50MB**，超出删除最旧
- **手动快照**：**`/task snapshot`** 立即落盘一份（可带 `--reason=` 写入快照元数据）；关键里程碑或策略可在某步 **`done`** 时 **强制快照**（由 TaskExecutor 配置）
- **断电**：以 `write temp + rename` 为准；快照失败不破坏已成功写入的任务 `.md`

### 6.2 数据备份
同前；`clean` 与备份策略协调，避免误删未备份归档（可先备份再 clean）。

### 6.3 权限控制
- **`read_only_assignees`**（见 2.2）：仅允许 **读** 任务详情与日志流，**禁止** `update` / `step` / `assign` / 持锁写步骤（与 `assignees` 权限区分由 Gateway 统一校验）
- `/task unlock --force`、`/task clean`、`rebuild-index`（含 `--fast`）、`/task snapshot`（若需限制）：建议仅 **创建者、主会话或管理员角色** 可执行（与 OpenClaw 身份模型对齐）

---
## 7. 扩展能力
### 7.1 第三方系统集成
同前。

### 7.2 统计分析
同前；可基于 `active_index.json` / `archive_index.json`（含 **`task_count`、`deadline`**）与任务 md 聚合；若后续引入 front matter **`context`** 对象，报表可订阅约定键名（如 `sprint_id`）。

---
## 8. 开发 Roadmap（建议节奏）
| 阶段 | 建议周期 | 交付内容 |
|------|----------|----------|
| V0.1 | 2–3 天 | 目录 + `active_index` + **`task_count`**；**UTC（Z）** 时间；`schema_version`/`revision`；new/list/show；`rebuild-index` + **`--fast`** |
| V0.2 | 2–3 天 | 状态机含 **failed**；pause/resume；**retry**；cancel/delete；archive + **archive_index** |
| V0.3 | 3–4 天 | `steps` + **failed/error_*`；**`mutex_group`**；步骤锁 JSON；**LockWatchdog** + **`LockExpired` 事件**；**unlock**；**task-logs 分片 + 独占锁** |
| V0.4 | 3–5 天 | **Event Bus / WS** + chokidar + **轮询参数** + **debounce**；**list --search / --sort**；乐观锁与 conflict 旁路；可选 **`context` YAML** |
| V0.5 | 2–4 天 | **`/task clean`**；**`/task snapshot`**；周期快照与保留；备份；**`read_only_assignees`** 校验 |
| V0.6 | 2–3 天 | **README**：`task-assets/.../README.md` + **`/task readme sync` / `sync-all`**（2.7）；**待办**：「## 待办事项」+ **`/task todo sync`**，可选 **`tasks/TODO.md`**（2.8） |
| V1.0 | 3–5 天 | 测试、文档与运维说明 |

---
## 9. 修订记录（文档）
| 版本 | 说明 |
|------|------|
| 文档 1.1 | cancel/delete、revision/steps、落盘顺序、跨平台监听、步骤锁、依赖、快照、权限、冲突、Roadmap |
| 文档 1.2 | **failed/retry**；锁 JSON（**agent_id 重入**、pid 辅助）；**LockWatchdog**；**active/archive 双索引**；**Event Bus + debounce**；**retry/unlock/clean**；`rebuild-index --scope` |
| 文档 1.3 | 移除 SQLite 二级索引方案；索引仅以 JSON + 任务 md 为准 |
| 文档 1.4 | Grok 建议合并：**UTC**；**2.1.1** 日志分片与锁；**task_count**、**deadline** 索引；**mutex_group**；**rebuild --fast**；list **search/sort**；**LockExpired** / 轮询参数 |
| 文档 1.5 | **续**：`/task snapshot`；**log / log-append**（不 bump revision）；**5.x / 6.x** 展开；**context** 演进与 Roadmap 对齐 |
| 文档 1.6 | **2.7** 任务 **README.md** 路径、自动生成区与更新触发；**2.8** 待办与 **steps** 映射、**TODO.md** 聚合；命令 **readme/todo sync**；Roadmap **V0.6** |
