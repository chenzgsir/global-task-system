#!/usr/bin/env node
import { executeTaskCommand } from "./commands/task-commands.js";

const line = process.argv.slice(2).join(" ");
if (!line) {
  console.error("用法: gts-cli '/task list' 或设置 OPENCLAW_WORKSPACE");
  process.exit(1);
}
const out = await executeTaskCommand(line, {
  workspaceRoot: process.env.OPENCLAW_WORKSPACE,
  creator: process.env.OPENCLAW_USER ?? "user:cli",
});
console.log(out.text);
if (out.host_actions?.length) {
  console.error(
    "[global-task-system] host_actions:",
    JSON.stringify(out.host_actions, null, 2)
  );
}
