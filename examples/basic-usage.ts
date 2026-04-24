/**
 * 全局任务系统 - 基础使用示例
 * 
 * 演示如何以编程方式创建、查询、更新和删除任务
 */
import { IndexManager } from "../src/storage/index-manager.js";
import { Task } from "../src/storage/task.js";
import { newTaskId } from "../src/utils/uuid.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function main() {
  // 创建临时工作区
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "gts-example-"));
  const im = new IndexManager(workspace);

  console.log("=== 示例1: 创建单个任务 ===");
  const task1 = Task.createNew({
    taskId: newTaskId(),
    title: "开发用户登录模块",
    description: "支持手机号+验证码登录方式",
    priority: "high",
    deadline: "2026-06-30",
    creator: "user:developer",
    assignees: ["agent:frontend-dev"],
    tags: ["开发", "认证"],
  });
  await im.saveTask(task1);
  console.log(`✅ 创建任务: ${task1.frontMatter.task_id}`);

  console.log("\n=== 示例2: 批量创建任务 ===");
  const tasks: Task[] = [];
  for (let i = 1; i <= 5; i++) {
    tasks.push(Task.createNew({
      taskId: newTaskId(),
      title: `子任务 ${i}: 接口开发`,
      priority: "medium",
      creator: "user:developer",
      assignees: ["agent:backend-dev"],
    }));
  }
  await im.saveTasksBulk(tasks);
  console.log(`✅ 批量创建 ${tasks.length} 个任务`);

  console.log("\n=== 示例3: 查询任务列表 ===");
  const index = await im.loadActiveIndex();
  console.log(`活跃任务总数: ${index.tasks.length}`);
  for (const entry of index.tasks.slice(0, 3)) {
    console.log(`  - [${entry.priority}] ${entry.title} (${entry.status})`);
  }

  console.log("\n=== 示例4: 更新任务状态 ===");
  const updated = task1.bumpRevision({
    status: "in_progress",
    steps: [
      {
        id: "step-1",
        title: "设计数据库表",
        status: "done",
        assignee: "agent:backend-dev",
        depends_on: [],
        mutex_group: null,
        completed_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      },
      {
        id: "step-2",
        title: "开发API接口",
        status: "doing",
        assignee: "agent:backend-dev",
        depends_on: ["step-1"],
        mutex_group: null,
        completed_at: null,
      },
    ],
  });
  await im.saveTask(updated);
  console.log(`✅ 更新任务状态为 in_progress，步骤进度已记录`);

  console.log("\n=== 示例5: 归档已完成任务 ===");
  const completedTask = task1.bumpRevision({ status: "completed" });
  await im.saveTask(completedTask);
  const archiveResult = await im.archiveTask(task1.frontMatter.task_id);
  console.log(`✅ ${archiveResult.message}`);

  console.log("\n=== 示例6: 恢复归档任务 ===");
  const unarchiveResult = await im.unarchiveTask(task1.frontMatter.task_id);
  console.log(`✅ ${unarchiveResult.message}`);

  // 清理
  await fs.rm(workspace, { recursive: true, force: true });
  console.log("\n✅ 示例运行完毕，临时文件已清理");
}

main().catch(console.error);
