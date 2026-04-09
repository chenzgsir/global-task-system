import type { OpenClawToolContext } from "./types.js";

export interface AgentSendRouting {
  sessionId?: string;
  to?: string;
  agent?: string;
}

export function hasAgentSendRouting(r?: AgentSendRouting): boolean {
  return !!(r?.sessionId || r?.to || r?.agent);
}

/**
 * 依次发送独立消息：`/new` 与任务上下文加载说明（符合 slash 命令须独立成条的要求）。
 * 见 https://docs.openclaw.ai/tools/agent-send 与 https://docs.openclaw.ai/tools/slash-commands
 */
export async function forkTaskFocusViaOpenclawAgent(opts: {
  workspaceRoot: string;
  taskId: string;
  routing: AgentSendRouting;
  /** 覆盖 OPENCLAW_BIN */
  bin?: string;
  timeoutMs?: number;
  context: OpenClawToolContext;
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const { sessionId, to, agent } = opts.routing;
  const count = [sessionId, to, agent].filter(Boolean).length;
  if (count === 0) return { ok: false, message: "agentSend 需指定 sessionId、to、agent 之一" };
  if (count > 1) return { ok: false, message: "agentSend 仅能指定 sessionId、to、agent 其中之一" };

  const timeoutSeconds = opts.timeoutMs ? Math.floor(opts.timeoutMs / 1000) : 180;

  const followUp =
    "Session startup (task focus): read files under workspace: tasks/.task-session.json, " +
    "tasks/.openclaw-task-bootstrap.md, tasks/active/" +
    opts.taskId +
    ".md, then AGENTS.md and ROUTER.md at workspace root. " +
    "Summarize the task title and status, list assignees/steps if any, and ask the user what to do next.";

  const messages = ["/new", followUp];

  try {
    for (const msg of messages) {
      const toolParams: any = {
        message: msg,
        timeoutSeconds,
      };
      if (sessionId) toolParams.sessionKey = sessionId;
      if (to) toolParams.label = to;
      if (agent) toolParams.agentId = agent;

      await opts.context.callTool("sessions_send", toolParams);
    }
    return { ok: true };
  } catch (e: unknown) {
    const err = e as Error;
    return {
      ok: false,
      message: err.message || String(e),
    };
  }
}
