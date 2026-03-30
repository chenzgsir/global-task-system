import type { AgentSendRouting } from "./openclaw-agent-send.js";
import { hasAgentSendRouting } from "./openclaw-agent-send.js";

/**
 * 从宿主传入的 command handler ctx 中提取 `openclaw agent` 路由。
 * 插件**无法**自己算出当前对话会话 ID，只能读网关下发的字段；
 * 此处兼容多种可能的命名（以适配不同 OpenClaw 版本 / 内部字段名）。
 */
export function extractAgentSendRoutingFromPluginCtx(
  ctx: unknown
): AgentSendRouting | undefined {
  if (!ctx || typeof ctx !== "object") return undefined;
  const o = ctx as Record<string, unknown>;

  const str = (...keys: string[]): string | undefined => {
    for (const k of keys) {
      const v = o[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return undefined;
  };

  // 对应 CLI --session-id（内部会话 id，非 sessionKey 字符串）
  const sessionId = str(
    "sessionId",
    "session_id",
    "currentSessionId",
    "gatewaySessionId",
    "openclawSessionId"
  );
  if (sessionId) return { sessionId };

  // 对应 CLI --to（手机号、chat id 等）
  const to = str(
    "to",
    "target",
    "chatId",
    "chat_id",
    "peerId",
    "peer_id",
    "channelTarget",
    "deliveryTarget"
  );
  if (to) return { to };

  const agent = str(
    "agent",
    "agentId",
    "agent_id",
    "targetAgent",
    "target_agent"
  );
  if (agent) return { agent };

  // 常见嵌套：ctx.session / ctx.envelope / ctx.message
  for (const key of ["session", "envelope", "message", "meta", "context"]) {
    const nested = o[key];
    if (nested && typeof nested === "object") {
      const r = extractAgentSendRoutingFromPluginCtx(nested);
      if (hasAgentSendRouting(r)) return r;
    }
  }

  return undefined;
}
