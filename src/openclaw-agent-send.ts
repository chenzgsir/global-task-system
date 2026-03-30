import { spawn } from "node:child_process";

export interface AgentSendRouting {
  sessionId?: string;
  to?: string;
  agent?: string;
}

export function hasAgentSendRouting(r?: AgentSendRouting): boolean {
  return !!(r?.sessionId || r?.to || r?.agent);
}

/** 与 https://docs.openclaw.ai/tools/agent-send 一致：仅能指定一种路由 */
export function routingArgsForOpenclawAgent(
  r: AgentSendRouting
): string[] | { error: string } {
  const n = [r.sessionId, r.to, r.agent].filter(Boolean).length;
  if (n === 0) return { error: "agentSend 需指定 sessionId、to、agent 之一" };
  if (n > 1) return { error: "agentSend 仅能指定 sessionId、to、agent 其中之一" };
  if (r.sessionId) return ["--session-id", r.sessionId];
  if (r.to) return ["--to", r.to];
  return ["--agent", r.agent!];
}

function openclawBin(): string {
  return process.env.OPENCLAW_BIN?.trim() || "openclaw";
}

function agentTimeoutMs(): number {
  const raw = process.env.GLOBAL_TASK_AGENT_TIMEOUT_MS;
  if (raw) {
    const n = Number.parseInt(raw, 10);
    if (!Number.isNaN(n) && n > 0) return n;
  }
  return 180_000;
}

function runProcess(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
  }
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (c) => {
      stdout += c;
    });
    child.stderr?.on("data", (c) => {
      stderr += c;
    });
    const t = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`timeout after ${options.timeoutMs}ms`));
    }, options.timeoutMs);
    child.on("error", (e) => {
      clearTimeout(t);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(t);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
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
}): Promise<{ ok: true } | { ok: false; message: string }> {
  const ra = routingArgsForOpenclawAgent(opts.routing);
  if ("error" in ra) return { ok: false, message: ra.error };

  const cmd = opts.bin?.trim() || openclawBin();
  const timeoutMs = opts.timeoutMs ?? agentTimeoutMs();
  const env = {
    ...process.env,
    OPENCLAW_WORKSPACE: opts.workspaceRoot,
  };

  const followUp =
    "Session startup (task focus): read files under workspace: tasks/.task-session.json, " +
    "tasks/.openclaw-task-bootstrap.md, tasks/active/" +
    opts.taskId +
    ".md, then AGENTS.md and ROUTER.md at workspace root. " +
    "Summarize the task title and status, list assignees/steps if any, and ask the user what to do next.";

  const messages = ["/new", followUp];

  for (const msg of messages) {
    const args = ["agent", ...ra, "--message", msg];
    try {
      const r = await runProcess(cmd, args, {
        cwd: opts.workspaceRoot,
        env,
        timeoutMs,
      });
      if (r.code !== 0) {
        const tail = (r.stderr || r.stdout).trim().slice(-500);
        return {
          ok: false,
          message: `openclaw agent 退出码 ${r.code}${tail ? `: ${tail}` : ""}`,
        };
      }
    } catch (e: unknown) {
      const err = e as Error;
      return {
        ok: false,
        message: err.message || String(e),
      };
    }
  }

  return { ok: true };
}
