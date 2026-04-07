import { describe, it, expect } from "vitest";
import { parseTaskLogLine } from "../src/storage/task-log.js";

describe("parseTaskLogLine", () => {
  it("无 sender 时整段为 message", () => {
    const p = parseTaskLogLine(
      "[2026-03-31T00:00:00Z] hello world"
    )!;
    expect(p.at).toBe("2026-03-31T00:00:00Z");
    expect(p.sender).toBeUndefined();
    expect(p.message).toBe("hello world");
  });

  it("识别 agent: 前缀为 sender", () => {
    const p = parseTaskLogLine(
      "[2026-03-31T00:00:00Z] agent:alpha 完成评审"
    )!;
    expect(p.sender).toBe("agent:alpha");
    expect(p.message).toBe("完成评审");
  });
});
