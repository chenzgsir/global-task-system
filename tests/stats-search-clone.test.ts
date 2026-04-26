import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { IndexManager } from "../src/storage/index-manager.js";
import { Task } from "../src/storage/task.js";
import { computeTaskStats, formatStatsMarkdown } from "../src/modules/stats.js";
import { searchTasks, formatSearchResults } from "../src/modules/search.js";
import { executeTaskCommand } from "../src/commands/task-commands.js";

const TEST_ROOT = path.join(process.cwd(), "tmp-test-workspace-stats");

async function cleanRoot() {
  try {
    await fs.rm(TEST_ROOT, { recursive: true });
  } catch { /* ignore */ }
}

async function setupTasks(im: IndexManager) {
  // 创建一些测试任务
  const t1 = Task.createNew({
    taskId: "task-001",
    title: "开发登录模块",
    description: "实现手机号验证码登录功能",
    creator: "user:a",
    priority: "high",
    status: "completed",
    tags: ["frontend", "auth"],
    assignees: ["user:a"],
  });
  const t2 = Task.createNew({
    taskId: "task-002",
    title: "设计数据库表结构",
    description: "用户表和订单表设计",
    creator: "user:b",
    priority: "urgent",
    status: "in_progress",
    tags: ["backend", "db"],
    assignees: ["user:b", "user:c"],
  });
  const t3 = Task.createNew({
    taskId: "task-003",
    title: "编写API文档",
    description: "RESTful API接口文档",
    creator: "user:a",
    priority: "medium",
    status: "pending",
    tags: ["docs"],
    assignees: [],
  });
  const t4 = Task.createNew({
    taskId: "task-004",
    title: "测试支付流程",
    description: "集成测试支付相关功能",
    creator: "user:c",
    priority: "high",
    status: "failed",
    tags: ["test", "payment"],
    assignees: ["user:c"],
  });

  await im.saveTask(t1);
  await im.saveTask(t2);
  await im.saveTask(t3);
  await im.saveTask(t4);
  return [t1, t2, t3, t4];
}

describe("Stats module", () => {
  beforeEach(async () => {
    await cleanRoot();
  });
  afterEach(async () => {
    await cleanRoot();
  });

  it("should compute correct stats for active tasks", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const stats = await computeTaskStats(im);
    expect(stats.total).toBe(4);
    expect(stats.byStatus.completed).toBe(1);
    expect(stats.byStatus.in_progress).toBe(1);
    expect(stats.byStatus.pending).toBe(1);
    expect(stats.byStatus.failed).toBe(1);
    expect(stats.byPriority.high).toBe(2);
    expect(stats.byPriority.urgent).toBe(1);
    expect(stats.byPriority.medium).toBe(1);
  });

  it("should format stats markdown", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);
    const stats = await computeTaskStats(im);
    const md = formatStatsMarkdown(stats);
    expect(md).toContain("任务统计");
    expect(md).toContain("总计：4 个任务");
    expect(md).toContain("completed");
    expect(md).toContain("high");
  });

  it("should include archive tasks when requested", async () => {
    const im = new IndexManager(TEST_ROOT);
    const tasks = await setupTasks(im);
    // 归档一个任务
    await im.archiveTask(tasks[0].frontMatter.task_id);

    const activeStats = await computeTaskStats(im);
    expect(activeStats.total).toBe(3);

    const allStats = await computeTaskStats(im, { includeArchive: true });
    expect(allStats.total).toBe(4);
    expect(allStats.byStatus.archived).toBe(1);
  });
});

