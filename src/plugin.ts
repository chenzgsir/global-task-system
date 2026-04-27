import { executeTaskCommand } from "./commands/task-commands.js";
import type { CommandContext } from "./commands/task-commands.js";
import type { TaskHostAction } from "./host-actions.js";
import { extractAgentSendRoutingFromPluginCtx } from "./plugin-ctx-routing.js";
import {
  readGlobalTaskPluginConfig,
  resolveAgentSendRouting,
} from "./plugin-config.js";
import { resolveWorkspaceRoot } from "./config.js";
import { LockWatchdog } from "./modules/lock-watchdog.js";
import { AutoSnapshotManager } from "./modules/snapshot.js";
import { taskEventBus } from "./modules/events.js";
import { getWebhookManager } from "./modules/webhook.js";
import { getNotifierDispatcher } from "./modules/notifiers/index.js";

/** OpenClaw 宿主可传入的上下文（字段名以实际宿主为准，此处兼容常见命名） */
export interface OpenClawPluginHostContext {
  workspaceRoot?: string;
  workspace?: string;
  userId?: string;
  creator?: string;
}

/** 与 OpenClaw 插件 API 对齐的最小类型（避免依赖 openclaw 包） */
export interface PluginCommandContextLike {
  commandBody: string;
  senderId?: string;
  config?: unknown;
  /**
   * 可选：由 OpenClaw 宿主注入，用于 `openclaw agent --session-id|--to|--agent`
   * （与 https://docs.openclaw.ai/tools/agent-send 一致）
   */
  sessionId?: string;
  to?: string;
  /** 目标 agent，对应 CLI `--agent` */
  agent?: string;
  agentId?: string;
  /** OpenClaw SDK 常见：当前插件专属配置（`api.pluginConfig`） */
  pluginConfig?: unknown;
  /** 可选嵌套，便于网关把会话放在子对象里 */
  session?: Record<string, unknown>;
  envelope?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}

export interface OpenClawPluginApiLike {
  registerCommand: (def: {
    name: string;
    description: string;
    acceptsArgs?: boolean;
    requireAuth?: boolean;
    nativeNames?: { default?: string };
    handler: (
      ctx: PluginCommandContextLike
    ) =>
      | Promise<{ text?: string; host_actions?: TaskHostAction[] }>
      | { text?: string; host_actions?: TaskHostAction[] };
  }) => void;
}

function normalizeHostContext(raw?: OpenClawPluginHostContext): CommandContext {
  if (!raw) return {};
  return {
    workspaceRoot: raw.workspaceRoot ?? raw.workspace,
    creator: raw.creator ?? raw.userId,
  };
}

function workspaceFromOpenClawConfig(config: unknown): string | undefined {
  if (!config || typeof config !== "object") return undefined;
  const c = config as Record<string, unknown>;
  const top = c.workspace;
  if (typeof top === "string" && top.trim()) return top;
  const agents = c.agents;
  if (!agents || typeof agents !== "object") return undefined;
  const defaults = (agents as Record<string, unknown>).defaults;
  if (!defaults || typeof defaults !== "object") return undefined;
  const d = defaults as Record<string, unknown>;
  if (typeof d.workspace === "string" && d.workspace.trim()) return d.workspace;
  if (typeof d.workspaceRoot === "string" && d.workspaceRoot.trim())
    return d.workspaceRoot;
  return undefined;
}

function commandContextFromPluginCtx(
  ctx: PluginCommandContextLike
): CommandContext {
  const fromCfg = workspaceFromOpenClawConfig(ctx.config);
  const userCfg = readGlobalTaskPluginConfig(
    ctx.pluginConfig ?? ctx.config
  );
  const routing = resolveAgentSendRouting(
    extractAgentSendRoutingFromPluginCtx(ctx),
    userCfg.agentSend
  );
  return {
    workspaceRoot: fromCfg ? resolveWorkspaceRoot(fromCfg) : undefined,
    creator: ctx.senderId,
    agentSend: routing,
    autoAgentSend: userCfg.autoAgentSend,
    openclawBin: userCfg.openclawBin,
    agentTimeoutMs: userCfg.agentTimeoutMs,
  };
}

/**
 * 斜杠命令入口：匹配以 /task 开头的输入（不使用 /t，避免与系统 /think 冲突）。
 * 若不匹配则返回空字符串，宿主可继续分发其它插件（CLI / 测试用）。
 */
export async function handleSlashCommand(
  text: string,
  hostContext?: OpenClawPluginHostContext
): Promise<string> {
  const t = text.trim();
  const lower = t.toLowerCase();
  const isTaskCmd = lower.startsWith("/task");
  if (!isTaskCmd) {
    return "";
  }
  const r = await executeTaskCommand(t, normalizeHostContext(hostContext));
  return r.text;
}

const TASK_COMMAND_DESCRIPTION =
  "全局任务：CRUD/生命周期 pause·resume·cancel·retry·archive/update/step/log/logs；alerts·next；show 含步骤与负责人；list --archive；rebuild-index；焦点+bootstrap 与 host_actions/agent";

/**
 * OpenClaw 入口：必须使用 register(api) 并调用 api.registerCommand。
 * 仅返回 { commands: [...] } 会被宿主忽略，命令不会注册。
 */
export function register(api: OpenClawPluginApiLike): void {
  // 启动锁看门狗
  LockWatchdog.start().catch((e: Error) => console.error('启动 LockWatchdog 失败:', e));

  // 启动自动快照管理器（每5分钟为 in_progress/failed 任务自动快照）
  const autoSnapshotMgr = new AutoSnapshotManager(resolveWorkspaceRoot(), 5 * 60 * 1000);
  autoSnapshotMgr.start((taskId, result) => {
    if (result.ok) {
      console.log(`[GTS] 自动快照已创建: ${taskId}`);
    }
  });

  // 初始化 V1.4.0 事件、Webhook 与通知系统（懒加载，失败不影响主流程）
  const initIntegrations = async () => {
    try {
      const wh = getWebhookManager();
      await wh.init();
      taskEventBus.onAny((event) => wh.dispatch(event));
    } catch (e: any) {
      console.error('[GTS] Webhook 初始化失败:', e?.message ?? e);
    }
    try {
      const nd = getNotifierDispatcher();
      await nd.init();
      taskEventBus.onAny((event) => nd.dispatch(event));
    } catch (e: any) {
      console.error('[GTS] 通知适配器初始化失败:', e?.message ?? e);
    }
  };
  initIntegrations().catch(() => {});
  
  api.registerCommand({
    name: "task",
    description: TASK_COMMAND_DESCRIPTION,
    acceptsArgs: true,
    handler: async (ctx) => {
      const body = ctx.commandBody?.trim() ?? "";
      const out = await executeTaskCommand(body, commandContextFromPluginCtx(ctx));
      return {
        text: out.text,
        ...(out.host_actions?.length
          ? { host_actions: out.host_actions }
          : {}),
      };
    },
  });
}

export const activate = register;

const globalTaskSystemPlugin = {
  id: "global-task-system",
  version: "1.5.0",
  activate,
  register,
  handleSlashCommand,
};

export default globalTaskSystemPlugin;
