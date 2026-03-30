import type { Priority } from "../types.js";
import { resolveWorkspaceRoot } from "../config.js";
import {
  GLOBAL_TASK_HOST_ACTION_SCHEMA,
  type TaskCommandResult,
  type TaskHostAction,
} from "../host-actions.js";
import {
  forkTaskFocusViaOpenclawAgent,
  hasAgentSendRouting,
  type AgentSendRouting,
} from "../openclaw-agent-send.js";
import { IndexManager } from "../storage/index-manager.js";
import {
  clearTaskSession,
  readTaskSession,
  setTaskSession,
  writeOpenclawTaskBootstrapFile,
} from "../storage/task-session.js";
import { Task } from "../storage/task.js";
import { newTaskId } from "../utils/uuid.js";
import { parseFlags, tokenizeCommandLine } from "./parse-args.js";

export type { TaskCommandResult } from "../host-actions.js";
export type { AgentSendRouting } from "../openclaw-agent-send.js";

export interface CommandContext {
  workspaceRoot?: string;
  /** 创建任务时的 creator 标识 */
  creator?: string;
  /**
   * 供 `openclaw agent` 路由（--session-id | --to | --agent 三选一）。
   * 通常由宿主注入，或由插件配置默认项。
   */
  agentSend?: AgentSendRouting;
  /** 为 false 时不调用 openclaw agent（仍写盘并返回 host_actions） */
  autoAgentSend?: boolean;
  openclawBin?: string;
  agentTimeoutMs?: number;
}

function ok(text: string, host_actions?: TaskHostAction[]): TaskCommandResult {
  return host_actions?.length ? { text, host_actions } : { text };
}

function requestNewSessionAction(task: Task, mode: "view" | "edit"): TaskHostAction {
  const tid = task.frontMatter.task_id;
  return {
    type: "global-task-system.requestNewSession",
    schema: GLOBAL_TASK_HOST_ACTION_SCHEMA,
    task_id: tid,
    mode,
    context_files: [
      "tasks/.task-session.json",
      "tasks/.openclaw-task-bootstrap.md",
      `tasks/active/${tid}.md`,
      "AGENTS.md",
      "ROUTER.md",
    ],
    summary: `${mode} 聚焦: ${tid} — ${task.frontMatter.title}`,
  };
}

async function focusTaskAndRequestHostNewSession(
  ctx: CommandContext,
  root: string,
  task: Task,
  mode: "view" | "edit",
  text: string,
  opts?: { appendFocusedAtLine?: boolean }
): Promise<TaskCommandResult> {
  const focus = await setTaskSession(root, {
    task_id: task.frontMatter.task_id,
    mode,
  });
  await writeOpenclawTaskBootstrapFile(root, task, mode);

  let fullText = text;
  if (opts?.appendFocusedAtLine) {
    fullText += `\n- focused_at: ${focus.focused_at}`;
  }

  const skipFork =
    process.env.GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND === "1" ||
    ctx.autoAgentSend === false ||
    !hasAgentSendRouting(ctx.agentSend);

  if (skipFork) {
    return ok(fullText, [requestNewSessionAction(task, mode)]);
  }

  const fork = await forkTaskFocusViaOpenclawAgent({
    workspaceRoot: root,
    taskId: task.frontMatter.task_id,
    routing: ctx.agentSend!,
    bin: ctx.openclawBin,
    timeoutMs: ctx.agentTimeoutMs,
  });

  if (fork.ok) {
    return ok(
      fullText +
        "\n\n已调用 `openclaw agent`：已发送独立消息 `/new`，并已发送第二条消息以加载任务上下文（参见 https://docs.openclaw.ai/tools/agent-send ）。",
      undefined
    );
  }

  return ok(
    fullText +
      `\n\n自动 fork 未成功：${fork.message}\n可手动执行 openclaw agent，或依赖下方 host_actions。`,
    [requestNewSessionAction(task, mode)]
  );
}

function formatListRow(e: {
  task_id: string;
  title: string;
  status: string;
  priority: string;
  deadline: string | null;
  updated_at: string;
}): string {
  const dl = e.deadline ?? "-";
  return `${e.task_id} | ${e.status} | ${e.priority} | 截止:${dl} | ${e.title}`;
}

