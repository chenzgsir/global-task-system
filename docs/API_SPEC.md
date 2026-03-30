# Global Task System — API 接口规范

**版本**：1.0（第一阶段）  
**关联**：[../src/index.ts](../src/index.ts)、[../src/commands/task-commands.ts](../src/commands/task-commands.ts)、[../src/host-actions.ts](../src/host-actions.ts)

GTS 的「API」包含三层：**斜杠命令（用户/Agent）**、**TypeScript 程序入口（库/插件）**、**宿主动作契约（JSON）**。HTTP REST 非当前必选项，文末给出预留约定。

---

## 1. 斜杠命令：`/task`

### 1.1 通用约定

- **前缀**：仅识别 `/task`（大小写实现以代码为准，建议不敏感）。
- **解析**：子命令 + 位置参数 + `--key=value` / `--flag` 风格标志（见 `parse-args.ts`）。
- **任务 ID**：完整 UUID 或**唯一前缀**；歧义时返回错误并列出候选。
- **工作区**：由宿主注入 `CommandContext.workspaceRoot`，否则从环境/进程推断 `resolveWorkspaceRoot()`。

### 1.2 当前已实现（V0.1）

| 子命令 | 语法摘要 | 行为 |
|--------|----------|------|
| `help` | `/task`、`/task help` | 输出帮助 |
| `new` | `/task new <标题> [--desc=] [--deadline=] [--priority=] [--assign=] [--visibility=]` | 创建任务，写 `tasks/active/<id>.md`，更新索引；**edit 焦点**并尝试 agent / `host_actions` |
| `list` | `/task list [--status=] [--priority=] [--assignee=]` | 自 `active_index.json` 筛选并输出表格行 |
| `show` | `/task show [<id\|前缀>] [--full]` | 展示 YAML 摘要与正文；**view 焦点**；可省略 id（依赖会话文件） |
| `edit` | `/task edit [<id\|前缀>]` | **edit 焦点**；可省略 id |
| `quit` | `/task quit` | 清除 `tasks/.task-session.json` |
| `delete` | `/task delete <id> [--force]` | 删除任务与索引项；若与当前会话一致则清除会话 |
| `rebuild-index` | `/task rebuild-index [--dry-run] [--fast] [--scope=active\|archive\|all]` | 重建索引 |

**标志说明**：

- `new`：`--assign` 多个以英文逗号分隔；`--deadline` 支持可被 `Date` 解析的字符串，存储为 UTC ISO。
- `list`：筛选值为精确匹配（`status`/`priority` 与存储一致）。
- `show`：`--full` 输出完整正文，否则截断并提示。
- `delete`：`--force` 跳过部分校验（实现以 `IndexManager.deleteTask` 为准）。

### 1.3 规划中（与设计文档对齐，尚未全部实现）

以下命令在 [global-task-system-design.md §4.1](../global-task-system-design.md) 中定义，**接口规范先行**，落地时分版本实现：

`assign`、`pause`、`resume`、`retry`、`unlock`、`update`、`step`、`log` / `log-append`、`approve`、`cancel`、`archive`、`clean`、`snapshot`、`export`、`readme sync`、`readme sync-all`、`todo sync`、`todo sync-all`。

规划中的通用错误语义建议：

- **未找到**：任务 ID 无效或文件缺失。
- **冲突**：`revision` 不匹配（乐观锁）；返回当前 `revision` 提示重读。
- **非法状态迁移**：说明当前 `status` 与允许的操作。

---

## 2. TypeScript 程序 API（npm 包导出）

### 2.1 命令执行入口

```ts
// 语义说明，非逐字生成的 .d.ts
function executeTaskCommand(
  rawInput: string,
  ctx?: CommandContext
): Promise<TaskCommandResult>;
```

**`CommandContext`**（节选，完整见源码）：

| 字段 | 类型 | 说明 |
|------|------|------|
| `workspaceRoot` | string? | 工作区根路径 |
| `creator` | string? | `new` 时写入 `creator` |
| `agentSend` | AgentSendRouting? | `sessionId` / `to` / `agent` 三选一，用于 fork agent |
| `autoAgentSend` | boolean? | 为 `false` 时不调用 openclaw agent，仍返回 `host_actions` |
| `openclawBin` | string? | CLI 路径 |
| `agentTimeoutMs` | number? | 超时毫秒 |

