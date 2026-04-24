/**
 * 性能基准测试脚本 - 验证1000+任务场景
 * 用法: npx tsx scripts/benchmark.ts
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { executeTaskCommand } from "../src/commands/task-commands.js";
import { IndexManager } from "../src/storage/index-manager.js";
import { Task } from "../src/storage/task.js";
import { newTaskId } from "../src/utils/uuid.js";

const TASK_COUNTS = [100, 500, 1000];

async function runBenchmark(taskCount: number) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "gts-bench-"));
  const ctx = { workspaceRoot: tmp, creator: "user:bench" };
  process.env.GLOBAL_TASK_SYSTEM_SKIP_AGENT_SEND = "1";

  console.log(`\n📊 测试 ${taskCount} 个任务...`);

  // 1. 批量创建任务（使用批量API）
  const createStart = performance.now();
  const im = new IndexManager(tmp);
  const tasks: Task[] = [];
  for (let i = 0; i < taskCount; i++) {
    const task = Task.createNew({
      taskId: newTaskId(),
      title: `性能测试任务-${i}`,
      priority: i % 2 === 0 ? "high" : "medium",
      deadline: "2026-12-31",
      creator: "user:bench",
    });
    tasks.push(task);
  }
  await im.saveTasksBulk(tasks);
  const createTime = performance.now() - createStart;
  console.log(`  ✅ 批量创建 ${taskCount} 个任务: ${createTime.toFixed(0)}ms (${(createTime / taskCount).toFixed(1)}ms/个)`);

  // 2. 列表查询
  const listStart = performance.now();
  const list = await executeTaskCommand("/task list", ctx);
  const listTime = performance.now() - listStart;
  console.log(`  ✅ 列表查询: ${listTime.toFixed(0)}ms`);

  // 3. 筛选查询
  const filterStart = performance.now();
  const filtered = await executeTaskCommand("/task list --priority=high", ctx);
  const filterTime = performance.now() - filterStart;
  console.log(`  ✅ 筛选查询: ${filterTime.toFixed(0)}ms`);

  // 4. 索引加载
  const indexStart = performance.now();
  const active = await im.loadActiveIndex();
  const indexTime = performance.now() - indexStart;
  console.log(`  ✅ 索引加载: ${indexTime.toFixed(0)}ms (条目数: ${active.tasks.length})`);

  // 5. 更新操作
  const updateStart = performance.now();
  const updateId = tasks[0].frontMatter.task_id;
  await executeTaskCommand(`/task update ${updateId} --title=更新后标题`, ctx);
  const updateTime = performance.now() - updateStart;
  console.log(`  ✅ 单任务更新: ${updateTime.toFixed(0)}ms`);

  // 6. 单任务创建（对比）
  const singleStart = performance.now();
  const singleTask = Task.createNew({
    taskId: newTaskId(),
    title: "单任务创建对比",
    creator: "user:bench",
  });
  await im.saveTask(singleTask);
  const singleTime = performance.now() - singleStart;
  console.log(`  ✅ 单任务创建: ${singleTime.toFixed(0)}ms`);

  // 清理
  await fs.rm(tmp, { recursive: true, force: true });

  return {
    taskCount,
    createTime,
    listTime,
    filterTime,
    indexTime,
    updateTime,
    singleTime,
  };
}

async function main() {
  console.log("🚀 Global Task System V1.2.0 性能基准测试");
  console.log("====================================");

  const results = [];
  for (const count of TASK_COUNTS) {
    try {
      const r = await runBenchmark(count);
      results.push(r);
    } catch (e) {
      console.error(`  ❌ ${count} 任务测试失败:`, e);
    }
  }

  console.log("\n📈 汇总结果");
  console.log("====================================");
  console.log("任务数 | 批量创建 | 列表查询 | 筛选查询 | 索引加载 | 单任务更新 | 单任务创建");
  console.log("------|---------|---------|---------|---------|-----------|----------");
  for (const r of results) {
    console.log(
      `${r.taskCount.toString().padStart(5)} | ${r.createTime.toFixed(0).padStart(7)}ms | ${r.listTime.toFixed(0).padStart(6)}ms | ${r.filterTime.toFixed(0).padStart(6)}ms | ${r.indexTime.toFixed(0).padStart(6)}ms | ${r.updateTime.toFixed(0).padStart(9)}ms | ${r.singleTime.toFixed(0).padStart(8)}ms`
    );
  }

  // 判断性能是否达标
  const last = results[results.length - 1];
  if (last && last.listTime < 1000 && last.filterTime < 1000 && last.createTime < 10000) {
    console.log("\n✅ 性能达标：1000+任务批量创建 < 10s，列表/筛选查询 < 1s");
  } else {
    console.log("\n⚠️ 部分指标未达标，建议继续优化");
  }
}

main().catch(console.error);
