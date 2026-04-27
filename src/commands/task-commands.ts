import type {
  Priority,
  TaskFrontMatter,
  TaskStatus,
  TaskStep,
  OpenClawToolContext,
} from "../types.js";
import { collectIndexAlerts, formatAlertsMarkdown } from "../modules/alerts.js";
import {
  allStepsDone,
  anyStepDoing,
  computeDependencyBlock,
  listRunnableSteps,
} from "../modules/route-scheduler.js";
import { nextStatusForOp } from "../modules/status-tracker.js";
import {
  applyTaskMetadataPatch,
  parseCommaList,
} from "../modules/task-crud.js";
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
  appendTaskLogLine,
  readTaskLogTail,
} from "../storage/task-log.js";
import {
  clearTaskSession,
  readTaskSession,
  setTaskSession,
  writeOpenclawTaskBootstrapFile,
} from "../storage/task-session.js";
import { Task } from "../storage/task.js";
import { nowUtcIso } from "../utils/time.js";
import { newTaskId } from "../utils/uuid.js";
import { parseFlags, tokenizeCommandLine } from "./parse-args.js";
import { resolveTaskId } from "./resolve-task-id.js";
import {
  uploadTaskAttachment,
  listTaskAttachments,
  downloadTaskAttachment,
  deleteTaskAttachment,
} from '../storage/task-attachment.js';
import { ReadmeSync } from '../modules/readme-sync.js';
import { TodoSync } from '../modules/todo-sync.js';
import { scanAbnormalTasks, autoRecoverTask } from "../modules/recovery.js";
import { createFullBackup, restoreFromBackup } from "../modules/backup.js";
import { checkTaskPermission, type PermissionAction } from "../modules/permissions.js";
import { computeTaskStats, formatStatsMarkdown } from "../modules/stats.js";
import { searchTasks, formatSearchResults } from "../modules/search.js";
import { createTaskSnapshot, listTaskSnapshots } from "../modules/snapshot.js";
import { cleanArchivedTasks } from "../modules/cleanup.js";
import { generateTaskBoard, type BoardGroupBy } from "../modules/task-board.js";
import { generateTaskReport, type ReportPeriod, type ReportFormat } from "../modules/task-report.js";
import {
  emitTaskCreated,
  emitTaskStatusChanged,
  emitTaskCompleted,
  emitTaskFailed,
  emitTaskApproved,
  emitStepUpdated,
  emitLogAdded,
  emitTaskDeleted,
  emitTaskArchived,
} from "../modules/events.js";
import { getWebhookManager } from "../modules/webhook.js";
import { getNotifierDispatcher } from "../modules/notifiers/index.js";
import { LockWatchdog } from "../modules/lock-watchdog.js";
import fs from "node:fs/promises";
import path from "node:path";

export type { TaskCommandResult } from "../host-actions.js";
export type { AgentSendRouting } from "../openclaw-agent-send.js";

export interface CommandContext {
  workspaceRoot?: string;
  /** 创建任务时的 creator 标识 */
  creator?: string;
  /**
   * 供 `openclaw agent` 路由(--session-id | --to | --agent 三选一)。
   * 通常由宿主注入,或由插件配置默认项。
   */
  agentSend?: AgentSendRouting;
  /** 为 false 时不调用 openclaw agent(仍写盘并返回 host_actions) */
  autoAgentSend?: boolean;
  openclawBin?: string;
  agentTimeoutMs?: number;
  /** OpenClaw 工具调用上下文 */
  context?: OpenClawToolContext;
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
    summary: `${mode} 聚焦: ${tid} - ${task.frontMatter.title}`,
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
  const loc = await new IndexManager(root).locateTaskFile(
    task.frontMatter.task_id
  );
  if (loc === "archived") {
    return ok(
      text +
        "\n\n(任务已归档,context_files 仍指向 active 路径时请手动打开 archived 文件。)"
    );
  }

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

  if (!ctx.context) {
    return ok(
      fullText +
        `

自动 fork 未成功:缺少 OpenClaw 工具调用上下文,无法调用 sessions_send 工具。`,
      [requestNewSessionAction(task, mode)]
    );
  }

  const fork = await forkTaskFocusViaOpenclawAgent({
    workspaceRoot: root,
    taskId: task.frontMatter.task_id,
    routing: ctx.agentSend!,
    bin: ctx.openclawBin,
    timeoutMs: ctx.agentTimeoutMs,
    context: ctx.context,
  });

  if (fork.ok) {
    return ok(
      fullText +
        "\n\n已调用 `openclaw agent`:已发送独立消息 `/new`,并已发送第二条消息以加载任务上下文(参见 https://docs.openclaw.ai/tools/agent-send )。",
      undefined
    );
  }

  return ok(
    fullText +
      `\n\n自动 fork 未成功:${fork.message}\n可手动执行 openclaw agent,或依赖下方 host_actions。`,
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
  blocked?: boolean;
}): string {
  const dl = e.deadline ?? "-";
  const blk = e.blocked ? " [阻塞]" : "";
  return `${e.task_id} | ${e.status} | ${e.priority} | 截止:${dl} | ${e.title}${blk}`;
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

function formatStepsProgressMarkdown(steps: TaskStep[]): string {
  if (steps.length === 0) {
    return (
      "## 步骤进度\n" +
      "(暂无步骤;可在任务 YAML `steps` 中维护,或由编排流程写入。)\n"
    );
  }
  const rows = steps.map((s) => {
    const who = s.assignee ?? "-";
    const when =
      s.status === "done" && s.completed_at
        ? ` 完成于 ${s.completed_at}`
        : s.status === "failed" && s.error_at
          ? ` 失败于 ${s.error_at}`
          : "";
    const err =
      s.status === "failed" && s.error_message
        ? ` \`${s.error_message.replace(/`/g, "'")}\``
        : "";
    return `- \`${s.id}\` **${s.title}** - \`${s.status}\` - 负责人:${who}${when}${err}`;
  });
  return "## 步骤进度\n\n" + rows.join("\n") + "\n";
}

function parseLogTailFlag(
  raw: string | boolean | undefined,
  defaultVal: number
): number {
  if (raw === undefined || raw === true) return defaultVal;
  if (typeof raw === "string") {
    const n = Number.parseInt(raw, 10);
    if (!Number.isNaN(n) && n > 0) return Math.min(n, 500);
  }
  return defaultVal;
}

function parseStepStatus(
  raw: string | undefined
): TaskStep["status"] | undefined {
  if (!raw) return undefined;
  const s = raw.toLowerCase();
  if (s === "pending" || s === "doing" || s === "done" || s === "failed") return s;
  return undefined;
}

async function buildStatusMap(im: IndexManager): Promise<Map<string, TaskStatus>> {
  const [a, ar] = await Promise.all([im.loadActiveIndex(), im.loadArchiveIndex()]);
  const m = new Map<string, TaskStatus>();
  for (const e of a.tasks) m.set(e.task_id, e.status);
  for (const e of ar.tasks) m.set(e.task_id, e.status);
  return m;
}