describe("Search module", () => {
  beforeEach(async () => {
    await cleanRoot();
  });
  afterEach(async () => {
    await cleanRoot();
  });

  it("should search by title", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const results = await searchTasks(im, { query: "登录" });
    expect(results.length).toBe(1);
    expect(results[0].task_id).toBe("task-001");
    expect(results[0].matchedFields).toContain("title");
  });

  it("should search by description", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const results = await searchTasks(im, { query: "API" });
    expect(results.length).toBe(1);
    expect(results[0].task_id).toBe("task-003");
    expect(results[0].matchedFields).toContain("description");
  });

  it("should search by tags", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const results = await searchTasks(im, { query: "payment" });
    expect(results.length).toBe(1);
    expect(results[0].task_id).toBe("task-004");
    expect(results[0].matchedFields).toContain("tags");
  });

  it("should support pinyin search", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    // 全拼搜索
    const results1 = await searchTasks(im, { query: "denglu" });
    expect(results1.length).toBeGreaterThanOrEqual(1);
    expect(results1.some((r) => r.task_id === "task-001")).toBe(true);

    // 首字母搜索
    const results2 = await searchTasks(im, { query: "dl" });
    expect(results2.length).toBeGreaterThanOrEqual(1);
    expect(results2.some((r) => r.task_id === "task-001")).toBe(true);
  });

  it("should filter by status", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const results = await searchTasks(im, { query: "测试", status: ["completed"] });
    expect(results.length).toBe(0);

    const results2 = await searchTasks(im, { query: "支付", status: ["failed"] });
    expect(results2.length).toBe(1);
    expect(results2[0].task_id).toBe("task-004");
  });

  it("should format search results", () => {
    const results = [
      { task_id: "task-001", title: "测试", status: "pending" as const, priority: "medium" as const, matchedFields: ["title"], score: 10 },
    ];
    const md = formatSearchResults(results, "测试");
    expect(md).toContain("搜索结果");
    expect(md).toContain("task-001");
    expect(md).toContain("标题");
  });
});

describe("Clone command", () => {
  beforeEach(async () => {
    await cleanRoot();
  });
  afterEach(async () => {
    await cleanRoot();
  });

  it("should clone a task with default title", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const result = await executeTaskCommand("/task clone task-001", {
      workspaceRoot: TEST_ROOT,
      creator: "user:a",
    });
    expect(result.text).toContain("已克隆");
    expect(result.text).toContain("(复制)");
  });

  it("should clone a task with custom title", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const result = await executeTaskCommand("/task clone task-001 新登录模块", {
      workspaceRoot: TEST_ROOT,
      creator: "user:a",
    });
    expect(result.text).toContain("已克隆");
    expect(result.text).toContain("新登录模块");
  });

  it("should reset steps to pending when cloning", async () => {
    const im = new IndexManager(TEST_ROOT);
    const source = Task.createNew({
      taskId: "task-005",
      title: "源任务",
      creator: "user:a",
      status: "completed",
      steps: [
        { id: "s1", title: "步骤1", status: "done", assignee: null, depends_on: [], mutex_group: null, completed_at: "2026-01-01T00:00:00Z" },
        { id: "s2", title: "步骤2", status: "doing", assignee: null, depends_on: [], mutex_group: null, completed_at: null },
      ],
    });
    await im.saveTask(source);

    const result = await executeTaskCommand("/task clone task-005", {
      workspaceRoot: TEST_ROOT,
      creator: "user:a",
    });
    expect(result.text).toContain("已克隆");

    // 提取新任务ID
    const match = result.text.match(/→ ([a-f0-9-]+)/);
    expect(match).toBeTruthy();
    const newId = match![1];

    const cloned = await im.readTask(newId);
    expect(cloned).toBeTruthy();
    expect(cloned!.frontMatter.status).toBe("pending");
    for (const s of cloned!.frontMatter.steps) {
      expect(s.status).toBe("pending");
      expect(s.completed_at).toBeNull();
    }
  });
});

describe("Stats command", () => {
  beforeEach(async () => {
    await cleanRoot();
  });
  afterEach(async () => {
    await cleanRoot();
  });

  it("should return stats via command", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const result = await executeTaskCommand("/task stats", {
      workspaceRoot: TEST_ROOT,
      creator: "user:a",
    });
    expect(result.text).toContain("任务统计");
    expect(result.text).toContain("总计：4 个任务");
  });
});

describe("Search command", () => {
  beforeEach(async () => {
    await cleanRoot();
  });
  afterEach(async () => {
    await cleanRoot();
  });

  it("should return search results via command", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const result = await executeTaskCommand("/task search 登录", {
      workspaceRoot: TEST_ROOT,
      creator: "user:a",
    });
    expect(result.text).toContain("搜索结果");
    expect(result.text).toContain("task-001");
  });

  it("should return usage when no query provided", async () => {
    const result = await executeTaskCommand("/task search", {
      workspaceRoot: TEST_ROOT,
      creator: "user:a",
    });
    expect(result.text).toContain("用法");
  });
});
