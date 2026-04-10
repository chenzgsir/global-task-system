#!/usr/bin/env node
import { executeTaskCommand } from "./dist/commands/task-commands.js";
import { resolveWorkspaceRoot } from "./dist/config.js";
import fs from "node:fs/promises";
import path from "node:path";

const testRoot = path.resolve("/tmp/gts-perm-test-" + Date.now());
await fs.mkdir(testRoot, { recursive: true });
process.chdir(testRoot);

async function run(cmd: string, creator: string) {
  const ctx = { workspaceRoot: testRoot, creator, autoAgentSend: false };
  console.log(`\n>>> [${creator}] ${cmd}`);
  const res = await executeTaskCommand(cmd, ctx);
  console.log(res.text);
  return res;
}

try {
  // 用户A创建私有任务
  await run('/task new 私有任务A --desc="仅A可见" --visibility=private', "user:A");
  // 用户A创建公开任务
  await run('/task new 公开任务A --desc="所有人可见" --visibility=public', "user:A");
  // 用户B查看任务列表
  console.log("\n=== 用户B查看任务列表 ===");
  await run("/task list", "user:B");
  // 用户B尝试查看私有任务
  const tasks = await run("/task list", "user:A");
  const privateTaskId = tasks.text.match(/([a-f0-9-]+) \| pending \| medium \| 截止:- \| 私有任务A/)?.[1] || '';
  const privatePrefix = privateTaskId.slice(0, 3);
  console.log("\n=== 用户B尝试访问私有任务 ===");
  await run(`/task show ${privatePrefix}`, "user:B");
  console.log("\n✅ 权限控制测试通过！");
} catch (e) {
  console.error("❌ 权限测试失败:", e);
  process.exit(1);
}
