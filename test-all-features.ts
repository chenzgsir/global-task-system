#!/usr/bin/env node
import { executeTaskCommand } from "./dist/commands/task-commands.js";
import { resolveWorkspaceRoot } from "./dist/config.js";
import fs from "node:fs/promises";
import path from "node:path";

// 创建临时测试目录
const testRoot = path.resolve("/tmp/gts-test-" + Date.now());
await fs.mkdir(testRoot, { recursive: true });
console.log("测试目录:", testRoot);
process.chdir(testRoot);

const ctx = {
  workspaceRoot: testRoot,
  creator: "user:test",
  autoAgentSend: false,
};

async function run(cmd: string) {
  console.log("\n>>>", cmd);
  const res = await executeTaskCommand(cmd, ctx);
  console.log(res.text);
  return res;
}

try {
  // 测试1: 查看帮助
  await run("/task help");

  // 测试2: 创建新任务
  const res1 = await run('/task new 测试任务1 --desc="这是第一个测试任务" --deadline=2026-04-15 --priority=high');
  const task1Id = res1.text.match(/- ID: ([a-f0-9-]+)/)?.[1] || '';
  const task1Prefix = task1Id.slice(0, 3);
  console.log(`任务1 ID: ${task1Id}, 前缀: ${task1Prefix}`);

  // 测试3: 创建第二个任务
  await run('/task new 测试任务2 --desc="这是第二个测试任务" --priority=medium --visibility=private');

  // 测试4: 列出任务
  await run("/task list");

  // 测试5: 查看任务详情（使用ID前缀）
  await run(`/task show ${task1Prefix}`);

  // 测试6: 更新任务
  await run(`/task update ${task1Prefix} --title="更新后的测试任务1" --deadline=2026-04-20`);

  // 测试7: 暂停任务
  await run(`/task pause ${task1Prefix}`);

  // 测试8: 恢复任务
  await run(`/task resume ${task1Prefix}`);

  // 测试9: 追加日志
  await run(`/task log ${task1Prefix} "这是一条测试日志" --sender=agent:test`);

  // 测试10: 查看日志
  await run(`/task logs ${task1Prefix}`);

  // 测试11: 添加步骤
  await run(`/task step ${task1Prefix} step1 --status=pending --assignee=agent:worker`);
  await run(`/task step ${task1Prefix} step1 --status=doing`);
  await run(`/task step ${task1Prefix} step1 --status=done`);

  // 测试12: 查看任务详情（含步骤）
  await run(`/task show ${task1Prefix}`);

  // 测试13: 导出任务
  await run(`/task export ${task1Prefix} markdown`);

  // 测试14: 归档任务
  await run(`/task archive ${task1Prefix}`);

  // 测试15: 查看归档任务
  await run("/task list --archive");

  // 测试16: 健康检查
  await run("/task health");

  // 测试17: 备份
  await run("/task backup create --keep=1");

  console.log("\n✅ 所有测试完成！");

} catch (e) {
  console.error("❌ 测试失败:", e);
  process.exit(1);
} finally {
  // 清理测试目录
  // await fs.rm(testRoot, { recursive: true, force: true });
}