function parseDeadline(raw: string | undefined): string | null {
  if (raw === undefined || raw === "") return null;
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function normalizePriority(raw: string | undefined): Priority | undefined {
  if (!raw) return undefined;
  const p = raw.toLowerCase();
  if (p === "low" || p === "medium" || p === "high" || p === "urgent") return p;
  return undefined;
}

export async function executeTaskCommand(
  rawInput: string,
  ctx: CommandContext = {}
): Promise<TaskCommandResult> {
  const trimmed = rawInput.trim();
  const withoutPrefix = trimmed.replace(/^\/task(?:\s+|$)/i, "");
  const tokens = tokenizeCommandLine(withoutPrefix);
  if (tokens.length === 0) {
    return ok(helpText());
  }
  const { positional, flags } = parseFlags(tokens);
  const sub = positional[0]?.toLowerCase();
  if (!sub || sub === "help" || sub === "-h" || sub === "--help") {
    return ok(helpText());
  }

  const root = resolveWorkspaceRoot(ctx.workspaceRoot);
  const im = new IndexManager(root);

  if (sub === "new") {
    const title = positional.slice(1).join(" ").trim();
    if (!title) {
      return ok(
        "用法：/task new <标题> [--desc=...] [--deadline=ISO或自然日期] [--priority=low|medium|high|urgent] [--assign=agent:a,user:b 多个用逗号] [--visibility=private|public]"
      );
    }
    const desc = typeof flags.desc === "string" ? flags.desc : "";
    const deadline = parseDeadline(
      typeof flags.deadline === "string" ? flags.deadline : undefined
    );
    const priority = normalizePriority(
      typeof flags.priority === "string" ? flags.priority : undefined
    );
    const visibility =
      flags.visibility === "public"
        ? "public"
        : flags.visibility === "private"
          ? "private"
          : undefined;
    let assignees: string[] | undefined;
    if (typeof flags.assign === "string" && flags.assign.length > 0) {
      assignees = flags.assign.split(",").map((s) => s.trim()).filter(Boolean);
    }
    const taskId = newTaskId();
    const task = Task.createNew({
      taskId,
      title,
      description: desc,
      creator: ctx.creator,
      visibility,
      priority,
      deadline,
      assignees,
    });
    await im.saveTask(task);
    return focusTaskAndRequestHostNewSession(
      ctx,
      root,
      task,
      "edit",
      [
        `已创建任务`,
        `- ID: ${taskId}`,
        `- 标题: ${title}`,
        `- 状态: pending`,
        `- 文件: tasks/active/${taskId}.md`,
        "",
        "已写入 tasks/.task-session.json（edit）与 tasks/.openclaw-task-bootstrap.md。",
        "若已配置 agent 路由，将尝试自动执行 openclaw agent（/new + 上下文）；否则返回 host_actions 供宿主处理。",
        "结束任务语境：/task quit",
      ].join("\n")
    );
  }

  if (sub === "list") {
    const index = await im.loadActiveIndex();
    let rows = [...index.tasks];
    if (typeof flags.status === "string") {
      rows = rows.filter((t) => t.status === flags.status);
    }
    if (typeof flags.priority === "string") {
      rows = rows.filter((t) => t.priority === flags.priority);
    }
    if (typeof flags.assignee === "string") {
      const a = flags.assignee;
      rows = rows.filter((t) => t.assignees.some((x) => x.includes(a)));
    }
    if (rows.length === 0) return ok("（无匹配任务）");
    const header = `共 ${rows.length} 条（task_count=${index.task_count}）\n`;
    return ok(header + rows.map((e) => formatListRow(e)).join("\n"));
  }

  if (sub === "show") {
    let id = positional[1]?.trim();
    if (!id) {
      const sess = await readTaskSession(root);
      if (!sess) {
        return ok(
          "用法：/task show <任务ID|前缀>，或在任务会话内省略 ID 查看当前任务"
        );
      }
      id = sess.task_id;
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const fullId = resolved.id;
    const task = await im.readTask(fullId);
    if (!task) return ok(`未找到任务文件：${fullId}`);
    const fm = task.frontMatter;
    const yamlPreview = [
      `task_id: ${fm.task_id}`,
      `title: ${fm.title}`,
      `status: ${fm.status}`,
      `priority: ${fm.priority}`,
      `deadline: ${fm.deadline ?? "null"}`,
      `assignees: ${JSON.stringify(fm.assignees)}`,
      `revision: ${fm.revision}`,
      `updated_at: ${fm.updated_at}`,
    ].join("\n");
    const full = flags.full === true;
    const body = full ? task.body.trim() : task.body.trim().slice(0, 800);
    const more =
      !full && task.body.length > 800
        ? "\n\n…（省略正文，使用 --full 查看全部）"
        : "";
    const detail =
      `## 任务详情\n\`\`\`yaml\n${yamlPreview}\n\`\`\`\n\n## 正文\n${body}${more}\n\n` +
      "---\n" +
      "已更新焦点（view）；将尝试 openclaw agent 新建会话并加载上下文，或返回 host_actions。\n" +
      "结束：/task quit";
    return focusTaskAndRequestHostNewSession(ctx, root, task, "view", detail);
  }

  if (sub === "edit") {
    let id = positional[1]?.trim();
    if (!id) {
      const sess = await readTaskSession(root);
      if (!sess) {
        return ok(
          "用法：/task edit <任务ID|前缀>，或在任务会话内使用 /task edit 进入可写语境"
        );
      }
      id = sess.task_id;
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const fullId = resolved.id;
    const task = await im.readTask(fullId);
    if (!task) return ok(`未找到任务文件：${fullId}`);
    return focusTaskAndRequestHostNewSession(
      ctx,
      root,
      task,
      "edit",
      [
        `已更新任务焦点（edit）`,
        `- task_id: ${fullId}`,
        `- title: ${task.frontMatter.title}`,
        "",
        "已写入 tasks/.openclaw-task-bootstrap.md；将尝试 openclaw agent 或返回 host_actions。",
        "变更直接写入 tasks/active/" + fullId + ".md；结束：/task quit",
      ].join("\n"),
      { appendFocusedAtLine: true }
    );
  }

  if (sub === "quit") {
    const sess = await readTaskSession(root);
    if (!sess) return ok("当前无活动任务会话（无需 quit）");
    await clearTaskSession(root);
    return ok(`已结束任务会话（曾聚焦 ${sess.task_id}，模式 ${sess.mode}）`);
  }

  if (sub === "delete") {
    const id = positional[1]?.trim();
    if (!id) return ok("用法：/task delete <任务ID> [--force]");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const fullId = resolved.id;
    const force = flags.force === true;
    const r = await im.deleteTask(fullId, { force });
    if (r.ok) {
      const sess = await readTaskSession(root);
      if (sess?.task_id === fullId) await clearTaskSession(root);
    }
    return ok(r.message);
  }

  if (sub === "rebuild-index") {
    const dryRun = flags["dry-run"] === true;
    const fast = flags.fast === true;
    const scope =
      typeof flags.scope === "string" ? flags.scope : "active";
    const r = await im.rebuildIndex({
      dryRun,
      fast,
      scope: scope as "active" | "archive" | "all",
    });
    return ok(r.message);
  }

  return ok(`未知子命令：${sub}\n${helpText()}`);
}

async function resolveTaskId(
  im: IndexManager,
  idOrPrefix: string
): Promise<{ id: string } | { error: string }> {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrPrefix)) {
    const t = await im.readTask(idOrPrefix);
    return t ? { id: idOrPrefix } : { error: `未找到任务：${idOrPrefix}` };
  }
  const index = await im.loadActiveIndex();
  const matches = index.tasks.filter((t) => t.task_id.startsWith(idOrPrefix));
  if (matches.length === 1) return { id: matches[0]!.task_id };
  if (matches.length === 0) return { error: `未找到任务：${idOrPrefix}` };
  return {
    error:
      `ID 前缀不唯一，请使用完整 UUID：\n${matches.map((m) => m.task_id).join("\n")}`,
  };
}

function helpText(): string {
  return `全局任务系统 V0.1
/task new | show | edit → 写 .task-session.json + bootstrap；有路由时自动 openclaw agent（/new + 上下文），否则 host_actions
/task list [--status=] [--priority=] [--assignee=]
/task show [<任务ID|前缀>] [--full]
/task edit [<任务ID|前缀>]
/task quit | /task delete | /task rebuild-index
配置：插件 agentSend（--to|--agent|--sessionId 之一）；环境 OPENCLAW_BIN、GLOBAL_TASK_AGENT_TIMEOUT_MS、GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND=1
宿主契约：global-task-system.requestNewSession（schema ${GLOBAL_TASK_HOST_ACTION_SCHEMA}）`;
}
