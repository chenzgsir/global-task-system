# Global Task System — 数据模型设计

**版本**：1.0（第一阶段）  
**关联**：[../src/types.ts](../src/types.ts)、[../global-task-system-design.md](../global-task-system-design.md)

本文档给出**概念实体**、**持久化结构**与**约束**；TypeScript 类型以仓库 `src/types.ts` 为规范源，二者冲突时以代码为准并应修正文档。

---

## 1. 概念模型（ER 语义）

```mermaid
erDiagram
  WORKSPACE ||--o{ TASK_FILE : contains
  TASK_FILE ||--o{ TASK_STEP : has
  WORKSPACE ||--|| ACTIVE_INDEX : has
  WORKSPACE ||--|| ARCHIVE_INDEX : has
  WORKSPACE ||--o| TASK_SESSION : optional_focus
  TASK_FILE ||--o{ STEP_LOCK : may_have
  TASK_FILE ||--o{ TASK_LOG_FILE : logs_in
```

| 实体 | 说明 |
|------|------|
| **TaskFile** | 单任务权威：`tasks/active/<uuid>.md` 或 `tasks/archived/<uuid>.md` |
| **ActiveIndex / ArchiveIndex** | 任务列表投影，加速查询与 `task_count` |
| **TaskSessionFocus** | 当前会话锚定的 `task_id` + `view`/`edit` |
| **StepLock** | 步骤执行租约文件（JSON），路径见技术文档 3.3 |
| **TaskLogFile** | `task-logs/<task-id>/` 下按日或约定命名的追加日志 |

---

## 2. 枚举与标量约定

### 2.1 `TaskStatus`（任务级）

`pending` | `in_progress` | `paused` | `failed` | `completed` | `canceled` | `archived`

状态迁移见 [global-task-system-design.md §3.1](../global-task-system-design.md)。

### 2.2 `Priority`

`low` | `medium` | `high` | `urgent`

### 2.3 步骤 `TaskStep.status`

`pending` | `doing` | `done` | `failed`

失败时填充 `error_at`、`error_code`、`error_message`（可选）。

### 2.4 主体标识（`creator` / `assignees` / `read_only_assignees`）

统一前缀：`user:`、`agent:`、`system:`。

### 2.5 时间

所有持久化时间：**ISO 8601 UTC**，格式以 `Z` 结尾，例如 `2026-03-30T12:00:00Z`。

---

## 3. 任务文件（Markdown + YAML Front Matter）

物理路径：

- 活跃：`tasks/active/<task_id>.md`
- 归档：`tasks/archived/<task_id>.md`

### 3.1 Front Matter — `TaskFrontMatter`

与 `src/types.ts` 中 `TaskFrontMatter` 对齐：

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `schema_version` | string | 是 | 任务文件结构版本，便于迁移 |
| `revision` | number | 是 | 乐观锁；元数据/步骤统一改写时递增 |
| `task_id` | string | 是 | UUID |
| `title` | string | 是 | 标题 |
| `description` | string | 是 | 摘要 |
| `creator` | string | 是 | 创建者标识 |
| `visibility` | `private` \| `public` | 是 | 可见性 |
| `read_only_assignees` | string[] | 否 | 仅可读成员 |
| `created_at` | string | 是 | UTC |
| `updated_at` | string | 是 | UTC |
| `deadline` | string \| null | 是 | UTC 或 null |
| `priority` | Priority | 是 | 优先级 |
| `status` | TaskStatus | 是 | 任务状态 |
| `last_error` | string \| null | 是 | 最近失败摘要 |
| `assignees` | string[] | 是 | 可写执行方列表 |
| `dependencies` | string[] | 是 | 依赖的其他 `task_id` |
| `tags` | string[] | 是 | 标签 |
| `acceptance_status` | string | 是 | 验收状态 |
| `accepted_by` | string \| null | 是 | 验收人 |
| `accepted_at` | string \| null | 是 | 验收时间 UTC |
| `steps` | TaskStep[] | 是 | 步骤权威数据 |
| `readme_path` | string \| null | 否 | 自定义人读 README 路径 |

