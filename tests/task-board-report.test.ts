import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { IndexManager } from "../src/storage/index-manager.js";
import { Task } from "../src/storage/task.js";
import { generateTaskBoard } from "../src/modules/task-board.js";
import { generateTaskReport } from "../src/modules/task-report.js";
import { executeTaskCommand } from "../src/commands/task-commands.js";

const TEST_ROOT = path.join(process.cwd(), "tmp-test-workspace-board-report");

async function cleanRoot() {
  try {
    await fs.rm(TEST_ROOT, { recursive: true });
  } catch { /* ignore */ }
}

async function setupTasks(im: IndexManager) {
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

describe("TaskBoard module", () => {
  beforeEach(async () => {
    await cleanRoot();
  });
  afterEach(async () => {
    await cleanRoot();
  });

  it("should generate HTML board grouped by status", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const result = await generateTaskBoard(im, { groupBy: "status" });

    expect(result.taskCount).toBe(4);
    const html = await fs.readFile(result.outputPath, "utf-8");
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain("任务看板");
    expect(html).toContain("开发登录模块");
    expect(html).toContain("设计数据库表结构");
    expect(html).toContain('data-group="in_progress"');
    expect(html).toContain('data-group="completed"');
  });

  it("should generate HTML board grouped by assignee", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const result = await generateTaskBoard(im, { groupBy: "assignee" });

    expect(result.taskCount).toBe(4);
    const html = await fs.readFile(result.outputPath, "utf-8");
    expect(html).toContain("user:a");
    expect(html).toContain("user:b");
    expect(html).toContain("(未分配)");
  });

  it("should generate HTML board grouped by priority", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const result = await generateTaskBoard(im, { groupBy: "priority" });

    expect(result.taskCount).toBe(4);
    const html = await fs.readFile(result.outputPath, "utf-8");
    expect(html).toContain("紧急");
    expect(html).toContain("高");
    expect(html).toContain("中");
  });

  it("should support custom output path", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const customPath = path.join(TEST_ROOT, "custom-board.html");
    const result = await generateTaskBoard(im, {
      groupBy: "status",
      outputPath: customPath,
      title: "Custom Board",
    });

    expect(result.outputPath).toBe(customPath);
    const html = await fs.readFile(customPath, "utf-8");
    expect(html).toContain("Custom Board");
  });
});

describe("TaskReport module", () => {
  beforeEach(async () => {
    await cleanRoot();
  });
  afterEach(async () => {
    await cleanRoot();
  });

  it("should generate markdown report", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const result = await generateTaskReport(im, { format: "md", period: "30d" });

    expect(result.taskCount).toBe(4);
    const content = await fs.readFile(result.outputPath, "utf-8");
    expect(content).toContain("# 任务数据分析报告");
    expect(content).toContain("总体概览");
    expect(content).toContain("状态分布");
    expect(content).toContain("优先级分布");
    expect(content).toContain("负责人效能");
  });

  it("should generate HTML report", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const result = await generateTaskReport(im, { format: "html", period: "7d" });

    expect(result.taskCount).toBe(4);
    const content = await fs.readFile(result.outputPath, "utf-8");
    expect(content).toContain("<!DOCTYPE html>");
    expect(content).toContain("chart.js");
    expect(content).toContain("任务总数");
    expect(content).toContain("完成率");
  });

  it("should support custom output path", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const customPath = path.join(TEST_ROOT, "custom-report.md");
    const result = await generateTaskReport(im, {
      format: "md",
      period: "90d",
      outputPath: customPath,
      title: "Custom Report",
    });

    expect(result.outputPath).toBe(customPath);
    const content = await fs.readFile(customPath, "utf-8");
    expect(content).toContain("# Custom Report");
  });
});

describe("Board/Report CLI commands", () => {
  beforeEach(async () => {
    await cleanRoot();
  });
  afterEach(async () => {
    await cleanRoot();
  });

  it("should execute /task board command", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const result = await executeTaskCommand("/task board --group-by=priority", {
      workspaceRoot: TEST_ROOT,
    });

    expect(result.text).toContain("看板已生成");
    expect(result.text).toContain("任务数: 4");
    expect(result.text).toContain("分组: priority");
  });

  it("should execute /task report command", async () => {
    const im = new IndexManager(TEST_ROOT);
    await setupTasks(im);

    const result = await executeTaskCommand("/task report --period=7d --format=html", {
      workspaceRoot: TEST_ROOT,
    });

    expect(result.text).toContain("报告已生成");
    expect(result.text).toContain("格式: html");
    expect(result.text).toContain("周期: 7d");
  });

  it("should show board and report in help text", async () => {
    const result = await executeTaskCommand("/task help", {
      workspaceRoot: TEST_ROOT,
    });

    expect(result.text).toContain("V1.5.0");
    expect(result.text).toContain("/task board");
    expect(result.text).toContain("/task report");
  });
});
