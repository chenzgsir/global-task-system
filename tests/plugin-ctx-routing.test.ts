import { describe, it, expect } from "vitest";
import { extractAgentSendRoutingFromPluginCtx } from "../src/plugin-ctx-routing.js";

describe("extractAgentSendRoutingFromPluginCtx", () => {
  it("解析顶层 sessionId / to / agent", () => {
    expect(extractAgentSendRoutingFromPluginCtx({ sessionId: "abc" })).toEqual({
      sessionId: "abc",
    });
    expect(extractAgentSendRoutingFromPluginCtx({ session_id: "x" })).toEqual({
      sessionId: "x",
    });
    expect(extractAgentSendRoutingFromPluginCtx({ to: "+1" })).toEqual({
      to: "+1",
    });
    expect(extractAgentSendRoutingFromPluginCtx({ agentId: "ops" })).toEqual({
      agent: "ops",
    });
  });

  it("优先级：sessionId 先于 to", () => {
    expect(
      extractAgentSendRoutingFromPluginCtx({
        sessionId: "s",
        to: "t",
      })
    ).toEqual({ sessionId: "s" });
  });

  it("嵌套 session", () => {
    expect(
      extractAgentSendRoutingFromPluginCtx({
        session: { currentSessionId: "nested" },
      })
    ).toEqual({ sessionId: "nested" });
  });
});
