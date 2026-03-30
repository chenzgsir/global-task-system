import type { Task } from "./task.js";
import type { TaskSessionMode } from "../types.js";
import { nowUtcIso } from "../utils/time.js";

/** 与 tasks/.task-session.json 同步；供宿主注入新会话上下文 */
export function renderOpenclawTaskBootstrap(
  task: Task,
  mode: TaskSessionMode
): string {
  const fm = task.frontMatter;
  const assignees =
    fm.assignees.length > 0
      ? fm.assignees.join(", ")
      : "（未分配；可改任务 YAML assignees，并与 ROUTER.md 角色对齐）";
  const ts = nowUtcIso();
  return [
    "# OpenClaw 任务上下文包",
    "",
    "本次由 `/task` 聚焦命令触发。**`tasks/.task-session.json` 已写入当前 task_id 与 mode。**",
    "",
    "若宿主在命令响应中返回了 `host_actions` 项 `global-task-system.requestNewSession`，" +
      "OpenClaw **后端应自动新建 Agent 会话**（语义等价于用户执行 `/new`），" +
      "并在该新会话的**首条助理请求前**将下方 `context_files` 所列文件读入上下文。",
    "",
    "## 当前聚焦",
    `- **task_id**: \`${fm.task_id}\``,
    `- **title**: ${fm.title}`,
    `- **mode**: ${mode}`,
    `- **status**: ${fm.status}`,
    `- **priority**: ${fm.priority}`,
    `- **assignees**: ${assignees}`,
    `- **任务文件**: \`tasks/active/${fm.task_id}.md\``,
    "",
    "## 建议注入顺序（与 host_actions.context_files 一致）",
    "1. `tasks/.task-session.json`",
    "2. 本文件 `tasks/.openclaw-task-bootstrap.md`",
    "3. `tasks/active/<task_id>.md`",
    "4. `AGENTS.md`、`ROUTER.md`",
    "",
    "## Agent 职责与任务系统逻辑（摘要）",
    `- **协作对象**：\`tasks/active/${fm.task_id}.md\`（YAML + 正文）；对齐范围、角色、\`steps\`、待办与 \`status\`。`,
    "- **角色**：按 `ROUTER.md` 与任务 `assignees`（如 `agent:researcher`）分工。",
    "- **无 `/task save`**：变更直接写入任务 md；手改后列表陈旧则 `/task rebuild-index`。",
    "- **结束任务语境**：`/task quit`。",
    "",
    "## 命令速查",
    "`/task new` | `list` | `show` | `edit` | `quit` | `delete` | `rebuild-index`",
    "",
    "---",
    `*生成时间（UTC）: ${ts}*`,
  ].join("\n");
}
