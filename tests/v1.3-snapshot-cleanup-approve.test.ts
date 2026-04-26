import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createTaskSnapshot, listTaskSnapshots, AutoSnapshotManager } from "../src/modules/snapshot.js";
import { cleanArchivedTasks } from "../src/modules/cleanup.js";
import { checkTaskPermission } from "../src/modules/permissions.js";
import { executeTaskCommand } from "../src/commands/task-commands.js";
import { IndexManager } from "../src/storage/index-manager.js";
import { Task } from "../src/storage/task.js";

async function setupTestWorkspace(): Promise<string> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gts-v13-test-"));
  const tasksDir = path.join(tmp, "tasks");
  await fs.mkdir(path.join(tasksDir, "active"), { recursive: true });
  await fs.mkdir(path.join(tasksDir, "archived"), { recursive: true });
  await fs.writeFile(
    path.join(tasksDir, "active_index.json"),
    JSON.stringify({ version: "1.0", task_count: 0, last_updated: "2026-04-01T00:00:00Z", tasks: [] })
  );
  await fs.writeFile(
    path.join(tasksDir, "archive_index.json"),
    JSON.stringify({ version: "1.0", task_count: 0, last_updated: "2026-04-01T00:00:00Z", tasks: [] })
  );
  return tmp;
}

async function teardownTestWorkspace(root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}

describe("Snapshot module", () => {
  let root: string;

  beforeEach(async () => {
    root = await setupTestWorkspace();
  });

  afterEach(async () => {
    await teardownTestWorkspace(root);
  });

  it("should create a task snapshot", async () => {
    const taskId = "snap-test-1234";
    const fm = Task.createNew({ taskId, title: "Snapshot Test" }).frontMatter;
    const result = await createTaskSnapshot(root, taskId, fm, { reason: "test-snapshot" });
    expect(result.ok).toBe(true);
    expect(result.snapshotPath).toBeDefined();

    const list = await listTaskSnapshots(root, taskId);
    expect(list.ok).toBe(true);
    expect(list.snapshots.length).toBe(1);
    expect(list.snapshots[0].reason).toBe("test-snapshot");
  });

  it("should list multiple snapshots", async () => {
    const taskId = "snap-test-multi";
    const fm = Task.createNew({ taskId, title: "Multi Snapshot" }).frontMatter;

    await createTaskSnapshot(root, taskId, fm, { reason: "first" });
    await createTaskSnapshot(root, taskId, fm, { reason: "second" });

    const list = await listTaskSnapshots(root, taskId);
    expect(list.snapshots.length).toBe(2);
  });

  it("should enforce retention policy", async () => {
    const taskId = "snap-test-retention";
    const fm = Task.createNew({ taskId, title: "Retention Test" }).frontMatter;

    // 创建25个快照，超过默认20个的限制
    for (let i = 0; i < 25; i++) {
      await createTaskSnapshot(root, taskId, fm, { reason: `snap-${i}` });
    }

    const list = await listTaskSnapshots(root, taskId);
    // 保留策略应限制为20个
    expect(list.snapshots.length).toBeLessThanOrEqual(20);
  });

  it("should return empty list for non-existent task snapshots", async () => {
    const list = await listTaskSnapshots(root, "no-such-task");
    expect(list.ok).toBe(true);
    expect(list.snapshots.length).toBe(0);
  });
});

describe("Cleanup module", () => {
  let root: string;
  let im: IndexManager;

  beforeEach(async () => {
    root = await setupTestWorkspace();
    im = new IndexManager(root);
  });

  afterEach(async () => {
    await teardownTestWorkspace(root);
  });

  it("should clean old archived tasks", async () => {
    // 创建一个旧归档任务（通过直接写文件模拟）
    const taskId = "old-archive-1234";
    const task = Task.createNew({ taskId, title: "Old Archived Task" });
    const archivedPath = path.join(root, "tasks", "archived", `${taskId}.md`);
    await fs.writeFile(archivedPath, task.toMarkdown());

    // 修改文件时间为60天前
    const oldTime = Date.now() - 60 * 24 * 60 * 60 * 1000;
    await fs.utimes(archivedPath, oldTime / 1000, oldTime / 1000);

    // 更新归档索引
    await im.rebuildIndex({ scope: "archive", dryRun: false });

    const result = await cleanArchivedTasks(root, { days: 30 });
    expect(result.ok).toBe(true);
    expect(result.deletedTasks.length).toBe(1);
    expect(result.deletedTasks[0]).toBe(taskId);
  });

  it("should not delete recent archived tasks", async () => {
    const taskId = "recent-archive-1234";
    const task = Task.createNew({ taskId, title: "Recent Archived Task" });
    const archivedPath = path.join(root, "tasks", "archived", `${taskId}.md`);
    await fs.writeFile(archivedPath, task.toMarkdown());
    await im.rebuildIndex({ scope: "archive", dryRun: false });

    const result = await cleanArchivedTasks(root, { days: 30 });
    expect(result.deletedTasks.length).toBe(0);
  });

  it("should support dry-run mode", async () => {
    const taskId = "dryrun-archive-1234";
    const task = Task.createNew({ taskId, title: "DryRun Task" });
    const archivedPath = path.join(root, "tasks", "archived", `${taskId}.md`);
    await fs.writeFile(archivedPath, task.toMarkdown());
    const oldTime = Date.now() - 60 * 24 * 60 * 60 * 1000;
    await fs.utimes(archivedPath, oldTime / 1000, oldTime / 1000);
    await im.rebuildIndex({ scope: "archive", dryRun: false });

    const result = await cleanArchivedTasks(root, { days: 30, dryRun: true });
    expect(result.deletedTasks.length).toBe(1);
    // dry-run 不应实际删除
    const stillExists = await fs.access(archivedPath).then(() => true, () => false);
    expect(stillExists).toBe(true);
  });

  it("should clean orphan snapshots when includeSnapshots is true", async () => {
    // 创建一个不存在任务的快照目录
    const orphanDir = path.join(root, "task-snapshots", "orphan-task");
    await fs.mkdir(orphanDir, { recursive: true });
    await fs.writeFile(path.join(orphanDir, "snap.json"), "{}");

    const result = await cleanArchivedTasks(root, { includeSnapshots: true });
    expect(result.deletedSnapshots).toBeGreaterThanOrEqual(1);
  });
});

