import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { collectIndexAlerts } from "../src/modules/alerts.js";
import {
  computeDependencyBlock,
  listRunnableSteps,
} from "../src/modules/route-scheduler.js";
import { nextStatusForOp } from "../src/modules/status-tracker.js";
import { executeTaskCommand } from "../src/commands/task-commands.js";
import { IndexManager } from "../src/storage/index-manager.js";
import { Task } from "../src/storage/task.js";
import { taskLogDir } from "../src/config.js";

describe("status-tracker", () => {
  it("pause/resume/retry/cancel/archive 合法迁移", () => {
    expect(nextStatusForOp("in_progress", "pause").ok).toBe(true);
    expect(nextStatusForOp("paused", "resume").ok).toBe(true);
    expect(nextStatusForOp("failed", "retry").ok).toBe(true);
    expect(nextStatusForOp("pending", "cancel").ok).toBe(true);
    expect(nextStatusForOp("completed", "archive").ok).toBe(true);
    expect(nextStatusForOp("in_progress", "pause").ok).toBe(true);
    expect(nextStatusForOp("pending", "pause").ok).toBe(false);
  });
});

describe("route-scheduler", () => {
  it("computeDependencyBlock 依赖未完成则阻塞", () => {
    const m = new Map<string, "pending" | "completed">();
    m.set("dep-1", "pending");
    const r = computeDependencyBlock(["dep-1"], m);
    expect(r.blocked).toBe(true);
    m.set("dep-1", "completed");
    expect(computeDependencyBlock(["dep-1"], m).blocked).toBe(false);
  });

  it("listRunnableSteps 尊重 depends_on 与 mutex_group", () => {
    const fm = Task.createNew({
      taskId: "33333333-3333-3333-3333-333333333333",
      title: "路由",
    }).frontMatter;
    fm.steps = [
      {
        id: "a",
        title: "A",
        status: "done",
        assignee: null,
        depends_on: [],
        mutex_group: null,
        completed_at: "2026-01-01T00:00:00Z",
      },
      {
        id: "b",
        title: "B",
        status: "pending",
        assignee: null,
        depends_on: ["a"],
        mutex_group: "g1",
        completed_at: null,
      },
      {
        id: "c",
        title: "C",
        status: "pending",
        assignee: null,
        depends_on: ["a"],
        mutex_group: "g1",
        completed_at: null,
      },
    ];
    const r0 = listRunnableSteps(fm);
    expect(r0.map((x) => x.step_id).sort()).toEqual(["b", "c"]);
    fm.steps[1]!.status = "doing";
    const r1 = listRunnableSteps(fm);
    expect(r1.map((x) => x.step_id)).toEqual([]);
  });
});

describe("alerts", () => {
  it("collectIndexAlerts 识别 failed 与逾期 deadline", () => {
    const now = Date.parse("2026-03-30T12:00:00Z");
    const alerts = collectIndexAlerts(
      [
        {
          task_id: "x",
          title: "F",
          status: "failed",
          priority: "medium",
          deadline: null,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          assignees: [],
          path: "active/x.md",
          blocked: false,
          block_reason: null,
        },
        {
          task_id: "y",
          title: "D",
          status: "pending",
          priority: "medium",
          deadline: "2026-03-29T00:00:00Z",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
          assignees: [],
          path: "active/y.md",
          blocked: false,
          block_reason: null,
        },
      ],
      now
    );
    expect(alerts.some((a) => a.code === "TASK_FAILED")).toBe(true);
    expect(alerts.some((a) => a.code === "DEADLINE_OVERDUE")).toBe(true);
  });
});

describe("executeTaskCommand 第二阶段", () => {
  let tmp: string;
  let prevSkip: string | undefined;

  beforeEach(async () => {
    prevSkip = process.env.GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND;
    process.env.GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND = "1";
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gts-p2-"));
  });

  afterEach(async () => {
    if (prevSkip === undefined) {
      delete process.env.GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND;
    } else {
      process.env.GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND = prevSkip;
    }
  });

  it("update 乐观锁 revision 与 /task log 追加", async () => {
    const ctx = { workspaceRoot: tmp, creator: "user:t" };
    const n = await executeTaskCommand("/task new 二阶段 --priority=high", ctx);
    const id = n.text.split("\n").find((l) => l.startsWith("- ID:"))!.replace("- ID:", "").trim();

    const bad = await executeTaskCommand(
      `/task update ${id} --title=新标题 --revision=99`,
      ctx
    );
    expect(bad.text).toContain("revision 冲突");

    const ok = await executeTaskCommand(
      `/task update ${id} --title=新标题 --revision=1`,
      ctx
    );
    expect(ok.text).toContain("已更新");

    const log = await executeTaskCommand(`/task log ${id} 一条日志`, ctx);
    expect(log.text).toContain("已追加日志");
    const logDir = taskLogDir(tmp, id);
    const files = await fs.readdir(logDir);
    expect(files.length).toBeGreaterThan(0);
  });

  it("pause/resume、step、archive 与 list --archive", async () => {
    const ctx = { workspaceRoot: tmp, creator: "user:t" };
    const n = await executeTaskCommand("/task new 归档测", ctx);
    const id = n.text.split("\n").find((l) => l.startsWith("- ID:"))!.replace("- ID:", "").trim();

    const im = new IndexManager(tmp);
    let t = (await im.readTask(id))!;
    t = t.bumpRevision({
      status: "in_progress",
      steps: [
        {
          id: "s1",
          title: "一步",
          status: "pending",
          assignee: null,
          depends_on: [],
          mutex_group: null,
          completed_at: null,
        },
      ],
    });
    await im.saveTask(t);

    const arcFail = await executeTaskCommand(`/task archive ${id}`, ctx);
    expect(arcFail.text).toContain("仅 completed 或 canceled");

    const p = await executeTaskCommand(`/task pause ${id}`, ctx);
    expect(p.text).toContain("已暂停");

    const rs = await executeTaskCommand(`/task resume ${id}`, ctx);
    expect(rs.text).toContain("已恢复");

    const st = await executeTaskCommand(
      `/task step ${id} s1 --status=done`,
      ctx
    );
    expect(st.text).toContain("completed");

    const arcOk = await executeTaskCommand(`/task archive ${id}`, ctx);
    expect(arcOk.text).toContain("已归档");

    const listA = await executeTaskCommand("/task list", ctx);
    expect(listA.text).toContain("（无匹配任务）");

    const listAr = await executeTaskCommand("/task list --archive", ctx);
    expect(listAr.text).toContain("归档测");

    const unarc = await executeTaskCommand(`/task unarchive ${id}`, ctx);
    expect(unarc.text).toContain("已恢复");

    const listAfter = await executeTaskCommand("/task list", ctx);
    expect(listAfter.text).toContain("归档测");

    const listAr2 = await executeTaskCommand("/task list --archive", ctx);
    expect(listAr2.text).toContain("无匹配任务");
  });
});
