import type { AgentSendRouting } from "./openclaw-agent-send.js";
import { hasAgentSendRouting } from "./openclaw-agent-send.js";

/** openclaw.plugin.json / 宿主传入的插件配置 */
export interface GlobalTaskPluginUserConfig {
  /** 默认 true：有路由时尝试执行 openclaw agent */
  autoAgentSend?: boolean;
  /** 静态默认路由（可被 handler ctx 覆盖） */
  agentSend?: AgentSendRouting;
  /** 覆盖 OPENCLAW_BIN */
  openclawBin?: string;
  /** 单次 openclaw agent 调用超时（毫秒） */
  agentTimeoutMs?: number;
}

export function readGlobalTaskPluginConfig(
  config: unknown
): GlobalTaskPluginUserConfig {
  if (!config || typeof config !== "object") return {};
  const c = config as Record<string, unknown>;
  if (
    c.agentSend !== undefined ||
    c.autoAgentSend !== undefined ||
    c.openclawBin !== undefined ||
    c.agentTimeoutMs !== undefined
  ) {
    return c as GlobalTaskPluginUserConfig;
  }
  const nested = c["global-task-system"];
  if (nested && typeof nested === "object") {
    return nested as GlobalTaskPluginUserConfig;
  }
  const plugins = c.plugins;
  if (plugins && typeof plugins === "object") {
    const p = plugins as Record<string, unknown>;
    const gts =
      p["global-task-system"] ?? p["@openclaw/global-task-system"];
    if (gts && typeof gts === "object") {
      return gts as GlobalTaskPluginUserConfig;
    }
  }
  return {};
}

/** 优先使用宿主 ctx 路由，否则使用插件配置中的默认路由 */
export function resolveAgentSendRouting(
  ctxRouting?: AgentSendRouting,
  configRouting?: AgentSendRouting
): AgentSendRouting | undefined {
  if (hasAgentSendRouting(ctxRouting)) {
    if (ctxRouting!.sessionId) return { sessionId: ctxRouting!.sessionId };
    if (ctxRouting!.to) return { to: ctxRouting!.to };
    if (ctxRouting!.agent) return { agent: ctxRouting!.agent };
  }
  if (hasAgentSendRouting(configRouting)) {
    if (configRouting!.sessionId) return { sessionId: configRouting!.sessionId };
    if (configRouting!.to) return { to: configRouting!.to };
    if (configRouting!.agent) return { agent: configRouting!.agent };
  }
  return undefined;
}
