import { describe, it, expect } from "vitest";
import { Task } from "../src/storage/task.js";

describe("Task", () => {
  it("createNew 生成 UTC(Z) 时间与 schema_version", () => {
    const t = Task.createNew({
      taskId: "11111111-1111-1111-1111-111111111111",
      title: "示例",
      description: "说明",
    });
    expect(t.frontMatter.schema_version).toBe("1.0");
    expect(t.frontMatter.revision).toBe(1);
    expect(t.frontMatter.status).toBe("pending");
    expect(t.frontMatter.created_at).toMatch(/Z$/);
    expect(t.frontMatter.updated_at).toMatch(/Z$/);
  });

  it("roundtrip markdown", () => {
    const a = Task.createNew({
      taskId: "22222222-2222-2222-2222-222222222222",
      title: "RT",
    });
    const md = a.toMarkdown();
    const b = Task.parse(md);
    expect(b.frontMatter.task_id).toBe(a.frontMatter.task_id);
    expect(b.frontMatter.title).toBe("RT");
  });
});