describe("Approve command", () => {
  let root: string;
  let im: IndexManager;

  beforeEach(async () => {
    root = await setupTestWorkspace();
    im = new IndexManager(root);
  });

  afterEach(async () => {
    await teardownTestWorkspace(root);
  });

  it("should approve a completed task", async () => {
    const taskId = "approve-test-1234";
    const task = Task.createNew({ taskId, title: "Approve Test", creator: "user:tester" });
    const completed = task.bumpRevision({ status: "completed" });
    await im.saveTask(completed);

    const result = await executeTaskCommand(`/task approve ${taskId} --by=user:boss`, {
      workspaceRoot: root,
      creator: "user:boss",
    });
    expect(result.text).toContain("已验收通过");

    const updated = await im.readTask(taskId);
    expect(updated!.frontMatter.acceptance_status).toBe("accepted");
    expect(updated!.frontMatter.accepted_by).toBe("user:boss");
    expect(updated!.frontMatter.accepted_at).not.toBeNull();
  });

  it("should reject approve for non-completed task", async () => {
    const taskId = "approve-fail-1234";
    const task = Task.createNew({ taskId, title: "Approve Fail" });
    await im.saveTask(task);

    const result = await executeTaskCommand(`/task approve ${taskId}`, {
      workspaceRoot: root,
    });
    expect(result.text).toContain("仅 completed 状态的任务可验收");
  });
});

describe("Read-only assignees permission", () => {
  it("should allow view for read-only assignees", () => {
    const task = {
      visibility: "private" as const,
      creator: "user:creator",
      assignees: ["agent:main"],
      read_only_assignees: ["agent:observer"],
    };
    expect(checkTaskPermission(task, "agent:observer", "view").allowed).toBe(true);
  });

  it("should deny edit for read-only assignees", () => {
    const task = {
      visibility: "private" as const,
      creator: "user:creator",
      assignees: ["agent:main"],
      read_only_assignees: ["agent:observer"],
    };
    expect(checkTaskPermission(task, "agent:observer", "edit").allowed).toBe(false);
    expect(checkTaskPermission(task, "agent:observer", "delete").allowed).toBe(false);
    expect(checkTaskPermission(task, "agent:observer", "archive").allowed).toBe(false);
    expect(checkTaskPermission(task, "agent:observer", "assign").allowed).toBe(false);
  });

  it("should allow add_attachment for read-only assignees", () => {
    const task = {
      visibility: "private" as const,
      creator: "user:creator",
      assignees: ["agent:main"],
      read_only_assignees: ["agent:observer"],
    };
    expect(checkTaskPermission(task, "agent:observer", "add_attachment").allowed).toBe(true);
  });
});

describe("Snapshot command", () => {
  let root: string;
  let im: IndexManager;

  beforeEach(async () => {
    root = await setupTestWorkspace();
    im = new IndexManager(root);
  });

  afterEach(async () => {
    await teardownTestWorkspace(root);
  });

  it("should create snapshot via command", async () => {
    const taskId = "cmd-snap-1234";
    const task = Task.createNew({ taskId, title: "Cmd Snapshot" });
    await im.saveTask(task);

    const result = await executeTaskCommand(`/task snapshot ${taskId} --reason=command-test`, {
      workspaceRoot: root,
    });
    expect(result.text).toContain("快照已创建");
  });

  it("should list snapshots via command", async () => {
    const taskId = "cmd-snap-list-1234";
    const task = Task.createNew({ taskId, title: "Cmd Snapshot List" });
    await im.saveTask(task);
    await createTaskSnapshot(root, taskId, task.frontMatter, { reason: "pre-created" });

    const result = await executeTaskCommand(`/task snapshot list ${taskId}`, {
      workspaceRoot: root,
    });
    expect(result.text).toContain("快照列表");
    expect(result.text).toContain("pre-created");
  });
});