### 3.2 `TaskStep`（数组元素）

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | string | 步骤 ID，如 `s1` |
| `title` | string | 标题 |
| `status` | 见 2.3 | 步骤状态 |
| `assignee` | string \| null | 负责人 |
| `depends_on` | string[] | 依赖的步骤 id |
| `mutex_group` | string \| null | 同组至多一步 `doing` |
| `completed_at` | string \| null | UTC |
| `error_at` | string \| null | 可选 |
| `error_code` | string \| null | 可选 |
| `error_message` | string \| null | 可选 |

### 3.3 正文分区（非 YAML）

约定章节包括（可逐步落地）：任务进度、待办事项（与 `steps` 映射规则见技术文档 2.8）、执行日志引用、上下文变量、附件说明等。**正文与 YAML 冲突时，调度以 YAML `steps` 为准。**

---

## 4. 索引文件

### 4.1 `ActiveIndex`（`active_index.json`）

| 字段 | 类型 | 说明 |
|------|------|------|
| `version` | string | 索引格式版本 |
| `task_count` | number | 与 `tasks.length` 一致 |
| `last_updated` | string | UTC |
| `tasks` | ActiveIndexEntry[] | 条目列表 |

### 4.2 `ActiveIndexEntry`

| 字段 | 类型 | 说明 |
|------|------|------|
| `task_id` | string | UUID |
| `title` | string | 标题 |
| `status` | TaskStatus | 状态 |
| `priority` | Priority | 优先级 |
| `deadline` | string \| null | UTC |
| `created_at` | string | UTC |
| `updated_at` | string | UTC |
| `assignees` | string[] | 分配列表 |
| `path` | string | 相对 `tasks/` 的路径，如 `active/<uuid>.md` |
| `blocked` | boolean | 是否被依赖等阻塞 |
| `block_reason` | string \| null | 阻塞原因 |

`archive_index.json` 条目结构相同，`path` 形如 `archived/<uuid>.md`。

---

## 5. 会话焦点：`tasks/.task-session.json`

对应类型 `TaskSessionFocus`：

| 字段 | 类型 | 说明 |
|------|------|------|
| `version` | string | 文件格式版本 |
| `task_id` | string | 当前聚焦任务 |
| `mode` | `view` \| `edit` | 查看或可写语境 |
| `focused_at` | string | 首次聚焦该任务时间 UTC |
| `updated_at` | string | 最后更新时间 UTC |

---

## 6. 重建状态（可选持久化）

`RebuildState`（用于 `--fast` 重建）：

| 字段 | 说明 |
|------|------|
| `version` | 状态文件格式版本 |
| `file_mtimes` | 相对 `tasks` 目录路径 → 上次编入索引的 mtime（ms） |
| `last_full_rebuild_at` | 上次全量重建时间 UTC |

具体文件名与是否启用以 `IndexManager` 实现为准。

---

## 7. 步骤锁文件（JSON）

路径：`tasks/active/<task_id>.step-<stepId>.lock`

建议字段（与技术文档一致）：

- `holder_agent_id`（必填）
- `holder_session_id`（可选）
- `pid`（可选）
- `lease_until`（UTC）
- `heartbeat_sec`
- `issued_at`（UTC）

---

## 8. 数据完整性规则（摘要）

1. **先写任务文件，再更新索引**（技术文档 2.5）。
2. **`revision`**：仅在 TaskManager 统一改写元数据/步骤时递增；`/task log` 类路径不 bump `revision`（设计约定）。
3. **依赖**：任务级 `dependencies` 要求依赖任务处于 `completed` 或 `archived`（可配置是否接受 `canceled`）。
4. **互斥组**：同一任务内相同非空 `mutex_group` 至多一步为 `doing`。

---

## 9. 与代码同步

新增字段或枚举时，应：

1. 更新 `src/types.ts` 与序列化/反序列化逻辑；
2. 递增 `schema_version` 或提供迁移脚本；
3. 同步本文件与 [global-task-system-design.md](../global-task-system-design.md)。
