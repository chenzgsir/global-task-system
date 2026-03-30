# Global Task System — 架构设计文档

**版本**：1.0（第一阶段）  
**范围**：需求边界、逻辑架构、模块职责、非功能约束与演进路线  
**关联**：[../global-task-system-design.md](../global-task-system-design.md)（存储与实现细则）、[DATA_MODEL.md](./DATA_MODEL.md)、[API_SPEC.md](./API_SPEC.md)

---

## 1. 背景与目标

### 1.1 问题陈述

OpenClaw 工作区内的任务若与会话强绑定，则存在：中断后难以恢复、多 Agent 无法协同、状态散落不可审计等问题。Global Task System（GTS）将会话视为**无状态入口**，将会话无关的权威状态落在**工作区磁盘**上，并通过统一命令与（可选）宿主动作完成跨会话协作。

### 1.2 第一阶段目标（需求梳理结论）

| 维度 | 结论 |
|------|------|
| 权威数据源 | 任务 Markdown（YAML Front Matter + 正文分区）+ `active_index.json` / `archive_index.json` |
| 主交互面 | 斜杠命令 `/task`（OpenClaw 插件）；可选 CLI `gts-cli` 复用同一执行核心 |
| 宿主协作 | 聚焦任务时返回 `host_actions`，由宿主 fork 新会话并注入 `context_files` |
| 并发与一致性 | 任务元数据：乐观锁 `revision` + 临时文件原子 rename；执行日志：独立目录 + 文件锁（设计见技术文档 2.1.1） |
| 演进 | 事件总线 / 文件监听 / Gateway 推送为后续阶段能力，本阶段在架构上预留接口位 |

---

## 2. 系统上下文

```mermaid
flowchart LR
  subgraph workspace["工作区 ~/.openclaw/workspace"]
    tasks["tasks/"]
    assets["task-assets/"]
    logs["task-logs/"]
  end
  User["用户 / Agent"] -->|"/task"| Plugin["GTS 插件"]
  Plugin -->|读写| tasks
  Plugin -->|可选| Host["OpenClaw 宿主"]
  Host -->|fork 会话 + 上下文| AgentWin["新 Agent 会话"]
  Plugin -.->|规划| Sync["SyncManager / Event Bus\n(V0.4+)"]
  Sync -.-> workspace
```

- **插件**：解析 `/task`，调用 `executeTaskCommand`，读写 `tasks/` 与索引。
- **宿主**：识别 `global-task-system.requestNewSession`，创建会话并挂载约定文件列表。
- **工作区**：所有持久化路径相对于 `workspaceRoot`（由 `resolveWorkspaceRoot` 解析）。

---

## 3. 逻辑分层架构

| 层级 | 职责 | 主要构件（代码） |
|------|------|------------------|
| **接入层** | 命令解析、帮助、标志位 | `src/commands/*`、`src/cli.ts`、`src/plugin.ts` |
| **应用服务层** | 用例编排：创建/列表/展示/删除/索引重建、会话焦点 | `executeTaskCommand`、`IndexManager`、`Task` |
| **领域与存储** | Front Matter 序列化、索引维护、路径约定 | `src/storage/task.ts`、`index-manager.ts`、`task-session.ts` |
| **集成层** | OpenClaw agent 路由、宿主动作 schema | `openclaw-agent-send.ts`、`host-actions.ts`、`plugin-config.ts` |

**依赖方向**：接入层 → 应用服务层 → 存储；集成层由应用服务层按需调用，避免存储层反向依赖插件。

---

## 4. 核心模块说明

### 4.1 TaskManager（概念模块）

对应实现中由 **`Task` + `IndexManager` + 命令处理函数** 共同承担：

- 任务 CRUD、索引与磁盘路径一致（先写 `.md` 再更新索引，见技术文档 2.5）。
- 后续将收敛为显式 `TaskManager` 类或门面，当前 V0.1 以函数式组合交付。

### 4.2 会话焦点（Task Session）

- **文件**：`tasks/.task-session.json`（`TaskSessionFocus`）。
- **用途**：标明当前对话「正在查看/编辑」的任务，支持 `show`/`edit` 省略任务 ID。
- **Bootstrap**：`tasks/.openclaw-task-bootstrap.md` 供新会话快速加载语境。

### 4.3 索引子系统

- **活跃索引**：`tasks/active_index.json`，日常 `list` 只加载此文件（含 `task_count`）。
- **归档索引**：`tasks/archive_index.json`，按需加载（设计已定，随归档功能落地）。
- **重建**：`/task rebuild-index`，支持 `--scope`、`--dry-run`、`--fast`（mtime 增量策略见技术文档）。

### 4.4 宿主动作（Host Actions）

插件**不能**代替宿主执行 `/new`。聚焦任务时返回结构化 `host_actions`，类型与字段见 [API_SPEC.md](./API_SPEC.md)。

---

## 5. 非功能需求（架构约束）

| 类别 | 要求 |
|------|------|
| 可靠性 | 元数据写入：`write temp + rename`；崩溃后可 `rebuild-index` 修复索引 |
| 时间 | 持久化字段 ISO 8601 UTC，后缀 `Z`（与实现一致） |
| 安全与权限 | V0.1 以工作区文件权限为界；`read_only_assignees` 等由 Gateway 校验（技术文档 6.3） |
| 可观测 | 执行日志与任务正文分离；列表依赖索引字段，避免全量扫盘 |
| 扩展 | 第三方同步（飞书/GitHub）为扩展位，不侵入核心读写路径 |

---

## 6. 与实现版本的映射

| 能力 | 设计文档 | 当前代码（约 V0.1） |
|------|----------|---------------------|
| new / list / show / delete / rebuild-index | ✓ | ✓ |
| edit / quit / 会话焦点 | 技术文档隐含 | ✓ |
| pause / resume / archive / retry / step / log | ✓ | 待实现 |
| 步骤锁、看门狗、双索引归档 | ✓ | 部分索引结构已备，行为迭代中 |

详细命令与规划以 [API_SPEC.md](./API_SPEC.md) 为准。

---

## 7. 风险与架构决策记录

1. **索引与文件短暂不一致**：接受；启动或显式 `rebuild-index` 可修复，优于每次 list 全目录扫描。
2. **Markdown 正文非自动合并**：元数据冲突走 `revision` + 旁路文件；日志仅追加到 `task-logs/`，降低交错写入风险。
3. **仅 `/task` 前缀**：不与 `/think` 等短别名冲突（技术文档 4.2）。

---

## 8. 文档维护

- 存储格式、目录树、状态机细节：**以 [global-task-system-design.md](../global-task-system-design.md) 为单一详解源**。
- 本文件描述**边界与分层**；字段级定义见 [DATA_MODEL.md](./DATA_MODEL.md)。
