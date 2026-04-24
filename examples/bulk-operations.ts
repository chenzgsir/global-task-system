/**
 * 全局任务系统 - 批量操作示例
 *
 * 演示如何使用批量API高效处理大量任务
 */
import { IndexManager } from "../src/storage/index-manager.js";
import { Task } from "../src/storage/task.js";
import { newTaskId } from "../src/utils/uuid.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";

async function main() {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "gts-bulk-example-"));
  const im = new IndexManager(workspace);

  console.log("=== 批量创建 1000 个任务 ===");
  const start = performance.now();

  const tasks: Task[] = [];
  const priorities = ["low", "medium", "high", "urgent"] as const;
  for (let i = 0; i < 1000; i++) {
    tasks.push(Task.createNew({
      taskId: newTaskId(),
      title: `批量任务 #${i + 1}`,
      description: `这是第 ${i + 1} 个批量创建的任务`,
      priority: priorities[i % 4],
      creator: "user:admin",
      assignees: i % 3 === 0 ? ["agent:worker-a"] : ["agent:worker-b"],
      tags: i % 2 === 0 ? ["批次A"] : ["批次B"],
    }));
  }

  await im.saveTasksBulk(tasks);
  const elapsed = performance.now() - start;
  console.log(`✅ 创建 1000 个任务耗时: ${elapsed.toFixed(0)}ms (${(elapsed / 1000).toFixed(1)}ms/个)`);

  console.log("\n=== 验证索引 ===");
  const index = await im.loadActiveIndex();
  console.log(`索引中任务数: ${index.task_count}`);
  console.log(`高优先级任务: ${index.tasks.filter(t => t.priority === "high").length}`);
  console.log(`紧急优先级任务: ${index.tasks.filter(t => t.priority === "urgent").length}`);

  console.log("\n=== 批量更新（通过循环） ===");
  const updateStart = performance.now();
  for (let i = 0; i < 10; i++) {
    const t = tasks[i].bumpRevision({ status: "in_progress" });
    await im.saveTask(t);
  }
  console.log(`✅ 更新 10 个任务耗时: ${(performance.now() - updateStart).toFixed(0)}ms`);

  // 清理
  await fs.rm(workspace, { recursive: true, force: true });
  console.log("\n✅ 示例运行完毕");
}

main().catch(console.error);