function applyStepChange(
  task: Task,
  stepId: string,
  patch: {
    status?: TaskStep["status"];
    assignee?: string | null;
    error_message?: string | null;
    error_code?: string | null;
  }
): { task: Task } | { error: string } {
  const fm = task.frontMatter;
  let idx = fm.steps.findIndex((s) => s.id === stepId);
  // 步骤不存在时自动创建新步骤
  if (idx < 0) {
    const newStep: TaskStep = {
      id: stepId,
      title: stepId,
      status: patch.status || "pending",
      depends_on: [],
      mutex_group: null,
      assignee: patch.assignee || null,
      completed_at: null,
      error_at: null,
      error_code: null,
      error_message: null,
    };
    fm.steps.push(newStep);
    idx = fm.steps.length - 1;
  }

  const cur = fm.steps[idx]!;
  const nextStep: TaskStep = { ...cur };

  if (patch.status !== undefined) {
    if (patch.status === "doing") {
      const stepById = new Map(fm.steps.map((s) => [s.id, s]));
      for (const depId of nextStep.depends_on) {
        const dep = stepById.get(depId);
        if (!dep || dep.status !== "done") {
          return {
            error: `步骤 ${stepId} 的依赖「${depId}」未完成,不能置为 doing`,
          };
        }
      }
      const g = nextStep.mutex_group;
      if (g) {
        const conflict = fm.steps.some(
          (s) =>
            s.id !== stepId && s.mutex_group === g && s.status === "doing"
        );
        if (conflict) {
          return {
            error: `互斥组「${g}」内已有步骤为 doing,无法并行开始本步骤`,
          };
        }
      }
    }
    nextStep.status = patch.status;
    if (patch.status === "done") {
      nextStep.completed_at = nowUtcIso();
      nextStep.error_at = null;
      nextStep.error_code = null;
      nextStep.error_message = null;
    }
    if (patch.status === "failed") {
      nextStep.error_at = nowUtcIso();
      if (patch.error_message) nextStep.error_message = patch.error_message;
      if (patch.error_code) nextStep.error_code = patch.error_code;
      nextStep.completed_at = null;
    }
    if (patch.status === "pending" || patch.status === "doing") {
      nextStep.completed_at = null;
    }
  }

  if (patch.assignee !== undefined) {
    nextStep.assignee = patch.assignee;
  }
  if (patch.error_message !== undefined && nextStep.status === "failed") {
    nextStep.error_message = patch.error_message;
  }
  if (patch.error_code !== undefined && nextStep.status === "failed") {
    nextStep.error_code = patch.error_code;
  }

  const newSteps = [...fm.steps];
  newSteps[idx] = nextStep;

  let nextStatus = fm.status;
  if (nextStep.status === "failed") {
    nextStatus = "failed";
  } else if (allStepsDone({ ...fm, steps: newSteps })) {
    nextStatus = "completed";
  } else if (anyStepDoing({ ...fm, steps: newSteps })) {
    if (nextStatus === "pending" || nextStatus === "paused") {
      nextStatus = "in_progress";
    }
  }

  const partial: Partial<TaskFrontMatter> = { steps: newSteps, status: nextStatus };
  if (nextStatus === "failed" && patch.error_message) {
    partial.last_error = patch.error_message;
  }
  if (nextStatus === "completed" || nextStatus === "in_progress") {
    if (fm.last_error && nextStatus === "completed") {
      partial.last_error = null;
    }
  }

  return { task: task.bumpRevision(partial) };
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
        "用法:/task new <标题> [--desc=...] [--deadline=ISO或自然日期] [--priority=low|medium|high|urgent] [--assign=agent:a,user:b 多个用逗号] [--visibility=private|public]"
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
    emitTaskCreated(task.frontMatter);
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
        "已写入 tasks/.task-session.json(edit)与 tasks/.openclaw-task-bootstrap.md。",
        "若已配置 agent 路由,将尝试自动执行 openclaw agent(/new + 上下文);否则返回 host_actions 供宿主处理。",
        "结束任务语境:/task quit",
      ].join("\n")
    );
  }

  if (sub === "list") {
    const useArchive = flags.archive === true;
    const index = useArchive
      ? await im.loadArchiveIndex()
      : await im.loadActiveIndex();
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
    // 权限过滤:仅展示用户有权限查看的任务
    rows = rows.filter(t => {
      const perm = checkTaskPermission(t, ctx.creator, "view");
      return perm.allowed;
    });
    if (rows.length === 0) {
      return ok(useArchive ? "（归档索引中无匹配任务）" : "（无匹配任务）");
    }
    const label = useArchive ? "归档" : "活跃";
    const header = `【${label}】共 ${rows.length} 条(task_count=${index.task_count})\n`;
    return ok(header + rows.map((e) => formatListRow(e)).join("\n"));
  }

  if (sub === "show") {
    let id = positional[1]?.trim();
    if (!id) {
      const sess = await readTaskSession(root);
      if (!sess) {
        return ok(
          "用法:/task show <任务ID|前缀>,或在任务会话内省略 ID 查看当前任务"
        );
      }
      id = sess.task_id;
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const fullId = resolved.id;
    const task = await im.readTask(fullId);
    if (!task) return ok(`未找到任务文件:${fullId}`);
    // 权限检查
    const perm = checkTaskPermission(task.frontMatter, ctx.creator, "view");
    if (!perm.allowed) {
      return ok(`权限不足:${perm.reason}`);
    }
    const fm = task.frontMatter;
    const yamlPreview = [
      `task_id: ${fm.task_id}`,
      `title: ${fm.title}`,
      `status: ${fm.status}`,
      `priority: ${fm.priority}`,
      `deadline: ${fm.deadline ?? "null"}`,
      `assignees: ${JSON.stringify(fm.assignees)}`,
      `dependencies: ${JSON.stringify(fm.dependencies)}`,
      `revision: ${fm.revision}`,
      `updated_at: ${fm.updated_at}`,
    ].join("\n");
    const full = flags.full === true;
    const body = full ? task.body.trim() : task.body.trim().slice(0, 800);
    const more =
      !full && task.body.length > 800
        ? "\n\n...(省略正文,使用 --full 查看全部)"
        : "";
    const stepsMd = formatStepsProgressMarkdown(fm.steps);
    const detail =
      `## 任务详情\n\`\`\`yaml\n${yamlPreview}\n\`\`\`\n\n${stepsMd}\n## 正文\n${body}${more}\n\n` +
      "---\n" +
      "已更新焦点(view);将尝试 openclaw agent 新建会话并加载上下文,或返回 host_actions。\n" +
      "执行日志(按 Agent):`/task logs <任务ID> [--sender=agent:x]`。\n" +
      "结束:/task quit";
    const loc = await im.locateTaskFile(fullId);
    if (loc === "archived") {
      return ok(detail + "\n\n(已归档:tasks/archived/" + fullId + ".md)");
    }
    return focusTaskAndRequestHostNewSession(ctx, root, task, "view", detail);
  }

  if (sub === "edit") {
    let id = positional[1]?.trim();
    if (!id) {
      const sess = await readTaskSession(root);
      if (!sess) {
        return ok(
          "用法:/task edit <任务ID|前缀>,或在任务会话内使用 /task edit 进入可写语境"
        );
      }
      id = sess.task_id;
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const fullId = resolved.id;
    const task = await im.readTask(fullId);
    if (!task) return ok(`未找到任务文件:${fullId}`);
    // 权限检查
    const perm = checkTaskPermission(task.frontMatter, ctx.creator, "edit");
    if (!perm.allowed) {
      return ok(`权限不足:${perm.reason}`);
    }
    const loc = await im.locateTaskFile(fullId);
    if (loc === "archived") {
      return ok(
        [
          `任务已归档,建议仅查看:tasks/archived/${fullId}.md`,
          `task_id: ${fullId}`,
          `title: ${task.frontMatter.title}`,
        ].join("\n")
      );
    }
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
        "已写入 tasks/.openclaw-task-bootstrap.md;将尝试 openclaw agent 或返回 host_actions。",
        "变更直接写入 tasks/active/" + fullId + ".md;结束:/task quit",
      ].join("\n"),
      { appendFocusedAtLine: true }
    );
  }

  if (sub === "quit") {
    const sess = await readTaskSession(root);
    if (!sess) return ok("当前无活动任务会话(无需 quit)");
    await clearTaskSession(root);
    return ok(`已结束任务会话(曾聚焦 ${sess.task_id},模式 ${sess.mode})`);
  }

  if (sub === "delete") {
    const id = positional[1]?.trim();
    if (!id) return ok("用法:/task delete <任务ID> [--force]");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const fullId = resolved.id;
    const force = flags.force === true;
    const taskBeforeDelete = await im.readTask(fullId);
    const r = await im.deleteTask(fullId, { force });
    if (r.ok) {
      const sess = await readTaskSession(root);
      if (sess?.task_id === fullId) await clearTaskSession(root);
      if (taskBeforeDelete) {
        emitTaskDeleted(fullId, ctx.creator ?? "system", taskBeforeDelete.frontMatter.title);
      }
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

  if (sub === "pause") {
    const id = positional[1]?.trim();
    if (!id) return ok("用法:/task pause <任务ID|前缀>");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    let nextTask = task;
    // pending状态的任务直接转为paused
    if (task.frontMatter.status === "pending") {
      nextTask = task.bumpRevision({ status: "paused" });
    } else {
      const trans = nextStatusForOp(task.frontMatter.status, "pause");
      if (!trans.ok) return ok(trans.message);
      nextTask = task.bumpRevision({ status: trans.next });
    }
    await im.saveTask(nextTask);
    return ok(`已暂停任务 ${resolved.id}(${nextTask.frontMatter.status})`);
  }

  if (sub === "resume") {
    const id = positional[1]?.trim();
    if (!id) return ok("用法:/task resume <任务ID|前缀>");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    const trans = nextStatusForOp(task.frontMatter.status, "resume");
    if (!trans.ok) return ok(trans.message);
    const next = task.bumpRevision({ status: trans.next });
    await im.saveTask(next);
    return ok(`已恢复任务 ${resolved.id}(${trans.next})`);
  }

  if (sub === "cancel") {
    const id = positional[1]?.trim();
    if (!id) return ok("用法:/task cancel <任务ID|前缀> [--reason=]");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    const trans = nextStatusForOp(task.frontMatter.status, "cancel");
    if (!trans.ok) return ok(trans.message);
    const reason =
      typeof flags.reason === "string" ? flags.reason.trim() : "";
    const next = task.bumpRevision({
      status: trans.next,
      last_error: reason ? `canceled: ${reason}` : task.frontMatter.last_error,
    });
    await im.saveTask(next);
    return ok(`已取消任务 ${resolved.id}` + (reason ? `(原因:${reason})` : ""));
  }

  if (sub === "retry") {
    const id = positional[1]?.trim();
    if (!id) return ok("用法:/task retry <任务ID|前缀> [stepId]");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    const trans = nextStatusForOp(task.frontMatter.status, "retry");
    if (!trans.ok) return ok(trans.message);
    const stepId = positional[2]?.trim();
    let steps = task.frontMatter.steps;
    if (stepId) {
      const has = steps.some((s) => s.id === stepId);
      if (!has) return ok(`未找到步骤:${stepId}`);
      steps = steps.map((s) =>
        s.id === stepId && s.status === "failed"
          ? {
              ...s,
              status: "pending" as const,
              error_at: null,
              error_code: null,
              error_message: null,
              completed_at: null,
            }
          : s
      );
    } else {
      steps = steps.map((s) =>
        s.status === "failed"
          ? {
              ...s,
              status: "pending" as const,
              error_at: null,
              error_code: null,
              error_message: null,
              completed_at: null,
            }
          : s
      );
    }
    const next = task.bumpRevision({
      status: trans.next,
      steps,
      last_error: null,
    });
    await im.saveTask(next);
    emitTaskStatusChanged(resolved.id, task.frontMatter.status, trans.next, ctx.creator ?? "system");
    return ok(`已重试:任务 ${resolved.id} → in_progress`);
  }

  if (sub === "approve") {
    const id = positional[1]?.trim();
    if (!id) return ok("用法:/task approve <任务ID|前缀> [--by=验收人]");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    // 仅 completed 状态的任务可验收
    if (task.frontMatter.status !== "completed") {
      return ok(`仅 completed 状态的任务可验收,当前状态为 ${task.frontMatter.status}`);
    }
    const by = typeof flags.by === "string" ? flags.by : ctx.creator;
    const next = task.bumpRevision({
      acceptance_status: "accepted",
      accepted_by: by ?? "user:default",
      accepted_at: nowUtcIso(),
    });
    await im.saveTask(next);
    emitTaskApproved(resolved.id, by ?? "user:default", "accepted");
    return ok(`✅ 任务 ${resolved.id} 已验收通过(验收人:${by ?? "user:default"})`);
  }

  if (sub === "archive") {
    const id = positional[1]?.trim();
    if (!id) return ok("用法:/task archive <任务ID|前缀>");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    // 仅completed/canceled状态的任务允许归档
    if (task.frontMatter.status !== "completed" && task.frontMatter.status !== "canceled") {
      return ok(`仅 completed 或 canceled 状态的任务可归档,当前状态为 ${task.frontMatter.status}`);
    }
    const r = await im.archiveTask(resolved.id);
    if (r.ok) emitTaskArchived(resolved.id, "archived", ctx.creator ?? "system");
    return ok(r.message);
  }

  if (sub === "unarchive") {
    const id = positional[1]?.trim();
    if (!id) return ok("用法:/task unarchive <任务ID|前缀>");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    const loc = await im.locateTaskFile(resolved.id);
    if (loc !== "archived") {
      return ok(`任务不在归档区，当前位置：${loc ?? "未知"}`);
    }
    const r = await im.unarchiveTask(resolved.id);
    if (r.ok) emitTaskArchived(resolved.id, "unarchived", ctx.creator ?? "system");
    return ok(r.message);
  }

  if (sub === "update") {
    const id = positional[1]?.trim();
    if (!id) {
      return ok(
        "用法:/task update <任务ID|前缀> [--title=] [--desc=] [--priority=] [--deadline=] [--tags=a,b] [--assign=] [--depends=id1,id2] [--visibility=] [--revision=N]"
      );
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    const loc = await im.locateTaskFile(resolved.id);
    if (loc === "archived") {
      return ok("已归档任务不可直接修改,请先使用 /task unarchive 恢复后再操作");
    }
    if (typeof flags.revision === "string" && flags.revision.length > 0) {
      const exp = Number(flags.revision);
      if (!Number.isInteger(exp) || exp < 1) {
        return ok("--revision 须为正整数");
      }
      if (task.frontMatter.revision !== exp) {
        return ok(
          `revision 冲突:期望 ${exp},磁盘为 ${task.frontMatter.revision},请重新读取后再改`
        );
      }
    }
    const patch: Parameters<typeof applyTaskMetadataPatch>[1] = {};
    if (typeof flags.title === "string") patch.title = flags.title;
    if (typeof flags.desc === "string") patch.description = flags.desc;
    const pr = normalizePriority(
      typeof flags.priority === "string" ? flags.priority : undefined
    );
    if (pr) patch.priority = pr;
    if (typeof flags.deadline === "string") {
      patch.deadline = parseDeadline(flags.deadline);
    }
    const tags = parseCommaList(
      typeof flags.tags === "string" ? flags.tags : undefined
    );
    if (tags) patch.tags = tags;
    const assignees = parseCommaList(
      typeof flags.assign === "string" ? flags.assign : undefined
    );
    if (assignees) patch.assignees = assignees;
    const depends = parseCommaList(
      typeof flags.depends === "string" ? flags.depends : undefined
    );
    if (depends) patch.dependencies = depends;
    if (flags.visibility === "public" || flags.visibility === "private") {
      patch.visibility = flags.visibility;
    }
    if (Object.keys(patch).length === 0) {
      return ok("未提供任何可更新字段(如 --title=)");
    }
    const next = applyTaskMetadataPatch(task, patch);
    await im.saveTask(next);
    return ok(
      `已更新任务 ${resolved.id},revision=${next.frontMatter.revision}`
    );
  }

  if (sub === "step") {
    const id = positional[1]?.trim();
    const stepId = positional[2]?.trim();
    if (!id || !stepId) {
      return ok(
        "用法:/task step <任务ID|前缀> <stepId> [--status=pending|doing|done|failed] [--assignee=] [--error_message=] [--error_code=]"
      );
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    const loc = await im.locateTaskFile(resolved.id);
    if (loc === "archived") return ok("已归档任务不可改步骤");
    const st = parseStepStatus(
      typeof flags.status === "string" ? flags.status : undefined
    );
    const assigneeRaw = flags.assignee;
    const assignee =
      assigneeRaw === "" || assigneeRaw === null
        ? null
        : typeof assigneeRaw === "string"
          ? assigneeRaw
          : undefined;
    const errMsg =
      typeof flags.error_message === "string" ? flags.error_message : undefined;
    const errCode =
      typeof flags.error_code === "string" ? flags.error_code : undefined;
    const r = applyStepChange(task, stepId, {
      status: st,
      assignee,
      error_message: errMsg ?? null,
      error_code: errCode ?? null,
    });
    if ("error" in r) return ok(r.error);
    const oldStatus = task.frontMatter.status;
    const oldStepStatus = task.frontMatter.steps.find((s) => s.id === stepId)?.status;
    await im.saveTask(r.task);
    if (st && oldStepStatus && oldStepStatus !== st) {
      emitStepUpdated(resolved.id, stepId, oldStepStatus, st, ctx.creator ?? "system");
    }
    if (r.task.frontMatter.status === "completed" && oldStatus !== "completed") {
      const stepsDone = r.task.frontMatter.steps.filter((s) => s.status === "done").length;
      emitTaskCompleted(resolved.id, ctx.creator ?? "system", stepsDone, r.task.frontMatter.steps.length);
    }
    if (r.task.frontMatter.status === "failed" && oldStatus !== "failed") {
      emitTaskFailed(resolved.id, r.task.frontMatter.last_error, stepId);
    }
    return ok(
      `已更新步骤 ${stepId},任务状态=${r.task.frontMatter.status},revision=${r.task.frontMatter.revision}`
    );
  }

  if (sub === "log" || sub === "log-append") {
    const id = positional[1]?.trim();
    const message = positional.slice(2).join(" ").trim();
    if (!id || !message) {
      return ok(
        "用法:/task log <任务ID|前缀> <一行日志内容> [--sender=agent:x]"
      );
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    const sender =
      typeof flags.sender === "string" ? flags.sender : ctx.creator;
    const { logPath } = await appendTaskLogLine({
      workspaceRoot: root,
      taskId: resolved.id,
      message,
      sender,
    });
    emitLogAdded(resolved.id, sender ?? ctx.creator ?? "system", message);
    const rel = logPath.startsWith(root) ? logPath.slice(root.length + 1) : logPath;
    return ok(`已追加日志:${rel}(未 bump revision)`);
  }

  if (sub === "logs") {
    const id = positional[1]?.trim();
    if (!id) {
      return ok(
        "用法:/task logs <任务ID|前缀> [--tail=40] [--date=YYYY-MM-DD] [--sender=agent:x]"
      );
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const tail = parseLogTailFlag(flags.tail, 40);
    const date =
      typeof flags.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(flags.date)
        ? flags.date
        : undefined;
    if (typeof flags.date === "string" && !date) {
      return ok("--date 须为 YYYY-MM-DD");
    }
    const senderF =
      typeof flags.sender === "string" && flags.sender.length > 0
        ? flags.sender
        : undefined;
    const r = await readTaskLogTail({
      workspaceRoot: root,
      taskId: resolved.id,
      date,
      tailLines: tail,
      senderFilter: senderF,
    });
    const head =
      `## 任务日志 \`${resolved.id}\`` +
      (date ? ` · ${date}` : "") +
      (senderF ? ` · sender≈${senderF}` : "") +
      ` · 至多 ${tail} 条\n\n`;
    if (r.emptyReason) {
      return ok(head + r.emptyReason);
    }
    if (r.entries.length === 0) {
      return ok(head + "(暂无匹配日志条目)");
    }
    return ok(head + "```text\n" + r.text + "\n```");
  }

  if (sub === "alerts") {
    const index = await im.loadActiveIndex();
    const alerts = collectIndexAlerts(index.tasks);
    return ok(formatAlertsMarkdown(alerts));
  }

  if (sub === "next") {
    let id = positional[1]?.trim();
    if (!id) {
      const sess = await readTaskSession(root);
      if (!sess) {
        return ok("用法:/task next <任务ID|前缀>,或在会话内省略 ID");
      }
      id = sess.task_id;
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    const sm = await buildStatusMap(im);
    const { blocked, block_reason } = computeDependencyBlock(
      task.frontMatter.dependencies,
      sm
    );
    const lines: string[] = [
      `## 路由建议:${resolved.id}`,
      `- 任务状态: ${task.frontMatter.status}`,
      `- 依赖阻塞: ${blocked ? block_reason : "无"}`,
    ];
    if (blocked) {
      return ok(lines.join("\n"));
    }
    const runnable = listRunnableSteps(task.frontMatter);
    if (runnable.length === 0) {
      lines.push("- 无可调度 pending 步骤(或互斥/依赖未满足)");
    } else {
      lines.push("- 下一步可执行步骤:");
      for (const h of runnable) {
        lines.push(
          `  - \`${h.step_id}\` ${h.title} assignee=${h.assignee ?? "-"} mutex=${h.mutex_group ?? "-"}`
        );
      }
    }
    return ok(lines.join("\n"));
  }

  if (sub === "export") {
    const id = positional[1]?.trim();
    const format = (positional[2] ?? "markdown").toLowerCase() as "markdown" | "json" | "csv";
    if (!id) {
      return ok("用法:/task export <任务ID|前缀> [markdown|json|csv] [--output=路径]\n默认输出 markdown 格式到当前会话");
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    const fm = task.frontMatter;

    if (format === "json") {
      const json = JSON.stringify(fm, null, 2);
      return ok(`## 导出结果(JSON)\n\`\`\`json\n${json}\n\`\`\`\n正文长度:${task.body.length} 字符`);
    } else if (format === "csv") {
      const rows = [
        ["字段", "值"],
        ["task_id", fm.task_id],
        ["title", fm.title],
        ["status", fm.status],
        ["priority", fm.priority],
        ["deadline", fm.deadline ?? ""],
        ["creator", fm.creator ?? ""],
        ["assignees", fm.assignees.join(",")],
        ["created_at", fm.created_at],
        ["updated_at", fm.updated_at],
        ["revision", String(fm.revision)],
      ];
      const csv = rows.map(row => row.map(cell => `"${cell.replace(/"/g, '""')}"`).join(",")).join("\n");
      return ok(`## 导出结果(CSV)\n\`\`\`csv\n${csv}\n\`\`\``);
    } else {
      // Markdown格式
      const stepsMd = formatStepsProgressMarkdown(fm.steps);
      const md = [
        `# ${fm.title}`,
        ``,
        `## 元信息`,
        `- 任务ID: ${fm.task_id}`,
        `- 状态: ${fm.status}`,
        `- 优先级: ${fm.priority}`,
        `- 截止时间: ${fm.deadline ?? "未设置"}`,
        `- 创建人: ${fm.creator ?? "未设置"}`,
        `- 负责人: ${fm.assignees.join(", ") || "未设置"}`,
        `- 创建时间: ${fm.created_at}`,
        `- 更新时间: ${fm.updated_at}`,
        `- 版本: ${fm.revision}`,
        ``,
        stepsMd,
        `## 详情`,
        task.body,
      ].join("\n");
      return ok(`## 导出结果(Markdown)\n\n${md}`);
    }
  }

  if (sub === "attachment" || sub === "att") {
    const action = positional[1]?.toLowerCase();
    const id = positional[2]?.trim();
    if (!action || !id) {
      return ok(
        "附件管理命令:\n" +
        "/task attachment upload <任务ID|前缀> <本地文件路径> [--sender=上传者]\n" +
        "/task attachment list <任务ID|前缀>\n" +
        "/task attachment download <任务ID|前缀> <附件ID|文件名> [--output=保存路径]\n" +
        "/task attachment delete <任务ID|前缀> <附件ID>\n" +
        "简写:/task att 替代 /task attachment"
      );
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const taskId = resolved.id;
    const task = await im.readTask(taskId);
    if (!task) return ok(`未找到任务:${taskId}`);

    // 权限检查
    const permAction: PermissionAction = action === "upload" ? "add_attachment" : "view";
    const perm = checkTaskPermission(task.frontMatter, ctx.creator, permAction);
    if (!perm.allowed) {
      return ok(`权限不足:${perm.reason}`);
    }

    if (action === "upload") {
      const filePath = positional[3]?.trim();
      if (!filePath) {
        return ok("用法:/task attachment upload <任务ID> <本地文件路径> [--sender=上传者]");
      }
      try {
        // 读取本地文件
        const content = await fs.readFile(filePath);
        const filename = path.basename(filePath);
        const sender = typeof flags.sender === "string" ? flags.sender : ctx.creator ?? "user:unknown";
        const result = await uploadTaskAttachment(taskId, filename, content, sender, root);
        if (!result.ok) return ok(result.message);
        const att = result.attachment!;
        return ok(
          `附件上传成功:\n` +
          `- ID: ${att.attachment_id}\n` +
          `- 文件名: ${att.filename}\n` +
          `- 大小: ${att.size} 字节\n` +
          `- 类型: ${att.content_type}\n` +
          `- 上传者: ${att.uploaded_by}\n` +
          `- 上传时间: ${att.uploaded_at}\n` +
          `- 保存路径: ${result.saved_path}`
        );
      } catch (e) {
        return ok(`上传失败:${(e as Error).message}`);
      }
    }

    if (action === "list") {
      const result = await listTaskAttachments(taskId, root);
      if (!result.ok) return ok(result.message);
      const attachments = result.attachments;
      if (attachments.length === 0) {
        return ok(`任务 ${taskId} 暂无附件`);
      }
      const rows = attachments.map(att =>
        `${att.attachment_id} | ${att.filename} | ${formatFileSize(att.size)} | ${att.uploaded_by} | ${att.uploaded_at}`
      );
      return ok(
        `【任务 ${taskId} 附件列表】共 ${attachments.length} 个\n` +
        `ID | 文件名 | 大小 | 上传者 | 上传时间\n` +
        rows.join("\n")
      );
    }

    if (action === "download") {
      const attIdOrName = positional[3]?.trim();
      if (!attIdOrName) {
        return ok("用法:/task attachment download <任务ID> <附件ID|文件名> [--output=保存路径]");
      }
      const result = await downloadTaskAttachment(taskId, attIdOrName, root);
      if (!result.ok) return ok(result.message);
      const att = result.attachment!;
      const outputPath = typeof flags.output === "string" ? flags.output : att.filename;
      try {
        await fs.writeFile(outputPath, result.content!);
        return ok(`附件已下载到:${outputPath}(大小:${formatFileSize(att.size)})`);
      } catch (e) {
        return ok(`下载失败:${(e as Error).message}`);
      }
    }

    if (action === "delete") {
      // 删除附件需要编辑权限
      const permDelete = checkTaskPermission(task.frontMatter, ctx.creator, "edit");
      if (!permDelete.allowed) {
        return ok(`权限不足:${permDelete.reason}`);
      }
      const attId = positional[3]?.trim();
      if (!attId) {
        return ok("用法:/task attachment delete <任务ID> <附件ID>");
      }
      const result = await deleteTaskAttachment(taskId, attId, root);
      return ok(result.message);
    }

    return ok(`未知附件操作:${action},支持 upload/list/download/delete`);
  }

  if (sub === "health") {
    // 系统健康检查:扫描异常任务
    const abnormal = await scanAbnormalTasks(im);
    if (abnormal.length === 0) {
      return ok("✅ 系统健康检查通过,无异常任务");
    }
    const rows = abnormal.map(t =>
      `- ${t.task_id} | ${t.title} | ${t.abnormal_reason} | ${t.suggestion}`
    );
    return ok(
      `⚠️  发现 ${abnormal.length} 个异常任务:\n` +
      rows.join("\n") +
      "\n\n可使用 /task recover <任务ID> 自动恢复异常任务"
    );
  }

  if (sub === "recover") {
    const id = positional[1]?.trim();
    if (!id) return ok("用法:/task recover <任务ID|前缀>");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    // 恢复任务需要编辑权限
    const perm = checkTaskPermission(task.frontMatter, ctx.creator, "edit");
    if (!perm.allowed) return ok(`权限不足:${perm.reason}`);
    const r = await autoRecoverTask(im, resolved.id);
    return ok(r.message);
  }

  if (sub === "snapshot") {
    const id = positional[1]?.trim();
    if (!id) {
      return ok("用法:/task snapshot <任务ID|前缀> [--reason=说明]\n/task snapshot list <任务ID|前缀> 查看快照列表");
    }
    const action = id.toLowerCase();
    if (action === "list") {
      const targetId = positional[2]?.trim();
      if (!targetId) return ok("用法:/task snapshot list <任务ID|前缀>");
      const resolved = await resolveTaskId(im, targetId);
      if ("error" in resolved) return ok(resolved.error);
      const listResult = await listTaskSnapshots(root, resolved.id);
      if (listResult.snapshots.length === 0) {
        return ok(`任务 ${resolved.id} 暂无快照`);
      }
      const rows = listResult.snapshots.map((s) =>
        `- ${s.timestamp} | ${s.reason} | ${formatFileSize(s.size)}`
      );
      return ok(`【任务 ${resolved.id} 快照列表】共 ${listResult.snapshots.length} 个\n` + rows.join("\n"));
    }
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    const reason = typeof flags.reason === "string" ? flags.reason : "manual";
    const result = await createTaskSnapshot(root, resolved.id, task.frontMatter, {
      reason,
      sourceFile: `tasks/active/${resolved.id}.md`,
    });
    return ok(result.message);
  }

  if (sub === "clean") {
    const days = typeof flags.days === "string" ? parseInt(flags.days, 10) : 30;
    const dryRun = flags["dry-run"] === true;
    const includeSnapshots = flags["include-snapshots"] === true;
    const includeLogs = flags["include-logs"] === true;
    const r = await cleanArchivedTasks(root, {
      days,
      dryRun,
      includeSnapshots,
      includeLogs,
    });
    return ok(r.message);
  }

  if (sub === "backup") {
    const action = positional[1]?.toLowerCase();
    if (action === "create" || !action) {
      const keepDays = typeof flags.keep === "string" ? parseInt(flags.keep, 10) : 7;
      const r = await createFullBackup(root, keepDays);
      return ok(r.message);
    }
    if (action === "restore") {
      const backupPath = positional[2]?.trim();
      if (!backupPath) return ok("用法:/task backup restore <备份文件路径> [--overwrite]");
      const overwrite = flags.overwrite === true;
      const r = await restoreFromBackup(backupPath, root, overwrite);
      return ok(r.message);
    }
    return ok("备份命令:\n/task backup create [--keep=7] 创建全量备份\n/task backup restore <备份路径> [--overwrite] 从备份恢复");
  }

  if (sub === "readme") {
    const action = positional[1]?.toLowerCase();
    if (action === "sync") {
      const idOrAll = positional[2]?.trim();
      if (idOrAll === "all" || !idOrAll) {
        const dryRun = flags.dryRun === true;
        if (dryRun) {
          return ok("⚠️  dry-run 模式,不会实际写入文件");
        }
        const { total, updated } = await ReadmeSync.syncAllTasksReadme();
        return ok(`✅ 已同步 ${updated}/${total} 个任务的 README,已更新全局任务总览 tasks/README.md`);
      }
      // 同步单个任务
      const resolved = await resolveTaskId(im, idOrAll);
      if ("error" in resolved) return ok(resolved.error);
      const task = await im.readTask(resolved.id);
      if (!task) return ok(`未找到任务:${resolved.id}`);
      // 需要编辑权限
      const perm = checkTaskPermission(task.frontMatter, ctx.creator, "edit");
      if (!perm.allowed) return ok(`权限不足:${perm.reason}`);
      const readmePath = await ReadmeSync.syncTaskReadme(task);
      return ok(`✅ 已同步任务 ${resolved.id} 的 README:${readmePath}`);
    }
    return ok("README 命令:\n/task readme sync <任务ID|all> [--dry-run] 同步任务 README 自动生成区域\n/task readme sync-all 同步所有活跃任务 README 和全局总览");
  }

  if (sub === "todo") {
    const action = positional[1]?.toLowerCase();
    if (action === "sync") {
      const idOrAll = positional[2]?.trim();
      const direction = (flags.direction as string) || "from-steps";
      if (direction !== "from-steps" && direction !== "to-steps") {
        return ok("错误:direction 只能是 from-steps 或 to-steps");
      }
      if (idOrAll === "all" || !idOrAll) {
        const dryRun = flags.dryRun === true;
        if (dryRun) {
          return ok("⚠️  dry-run 模式,不会实际写入文件");
        }
        const { total, updated } = await TodoSync.syncAllTodos();
        return ok(`✅ 已同步 ${updated}/${total} 个任务的待办列表,已更新全局待办汇总 tasks/TODO.md`);
      }
      // 同步单个任务
      const resolved = await resolveTaskId(im, idOrAll);
      if ("error" in resolved) return ok(resolved.error);
      const task = await im.readTask(resolved.id);
      if (!task) return ok(`未找到任务:${resolved.id}`);
      // 需要编辑权限
      const perm = checkTaskPermission(task.frontMatter, ctx.creator, "edit");
      if (!perm.allowed) return ok(`权限不足:${perm.reason}`);
      const { updated } = await TodoSync.syncTaskTodo(task, direction as any);
      return updated ?
        ok(`✅ 已同步任务 ${resolved.id} 的待办列表(方向:${direction})`) :
        ok(`i️  任务 ${resolved.id} 的待办列表无需更新`);
    }
    return ok("待办命令:\n/task todo sync <任务ID|all> [--direction=from-steps|to-steps] [--dry-run] 同步任务待办列表与 steps\n默认方向 from-steps:根据 YAML steps 更新正文待办;to-steps:根据正文待办勾选状态更新 steps 状态");
  }

  if (sub === "stats") {
    const includeArchive = flags.archive === true;
    const stats = await computeTaskStats(im, { includeArchive });
    return ok(formatStatsMarkdown(stats, { includeArchive }));
  }

  if (sub === "search") {
    const query = positional.slice(1).join(" ").trim();
    if (!query) return ok("用法:/task search <关键词> [--status=pending,in_progress] [--priority=high] [--assignee=xxx] [--archive]");
    const statusFilter = typeof flags.status === "string" ? flags.status.split(",").map((s: string) => s.trim()).filter(Boolean) as TaskStatus[] : undefined;
    const priorityFilter = typeof flags.priority === "string" ? flags.priority.split(",").map((s: string) => s.trim()).filter(Boolean) as Priority[] : undefined;
    const assigneeFilter = typeof flags.assignee === "string" ? flags.assignee.split(",").map((s: string) => s.trim()).filter(Boolean) : undefined;
    const includeArchive = flags.archive === true;
    const limit = typeof flags.limit === "string" ? parseInt(flags.limit, 10) : undefined;
    const results = await searchTasks(im, {
      query,
      status: statusFilter,
      priority: priorityFilter,
      assignee: assigneeFilter,
      includeArchive,
      limit,
    });
    return ok(formatSearchResults(results, query));
  }

  if (sub === "clone") {
    const id = positional[1]?.trim();
    const newTitle = positional.slice(2).join(" ").trim();
    if (!id) return ok("用法:/task clone <任务ID|前缀> [新标题]");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const source = await im.readTask(resolved.id);
    if (!source) return ok(`未找到任务:${resolved.id}`);
    const perm = checkTaskPermission(source.frontMatter, ctx.creator, "view");
    if (!perm.allowed) return ok(`权限不足:${perm.reason}`);
    const clonedId = newTaskId();
    const ts = nowUtcIso();
    const clonedFm: TaskFrontMatter = {
      ...source.frontMatter,
      task_id: clonedId,
      title: newTitle || `${source.frontMatter.title} (复制)`,
      status: "pending",
      created_at: ts,
      updated_at: ts,
      revision: 1,
      last_error: null,
      accepted_by: null,
      accepted_at: null,
      acceptance_status: "pending",
      assignees: source.frontMatter.assignees.length > 0 ? [...source.frontMatter.assignees] : [],
      dependencies: [],
      steps: source.frontMatter.steps.map((s) => ({
        ...s,
        status: "pending" as const,
        completed_at: null,
        error_at: undefined,
        error_code: undefined,
        error_message: undefined,
      })),
    };
    const clonedTask = new Task(clonedFm, source.body);
    await im.saveTask(clonedTask);
    return ok(`✅ 已克隆任务 ${resolved.id} → ${clonedId}\n标题:${clonedFm.title}\n请使用 /task show ${clonedId} 查看详情`);
  }

  if (sub === "unlock") {
    const id = positional[1]?.trim();
    if (!id) return ok("用法:/task unlock <任务ID|前缀> [stepId] [--force]");
    const resolved = await resolveTaskId(im, id);
    if ("error" in resolved) return ok(resolved.error);
    const task = await im.readTask(resolved.id);
    if (!task) return ok(`未找到任务:${resolved.id}`);
    const stepId = positional[2]?.trim();
    const force = flags.force === true;
    const rootDir = resolveWorkspaceRoot(ctx.workspaceRoot);
    const activeDir = path.join(rootDir, "tasks", "active");

    // 权限检查：仅创建者、负责人或管理员可解锁
    const perm = checkTaskPermission(task.frontMatter, ctx.creator, "edit");
    if (!perm.allowed) {
      return ok(`权限不足:${perm.reason}（仅创建者、负责人或管理员可解锁）`);
    }

    let unlocked = 0;
    let skipped = 0;
    const locksToDelete: string[] = [];

    if (stepId) {
      // 解锁指定步骤
      const lockPath = path.join(activeDir, `${resolved.id}.step-${stepId}.lock`);
      try {
        await fs.access(lockPath);
        if (!force) {
          // 检查是否过期
          const content = await fs.readFile(lockPath, "utf-8");
          const lock = JSON.parse(content);
          if (new Date(lock.lease_until) > new Date(nowUtcIso())) {
            return ok(`步骤锁未过期（lease_until=${lock.lease_until}），如需强制解锁请使用 --force`);
          }
        }
        locksToDelete.push(lockPath);
      } catch {
        return ok(`未找到步骤 ${stepId} 的锁文件`);
      }
    } else {
      // 解锁任务所有步骤锁
      try {
        const files = await fs.readdir(activeDir);
        const taskLocks = files.filter(f => f.startsWith(`${resolved.id}.step-`) && f.endsWith(".lock"));
        for (const lockFile of taskLocks) {
          const lockPath = path.join(activeDir, lockFile);
          if (!force) {
            try {
              const content = await fs.readFile(lockPath, "utf-8");
              const lock = JSON.parse(content);
              if (new Date(lock.lease_until) > new Date(nowUtcIso())) {
                skipped++;
                continue;
              }
            } catch {
              // 损坏的锁文件直接删除
            }
          }
          locksToDelete.push(lockPath);
        }
      } catch {
        // 目录不存在则无锁
      }
    }

    for (const lockPath of locksToDelete) {
      try {
        await fs.unlink(lockPath);
        unlocked++;
      } catch {
        // 忽略删除失败
      }
    }

    const stepMsg = stepId ? `步骤 ${stepId}` : "所有步骤";
    const forceMsg = force ? "（强制模式）" : "";
    if (unlocked === 0 && skipped > 0) {
      return ok(`未解锁任何锁：${skipped} 个锁未过期，如需强制解锁请使用 --force`);
    }
    return ok(`✅ 已解锁 ${stepMsg} 的 ${unlocked} 个锁文件${forceMsg}${skipped > 0 ? `，跳过 ${skipped} 个未过期锁` : ""}`);
  }

  // V1.4.0 Webhook 管理命令
  if (sub === "webhook") {
    const action = positional[1]?.toLowerCase();
    const wh = getWebhookManager(root);
    await wh.init();

    if (!action || action === "list") {
      const list = wh.list();
      if (list.length === 0) return ok("暂无 webhook 配置");
      const rows = list.map((c) =>
        `- ${c.id} | ${c.name} | ${c.url} | ${c.enabled ? "启用" : "禁用"} | 事件:[${c.events.join(",") || "all"}]`
      );
      return ok(`【Webhook 列表】共 ${list.length} 个\n` + rows.join("\n"));
    }

    if (action === "add") {
      const name = positional[2]?.trim();
      const url = positional[3]?.trim();
      if (!name || !url) {
        return ok("用法:/task webhook add <名称> <URL> [--events=task:created,task:completed] [--secret=密钥] [--enabled=true]");
      }
      const events = typeof flags.events === "string" ? flags.events.split(",").map((s: string) => s.trim()).filter(Boolean) as any[] : [];
      const secret = typeof flags.secret === "string" ? flags.secret : undefined;
      const enabled = flags.enabled !== false;
      const added = await wh.add({ name, url, events, enabled, secret });
      return ok(`✅ 已添加 webhook\n- ID: ${added.id}\n- 名称: ${added.name}\n- URL: ${added.url}\n- 事件: ${added.events.length > 0 ? added.events.join(",") : "全部事件"}\n- 状态: ${added.enabled ? "启用" : "禁用"}`);
    }

    if (action === "remove" || action === "rm") {
      const whId = positional[2]?.trim();
      if (!whId) return ok("用法:/task webhook remove <webhookID>");
      const removed = await wh.remove(whId);
      return ok(removed ? `✅ 已删除 webhook ${whId}` : `⚠️  未找到 webhook ${whId}`);
    }

    if (action === "update") {
      const whId = positional[2]?.trim();
      if (!whId) return ok("用法:/task webhook update <webhookID> [--name=] [--url=] [--events=] [--secret=] [--enabled=true|false]");
      const patch: any = {};
      if (typeof flags.name === "string") patch.name = flags.name;
      if (typeof flags.url === "string") patch.url = flags.url;
      if (typeof flags.events === "string") patch.events = flags.events.split(",").map((s: string) => s.trim()).filter(Boolean);
      if (typeof flags.secret === "string") patch.secret = flags.secret;
      if (flags.enabled === true || flags.enabled === false) patch.enabled = flags.enabled;
      const updated = await wh.update(whId, patch);
      return ok(updated ? `✅ 已更新 webhook ${whId}` : `⚠️  未找到 webhook ${whId}`);
    }

    if (action === "test") {
      const whId = positional[2]?.trim();
      if (!whId) return ok("用法:/task webhook test <webhookID>");
      const cfg = wh.get(whId);
      if (!cfg) return ok(`⚠️  未找到 webhook ${whId}`);
      // 构造一个测试事件直接发送
      const { createTaskEvent } = await import("../modules/events.js");
      const testEvent = createTaskEvent("task:created", "test-task-0000", {
        title: "Webhook 测试事件",
        creator: ctx.creator ?? "system",
        priority: "medium",
        status: "pending",
        assignees: [],
        deadline: null,
        description: "这是一条用于测试 webhook 连通性的事件",
      });
      await wh.dispatch(testEvent);
      return ok(`✅ 已发送测试事件到 webhook ${whId} (${cfg.url})`);
    }

    return ok("Webhook 命令:\n/task webhook list 查看所有 webhook\n/task webhook add <名称> <URL> [--events=...] [--secret=...]\n/task webhook remove <webhookID>\n/task webhook update <webhookID> [--url=] [--enabled=false]\n/task webhook test <webhookID> 发送测试事件");
  }

  // V1.5.0 看板生成
  if (sub === "board") {
    const groupBy = (typeof flags["group-by"] === "string" ? flags["group-by"] : undefined) as BoardGroupBy | undefined;
    const output = typeof flags.output === "string" ? flags.output : undefined;
    const result = await generateTaskBoard(im, {
      groupBy,
      outputPath: output,
      title: "任务看板",
    });
    return ok(`✅ 看板已生成\n- 路径: ${result.outputPath}\n- 任务数: ${result.taskCount}\n- 分组: ${groupBy ?? "status"}\n请用浏览器打开查看`);
  }

  // V1.5.0 数据分析报告
  if (sub === "report") {
    const period = (typeof flags.period === "string" ? flags.period : undefined) as ReportPeriod | undefined;
    const format = (typeof flags.format === "string" ? flags.format : undefined) as ReportFormat | undefined;
    const output = typeof flags.output === "string" ? flags.output : undefined;
    const result = await generateTaskReport(im, {
      period,
      format,
      outputPath: output,
      title: `任务数据分析报告 (${period ?? "30d"})`,
    });
    return ok(`✅ 报告已生成\n- 路径: ${result.outputPath}\n- 格式: ${format ?? "md"}\n- 统计任务数: ${result.taskCount}\n- 周期: ${period ?? "30d"}`);
  }

  return ok(`未知子命令:${sub}\n${helpText()}`);
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function helpText(): string {
  return `全局任务系统 V1.5.0
/task new | show | edit | list [--archive] | quit | delete | rebuild-index [--scope=active|archive|all]
/task pause | resume | cancel | retry | approve | archive | unarchive | update | step | log | logs | alerts | next | export
/task clone <任务ID|前缀> [新标题] 克隆任务（复制步骤结构）
/task stats [--archive] 任务统计报表
/task search <关键词> [--status=xxx] [--priority=xxx] [--assignee=xxx] [--archive] 全文搜索任务（支持拼音）
/task snapshot <任务ID> [--reason=说明] | snapshot list <任务ID> 任务快照管理
/task clean [--days=30] [--dry-run] [--include-snapshots] [--include-logs] 清理归档任务与孤儿数据
/task unlock <任务ID> [stepId] [--force] 强制删除步骤锁（死锁介入，需编辑权限）
/task board [--group-by=status|assignee|priority|tag] [--output=path] 生成 HTML 看板
/task report [--period=7d|30d|90d] [--format=md|html] [--output=path] 生成数据分析报告
/task attachment (upload|list|download|delete) 任务附件管理（简写 /task att）
/task health | recover 系统健康检查与异常任务恢复
/task backup (create|restore) 全量备份与恢复
/task readme sync <任务ID|all> 同步任务 README 自动生成区域与全局任务总览
/task todo sync <任务ID|all> [--direction=from-steps|to-steps] 同步待办列表与 steps 状态
/task webhook (list|add|remove|update|test) Webhook 管理与测试，支持事件订阅与签名验证
状态与索引:pause/resume/retry/cancel/approve/archive;update 支持 --revision 乐观锁;step 更新 YAML 步骤;log 写入 task-logs/(不 bump revision)
approve:仅 completed 任务可验收; snapshot:手动快照,自动保留策略(20份/50MB); clean:默认清理30天前归档
logs:只读 tail 日志 [--tail=] [--date=] [--sender=];show 含步骤进度与负责人
next:依赖阻塞 + 可调度步骤(互斥组、depends_on);alerts:截止逾期与 failed 扫描
export:导出任务为 markdown|json|csv 格式
权限控制:私有任务仅创建者/负责人/只读用户可见,不同角色权限隔离
配置:插件 agentSend;环境 OPENCLAW_BIN、GLOBAL_TASK_AGENT_TIMEOUT_MS、GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND=1
宿主契约:global-task-system.requestNewSession(schema ${GLOBAL_TASK_HOST_ACTION_SCHEMA})`;
}