**`TaskCommandResult`**：

| 字段 | 类型 | 说明 |
|------|------|------|
| `text` | string | 展示给用户的 Markdown/纯文本 |
| `host_actions` | TaskHostAction[]? | 可选；宿主消费的结构化动作 |

### 2.2 存储与配置（公开导出摘要）

宿主与扩展可组合使用：

- `Task`、`IndexManager`：任务实体与索引。
- `resolveWorkspaceRoot`、`taskPaths`：路径解析。
- `readTaskSession`、`setTaskSession`、`clearTaskSession`、`writeOpenclawTaskBootstrapFile`：会话与 bootstrap。
- `readGlobalTaskPluginConfig`、`resolveAgentSendRouting`、`GlobalTaskPluginUserConfig`：插件配置。
- `forkTaskFocusViaOpenclawAgent`、`hasAgentSendRouting`、`routingArgsForOpenclawAgent`：agent 集成。
- 类型导出：`ActiveIndex`、`ActiveIndexEntry`、`TaskFrontMatter`、`TaskStatus`、`Priority`、`TaskSessionFocus`、`TaskSessionMode` 等。

完整列表以 `src/index.ts` 为准。

### 2.3 CLI

- **命令**：`gts-cli`（package `bin`）。
- **语义**：与插件共用核心逻辑；参数形式以实现为准（可后续与 `/task` 标志对齐文档）。

---

## 3. 宿主动作（Host Actions）契约

### 3.1 版本

- **常量**：`GLOBAL_TASK_HOST_ACTION_SCHEMA = "1.0"`。
- 宿主应校验 `schema`，未知版本可降级为仅展示 `summary`。

### 3.2 `global-task-system.requestNewSession`

插件在 `new` / `show` / `edit` 成功并需要新会话加载任务语境时返回（若自动 agent 成功则可能无 `host_actions`）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `type` | 字面量 `global-task-system.requestNewSession` | 是 | 判别符 |
| `schema` | `"1.0"` | 是 | 契约版本 |
| `task_id` | string | 是 | UUID |
| `mode` | `view` \| `edit` | 是 | 语境模式 |
| `context_files` | string[] | 是 | 相对 workspace 根的路径，建议注入上下文 |
| `summary` | string | 是 | 人类可读摘要 |

**默认 `context_files` 示例**（实现中已包含）：

- `tasks/.task-session.json`
- `tasks/.openclaw-task-bootstrap.md`
- `tasks/active/<task_id>.md`
- `AGENTS.md`
- `ROUTER.md`

宿主**必须**在具备能力时：fork 新会话、注入上述文件、继续用户任务流。无法实现时至少展示 `text` 与 `summary`。

---

## 4. 插件配置 Schema（openclaw.plugin.json）

与仓库根 `openclaw.plugin.json` 一致，摘要：

| 属性 | 类型 | 说明 |
|------|------|------|
| `autoAgentSend` | boolean? | 有路由时是否自动执行 openclaw agent |
| `openclawBin` | string? | CLI 路径 |
| `agentTimeoutMs` | number? | 超时毫秒 |
| `agentSend.sessionId` | string? | 路由三选一 |
| `agentSend.to` | string? | 路由三选一 |
| `agentSend.agent` | string? | 路由三选一 |

环境变量（实现常用，非 JSON schema 部分）：

- `OPENCLAW_BIN`
- `GLOBAL_TASK_AGENT_TIMEOUT_MS`
- `GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND=1`：跳过自动 agent

---

## 5. 预留：HTTP / Gateway API（非当前交付）

若未来由 Gateway 暴露 REST 或 WebSocket，建议：

- **资源**：`/api/v1/tasks`、`/api/v1/tasks/{id}`、`/api/v1/tasks/{id}/steps/{stepId}`。
- **写操作**：请求体携带 `expected_revision` 与命令幂等键。
- **实时**：订阅 `TaskUpdated`、`StepCompleted`、`LockExpired` 等事件，载荷字段与 [DATA_MODEL.md](./DATA_MODEL.md) 对齐。

首版可不实现；本节约定避免后续与文件模型脱节。

---

## 6. 版本与兼容性

- 本规范 **1.0** 与 GTS npm **0.1.x** 对齐。
- `host_actions.schema` 升级时须向后兼容或并行支持一期。
- 命令新增子动词应更新本文件与 `helpText()`。
