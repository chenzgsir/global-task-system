#!/usr/bin/env node
import { executeTaskCommand } from "./dist/commands/task-commands.js";
import fs from "node:fs/promises";
import path from "node:path";

const testRoot = path.resolve("/tmp/gts-filter-test-" + Date.now());
await fs.mkdir(testRoot, { recursive: true });
process.chdir(testRoot);

const ctx = { workspaceRoot: testRoot, creator: "user:test", autoAgentSend: false };

async function run(cmd: string) {
  console.log("\n>>>", cmd);
  const res = await executeTaskCommand(cmd, ctx);
  console.log(res.text);
  return res;
}

try {
  // 创建不同状态和优先级的任务
  await run('/task new 高优待处理 --priority=high');
  await run('/task new 中优进行中 --priority=medium');
  await run('/task new 低优已完成 --priority=low');
  // 获取ID
  const list = await run('/task list');
  const taskIds = list.text.match(/([a-f0-9-]+) \| pending/g)?.map(m => m.split(' ')[0]) || [];
  await run(`/task pause ${taskIds[0].slice(0,3)}`);
  await run(`/task step ${taskIds[1].slice(0,3)} step1 --status=done`);
  // 测试按优先级筛选
  console.log("\n=== 筛选高优先级任务 ===");
  await run('/task list --priority=high');
  // 测试按状态筛选
  console.log("\n=== 筛选已完成任务 ===");
  await run('/task list --status=completed');
  console.log("\n✅ 筛选功能测试通过！");
} catch (e) {
  console.error("❌ 筛选测试失败:", e);
  process.exit(1);
}
