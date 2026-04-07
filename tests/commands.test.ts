import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { taskPaths } from "../src/config.js";
import { executeTaskCommand } from "../src/commands/task-commands.js";
import { IndexManager } from "../src/storage/index-manager.js";
import { readTaskSession } from "../src/storage/task-session.js";

describe("executeTaskCommand", () => {
  let tmp: string;
  let prevSkip: string | undefined;

  beforeEach(async () => {
    prevSkip = process.env.GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND;
    process.env.GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND = "1";
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gts-cmd-"));
  });

  afterEach(() => {
    if (prevSkip === undefined) {
      delete process.env.GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND;
    } else {
      process.env.GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND = prevSkip;
    }
  });

  it("new + list + show + delete；聚焦命令带 host_actions", async () => {
    const ctx = { workspaceRoot: tmp, creator: "user:tester" };
    const n = await executeTaskCommand("/task new 集成测试 --priority=high", ctx);
    expect(n.text).toContain("已创建任务");
    expect(n.host_actions).toHaveLength(1);
    expect(n.host_actions![0]!.type).toBe("global-task-system.requestNewSession");
    const idLine = n.text.split("\n").find((l) => l.startsWith("- ID:"));
    const id = idLine!.replace("- ID:", "").trim();

    expect(await readTaskSession(tmp)).toMatchObject({ task_id: id, mode: "edit" });

    const list = await executeTaskCommand("/task list", ctx);
    expect(list.text).toContain("集成测试");
    expect(list.host_actions).toBeUndefined();

    const show = await executeTaskCommand(`/task show ${id} --full`, ctx);
    expect(show.text).toContain("集成测试");
    expect(show.host_actions?.[0]?.task_id).toBe(id);
    expect(await readTaskSession(tmp)).toMatchObject({ task_id: id, mode: "view" });

    const del = await executeTaskCommand(`/task delete ${id} --force`, ctx);
    expect(del.text).toContain("已删除");
    expect(await readTaskSession(tmp)).toBeNull();
  });

  it("edit 与 quit；bootstrap 文件存在", async () => {
    const ctx = { workspaceRoot: tmp, creator: "user:tester" };
    const n = await executeTaskCommand("/task new 会话测试", ctx);
    const id = n.text.split("\n").find((l) => l.startsWith("- ID:"))!.replace("- ID:", "").trim();
    const paths = taskPaths(tmp);

    await expect(fs.readFile(paths.openclawTaskBootstrapPath, "utf8")).resolves.toContain(
      "任务上下文包"
    );

    const ed = await executeTaskCommand("/task edit", ctx);
    expect(ed.text).toContain("已更新任务焦点（edit）");
    expect(ed.host_actions?.[0]?.mode).toBe("edit");

    const quit = await executeTaskCommand("/task quit", ctx);
    expect(quit.text).toContain("已结束任务会话");
    expect(await readTaskSession(tmp)).toBeNull();

    await executeTaskCommand(`/task delete ${id} --force`, ctx);
  });

  it("show 输出步骤与负责人；logs 只读 tail 与 sender 筛选", async () => {
    const ctx = { workspaceRoot: tmp, creator: "user:tester" };
    const n = await executeTaskCommand("/task new 多 Agent 可见性", ctx);
    const id = n.text
      .split("\n")
      .find((l) => l.startsWith("- ID:"))!
      .replace("- ID:", "")
      .trim();

    const im = new IndexManager(tmp);
    const task = await im.readTask(id);
    expect(task).toBeTruthy();
    const withSteps = task!.bumpRevision({
      steps: [
        {
          id: "s1",
          title: "子任务 A",
          status: "doing",
          assignee: "agent:alpha",
          depends_on: [],
          mutex_group: null,
          completed_at: null,
        },
        {
          id: "s2",
          title: "子任务 B",
          status: "pending",
          assignee: "agent:beta",
          depends_on: [],
          mutex_group: null,
          completed_at: null,
        },
      ],
    });
    await im.saveTask(withSteps);

    const show = await executeTaskCommand(`/task show ${id}`, ctx);
    expect(show.text).toContain("步骤进度");
    expect(show.text).toContain("s1");
    expect(show.text).toContain("agent:alpha");

    await executeTaskCommand(
      `/task log ${id} 开始处理 --sender=agent:alpha`,
      ctx
    );
    const logs = await executeTaskCommand(`/task logs ${id} --tail=5`, ctx);
    expect(logs.host_actions).toBeUndefined();
    expect(logs.text).toContain("agent:alpha");
    expect(logs.text).toContain("开始处理");

    const logsBeta = await executeTaskCommand(
      `/task logs ${id} --sender=agent:beta --tail=10`,
      ctx
    );
    expect(logsBeta.text).toContain("暂无匹配");

    await executeTaskCommand(`/task delete ${id} --force`, ctx);
  });
});
